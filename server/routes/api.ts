import express, { type Express, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { PLAN_CATALOG } from '../../src/config/brand';
import { validateWorkflowGraph } from '../../src/core/graph-validator';
import { getNodeDefinition } from '../../src/core/node-registry';
import {
  filterTemplatesByTagAndQuery,
  getAllTemplateTags,
} from '../../src/core/template-tags';
import { WORKFLOW_TEMPLATES } from '../../src/core/templates';
import type {
  ExecutionStatus,
  WorkflowGraph,
  WorkflowLogEntry,
  WorkflowNode,
} from '../../src/core/types';
import {
  buildLast30DaysWorkflowStats,
  getWindowStartUtcIso,
} from '../../src/core/workflow-analytics';
import { normalizeWorkflowTags } from '../../src/core/workflow-filters';
import {
  buildPortableWorkflowConfig,
  buildPortableWorkspaceBundle,
} from '../../src/core/workflow-portability';
import {
  buildMonthlyExecutionSeries,
  getMonthWindowStartUtcIso,
  summarizeActiveTriggers,
} from '../../src/core/workflows-stats';
import { getCurrentBillingPeriod, newId, nowIso, writeAuditLog } from '../db/store';
import { executionEventBus } from '../engine/event-bus';
import { getProviderConfigurationStatus } from '../db/supabase-client';
import {
  clearSessionCookie,
  hashSessionToken,
  rateLimit,
  requireAuth,
  resolveAuthFromRequest,
  setSessionCookie,
} from '../middleware/auth';
import {
  decryptCredentialPayload,
  encryptCredentialPayload,
  generateRandomToken,
  hashApiKey,
  hashPassword,
  maskSecret,
  verifyHmacSha256,
  verifyPassword,
} from '../security/crypto';
import {
  executeSingleNode,
  getExecutionDetail,
  resumeOrRetryExecution,
  runWorkflowExecution,
} from '../engine/executor';
import { simulateTemplateDryRun } from '../engine/templateDryRun';
import { testConnectionCredentials } from '../connectors/adapters';
import { claimDueSchedules, validateCronAndComputeNext } from '../scheduler/dispatcher';
import {
  createRazorpaySubscription,
  isRazorpayConfigured,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
} from '../billing/razorpay';
import { sendWorkspaceNotification } from '../notifications/resend-notifier';

const FILES_DIR = path.resolve(process.cwd(), '.data', 'workspace-files');

function getWorkspacePlan(db: DatabaseSync, workspaceId: string) {
  const sub = db
    .prepare('SELECT * FROM billing_subscriptions WHERE workspace_id = ?')
    .get(workspaceId) as
    | {
        plan_id: 'free' | 'starter' | 'pro';
        status: string;
        current_period_start: string;
        current_period_end: string;
        subscription_reference: string | null;
      }
    | undefined;
  const planId = sub?.plan_id && sub.status === 'active' ? sub.plan_id : 'free';
  return {
    plan: PLAN_CATALOG[planId] || PLAN_CATALOG.free,
    subscription: sub || {
      plan_id: 'free',
      status: 'active',
      current_period_start: getCurrentBillingPeriod().start,
      current_period_end: getCurrentBillingPeriod().end,
      subscription_reference: null,
    },
  };
}

function getWorkspaceUsage(db: DatabaseSync, workspaceId: string) {
  const { start, end } = getCurrentBillingPeriod();
  const row = db
    .prepare(
      'SELECT * FROM usage_records WHERE workspace_id = ? AND billing_period_start = ?'
    )
    .get(workspaceId, start) as
    | {
        execution_count: number;
        node_operation_count: number;
        storage_bytes: number;
      }
    | undefined;
  return {
    billing_period_start: start,
    billing_period_end: end,
    execution_count: row?.execution_count || 0,
    node_operation_count: row?.node_operation_count || 0,
    storage_bytes: row?.storage_bytes || 0,
  };
}

function serializeVersionRow(v: Record<string, unknown>) {
  return {
    id: v.id,
    workflow_id: v.workflow_id,
    version_number: Number(v.version_number),
    graph_definition: JSON.parse(String(v.graph_definition)),
    validation_result: JSON.parse(String(v.validation_result)),
    snapshot_label: String(v.snapshot_label || ''),
    created_at: v.created_at,
    published_at: v.published_at || null,
  };
}

function syncWorkflowTriggers(
  db: DatabaseSync,
  workspaceId: string,
  workflowId: string,
  versionId: string,
  graph: WorkflowGraph,
  workflowActive: boolean
) {
  const scheduleNodes = graph.nodes.filter(
    (n) => (n.data?.nodeType || n.type) === 'schedule_trigger'
  );
  // Remove schedules for this workflow that no longer exist, or update primary schedule
  db.prepare('DELETE FROM schedules WHERE workflow_id = ? AND workspace_id = ?').run(
    workflowId,
    workspaceId
  );

  for (const node of scheduleNodes) {
    const cfg = node.data?.config || {};
    const cron = String(cfg.cronExpression || '0 * * * *');
    const tz = String(cfg.timezone || 'Asia/Kolkata');
    const enabled = workflowActive && cfg.enabled !== false ? 1 : 0;
    const calc = validateCronAndComputeNext(cron, tz);
    if (calc.valid) {
      db.prepare(
        `INSERT INTO schedules (id, workspace_id, workflow_id, workflow_version_id, cron_expression, timezone, next_run_at, start_date, end_date, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        newId(),
        workspaceId,
        workflowId,
        versionId,
        cron,
        tz,
        calc.nextRunAt,
        cfg.startDate ? String(cfg.startDate) : null,
        cfg.endDate ? String(cfg.endDate) : null,
        enabled,
        nowIso()
      );
    }
  }

  const hasWebhook = graph.nodes.some(
    (n) => (n.data?.nodeType || n.type) === 'webhook_trigger'
  );
  const existingHook = db
    .prepare('SELECT id FROM webhook_endpoints WHERE workflow_id = ? AND workspace_id = ?')
    .get(workflowId, workspaceId) as { id: string } | undefined;

  if (hasWebhook && !existingHook) {
    const publicId = `wh_${generateRandomToken(16)}`;
    const signingSecret = `whsec_${generateRandomToken(24)}`;
    db.prepare(
      `INSERT INTO webhook_endpoints (id, workspace_id, workflow_id, public_identifier, encrypted_signing_secret, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(
      newId(),
      workspaceId,
      workflowId,
      publicId,
      encryptCredentialPayload({ secret: signingSecret }),
      workflowActive ? 1 : 0,
      nowIso()
    );
  } else if (existingHook) {
    db.prepare('UPDATE webhook_endpoints SET enabled = ? WHERE id = ?').run(
      hasWebhook && workflowActive ? 1 : 0,
      existingHook.id
    );
  }
}

export function registerApiRoutes(app: Express, db: DatabaseSync): void {
  const authGuard = requireAuth(db);

  // Health
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'flow-studio', providers: getProviderConfigurationStatus() });
  });

  // ==================== AUTHENTICATION ====================
  app.post('/api/auth/signup', rateLimit('auth', 20, 60_000), (req, res) => {
    const schema = z.object({
      email: z.string().email(),
      password: z.string().min(8),
      fullName: z.string().min(1).max(100),
      timezone: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid signup input.' });
    }

    const email = parsed.data.email.trim().toLowerCase();
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    const userId = newId();
    const workspaceId = newId();
    const now = nowIso();
    const tz = parsed.data.timezone || 'Asia/Kolkata';

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare(
        'INSERT INTO users (id, email, full_name, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(userId, email, parsed.data.fullName.trim(), hashPassword(parsed.data.password), now, now);

      db.prepare(
        'INSERT INTO workspaces (id, owner_user_id, name, timezone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(workspaceId, userId, `${parsed.data.fullName.trim()}'s Workspace`, tz, now, now);

      const { start, end } = getCurrentBillingPeriod();
      db.prepare(
        'INSERT INTO billing_subscriptions (id, workspace_id, plan_id, status, current_period_start, current_period_end, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(newId(), workspaceId, 'free', 'active', start, end, now, now);

      const defaultPrefs = [
        ['execution_failed', 1],
        ['execution_succeeded', 0],
        ['integration_auth_expired', 1],
        ['usage_limit_reached', 1],
        ['billing_status_changed', 1],
      ] as const;
      for (const [ntype, enabled] of defaultPrefs) {
        db.prepare(
          'INSERT INTO notification_preferences (id, workspace_id, notification_type, enabled, created_at) VALUES (?, ?, ?, ?, ?)'
        ).run(newId(), workspaceId, ntype, enabled, now);
      }

      const rawToken = generateRandomToken(32);
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      db.prepare(
        'INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
      ).run(newId(), userId, hashSessionToken(rawToken), expiresAt, now);

      db.exec('COMMIT');
      setSessionCookie(res, rawToken, req);
      writeAuditLog(db, workspaceId, userId, 'user.signup', 'workspace', workspaceId);

      res.status(201).json({
        token: rawToken,
        user: {
          id: userId,
          email,
          full_name: parsed.data.fullName.trim(),
          avatar_url: null,
          workspace: {
            id: workspaceId,
            name: `${parsed.data.fullName.trim()}'s Workspace`,
            timezone: tz,
            guided_tour_completed: false,
          },
        },
      });
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: err instanceof Error ? err.message : 'Signup failed.' });
    }
  });

  app.post('/api/auth/login', rateLimit('auth', 25, 60_000), (req, res) => {
    const schema = z.object({
      email: z.string().email(),
      password: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Valid email and password are required.' });
    }

    const email = parsed.data.email.trim().toLowerCase();
    const user = db
      .prepare('SELECT id, email, full_name, password_hash, avatar_url FROM users WHERE email = ?')
      .get(email) as
      | { id: string; email: string; full_name: string; password_hash: string; avatar_url: string | null }
      | undefined;

    if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const workspace = db
      .prepare('SELECT id, name, timezone, default_retention_days, guided_tour_completed FROM workspaces WHERE owner_user_id = ?')
      .get(user.id) as
      | {
          id: string;
          name: string;
          timezone: string;
          default_retention_days: number;
          guided_tour_completed: number;
        }
      | undefined;

    if (!workspace) {
      return res.status(500).json({ error: 'Personal workspace missing for account.' });
    }

    const rawToken = generateRandomToken(32);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare(
      'INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
    ).run(newId(), user.id, hashSessionToken(rawToken), expiresAt, nowIso());

    setSessionCookie(res, rawToken, req);
    writeAuditLog(db, workspace.id, user.id, 'user.login', 'session', null);

    res.json({
      token: rawToken,
      user: {
        id: user.id,
        email: user.email,
        full_name: user.full_name,
        avatar_url: user.avatar_url,
        workspace: {
          ...workspace,
          guided_tour_completed: Boolean(workspace.guided_tour_completed),
        },
      },
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    const cookieToken = req.cookies?.flowstudio_session as string | undefined;
    const authHeader = req.headers.authorization;
    const rawToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : cookieToken;
    if (rawToken) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashSessionToken(rawToken));
    }
    clearSessionCookie(res, req);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', (req, res) => {
    const auth = resolveAuthFromRequest(db, req);
    if (!auth) {
      return res.status(401).json({ error: 'Not authenticated.' });
    }
    const ws = db
      .prepare('SELECT id, name, timezone, default_retention_days, guided_tour_completed FROM workspaces WHERE id = ?')
      .get(auth.workspaceId) as
      | {
          id: string;
          name: string;
          timezone: string;
          default_retention_days: number;
          guided_tour_completed: number;
        }
      | undefined;
    res.json({
      user: {
        id: auth.userId,
        email: auth.email,
        full_name: auth.fullName,
        avatar_url: null,
        workspace: ws
          ? {
              ...ws,
              guided_tour_completed: Boolean(ws.guided_tour_completed),
            }
          : null,
      },
      providers: getProviderConfigurationStatus(),
    });
  });

  app.post('/api/auth/forgot-password', rateLimit('auth', 10, 60_000), async (req, res) => {
    const schema = z.object({ email: z.string().email() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Valid email is required.' });

    const user = db
      .prepare('SELECT id, email FROM users WHERE email = ?')
      .get(parsed.data.email.trim().toLowerCase()) as { id: string; email: string } | undefined;

    if (user) {
      const token = generateRandomToken(24);
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      db.prepare(
        'INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)'
      ).run(newId(), user.id, hashSessionToken(token), expiresAt, nowIso());

      const ws = db
        .prepare('SELECT id FROM workspaces WHERE owner_user_id = ?')
        .get(user.id) as { id: string } | undefined;

      if (ws && process.env.RESEND_API_KEY?.trim()) {
        const appUrl = process.env.APP_URL || 'http://localhost:3000';
        await sendWorkspaceNotification(db, {
          workspaceId: ws.id,
          notificationType: 'billing_status_changed',
          subject: 'Flow Studio — Reset your password',
          htmlBody: `<p>Use this link to reset your password: <a href="${appUrl}/reset-password?token=${token}">Reset Password</a></p>`,
          textBody: `Reset your password at ${appUrl}/reset-password?token=${token}`,
        });
      }
    }

    res.json({
      ok: true,
      message: 'If an account matches that email, a password reset instruction has been issued.',
    });
  });

  app.post('/api/auth/reset-password', (req, res) => {
    const schema = z.object({
      token: z.string().min(10),
      password: z.string().min(8),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Valid token and password (8+ chars) required.' });

    const row = db
      .prepare('SELECT id, user_id, expires_at, used_at FROM password_resets WHERE token_hash = ?')
      .get(hashSessionToken(parsed.data.token)) as
      | { id: string; user_id: string; expires_at: string; used_at: string | null }
      | undefined;

    if (!row || row.used_at || Date.parse(row.expires_at) < Date.now()) {
      return res.status(400).json({ error: 'Reset token is invalid or expired.' });
    }

    const now = nowIso();
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
      hashPassword(parsed.data.password),
      now,
      row.user_id
    );
    db.prepare('UPDATE password_resets SET used_at = ? WHERE id = ?').run(now, row.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(row.user_id);

    res.json({ ok: true });
  });

  app.patch('/api/account', authGuard, (req, res) => {
    const schema = z.object({
      full_name: z.string().min(1).max(100).optional(),
      workspace_name: z.string().min(1).max(100).optional(),
      timezone: z.string().min(1).optional(),
      default_retention_days: z.number().int().min(1).max(365).optional(),
      guided_tour_completed: z.boolean().optional(),
      current_password: z.string().optional(),
      new_password: z.string().min(8).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });

    const { userId, workspaceId } = req.auth!;
    const now = nowIso();

    if (parsed.data.full_name) {
      db.prepare('UPDATE users SET full_name = ?, updated_at = ? WHERE id = ?').run(
        parsed.data.full_name.trim(),
        now,
        userId
      );
    }
    if (
      parsed.data.workspace_name ||
      parsed.data.timezone ||
      parsed.data.default_retention_days !== undefined ||
      parsed.data.guided_tour_completed !== undefined
    ) {
      const ws = db
        .prepare(
          'SELECT name, timezone, default_retention_days, guided_tour_completed, guided_tour_completed_at FROM workspaces WHERE id = ?'
        )
        .get(workspaceId) as {
        name: string;
        timezone: string;
        default_retention_days: number;
        guided_tour_completed: number;
        guided_tour_completed_at: string | null;
      };
      const nextTourCompleted =
        parsed.data.guided_tour_completed !== undefined
          ? parsed.data.guided_tour_completed
            ? 1
            : 0
          : ws.guided_tour_completed;
      const nextTourCompletedAt =
        parsed.data.guided_tour_completed !== undefined
          ? parsed.data.guided_tour_completed
            ? now
            : null
          : ws.guided_tour_completed_at;
      db.prepare(
        'UPDATE workspaces SET name = ?, timezone = ?, default_retention_days = ?, guided_tour_completed = ?, guided_tour_completed_at = ?, updated_at = ? WHERE id = ?'
      ).run(
        parsed.data.workspace_name?.trim() || ws.name,
        parsed.data.timezone || ws.timezone,
        parsed.data.default_retention_days ?? ws.default_retention_days,
        nextTourCompleted,
        nextTourCompletedAt,
        now,
        workspaceId
      );
    }
    if (parsed.data.new_password) {
      const u = db
        .prepare('SELECT password_hash FROM users WHERE id = ?')
        .get(userId) as { password_hash: string };
      if (!parsed.data.current_password || !verifyPassword(parsed.data.current_password, u.password_hash)) {
        return res.status(400).json({ error: 'Current password is incorrect.' });
      }
      db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
        hashPassword(parsed.data.new_password),
        now,
        userId
      );
    }
    res.json({ ok: true });
  });

  app.delete('/api/account', authGuard, (req, res) => {
    db.prepare('DELETE FROM users WHERE id = ?').run(req.auth!.userId);
    clearSessionCookie(res, req);
    res.json({ ok: true });
  });

  // ==================== GLOBAL SEARCH ====================
  app.get('/api/search', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const rawQuery = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const escaped = rawQuery.replace(/[\\%_]/g, '\\$&');
    const likePattern = `%${escaped}%`;

    const workflows = rawQuery
      ? (db
          .prepare(
            `SELECT id, name, description, status, tags, updated_at
             FROM workflows
             WHERE workspace_id = ? AND status != 'archived'
               AND (name LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR status LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\')
             ORDER BY updated_at DESC
             LIMIT 5`
          )
          .all(wsId, likePattern, likePattern, likePattern, likePattern) as Array<{
          id: string;
          name: string;
          description: string;
          status: string;
          tags?: string;
          updated_at: string;
        }>)
      : (db
          .prepare(
            `SELECT id, name, description, status, tags, updated_at
             FROM workflows
             WHERE workspace_id = ? AND status != 'archived'
             ORDER BY updated_at DESC
             LIMIT 4`
          )
          .all(wsId) as Array<{
          id: string;
          name: string;
          description: string;
          status: string;
          tags?: string;
          updated_at: string;
        }>);

    const connections = rawQuery
      ? (db
          .prepare(
            `SELECT id, provider, connection_name, connection_status, masked_hint, updated_at
             FROM connections
             WHERE workspace_id = ?
               AND (connection_name LIKE ? ESCAPE '\\' OR provider LIKE ? ESCAPE '\\' OR connection_status LIKE ? ESCAPE '\\')
             ORDER BY updated_at DESC
             LIMIT 5`
          )
          .all(wsId, likePattern, likePattern, likePattern) as Array<{
          id: string;
          provider: string;
          connection_name: string;
          connection_status: string;
          masked_hint: string;
          updated_at: string;
        }>)
      : (db
          .prepare(
            `SELECT id, provider, connection_name, connection_status, masked_hint, updated_at
             FROM connections
             WHERE workspace_id = ?
             ORDER BY updated_at DESC
             LIMIT 4`
          )
          .all(wsId) as Array<{
          id: string;
          provider: string;
          connection_name: string;
          connection_status: string;
          masked_hint: string;
          updated_at: string;
        }>);

    const executions = rawQuery
      ? (db
          .prepare(
            `SELECT e.id, e.workflow_id, COALESCE(w.name, 'Deleted Workflow') AS workflow_name,
                    e.status, e.trigger_type, e.duration_ms, e.started_at, e.created_at
             FROM executions e
             LEFT JOIN workflows w ON w.id = e.workflow_id AND w.workspace_id = e.workspace_id
             WHERE e.workspace_id = ?
               AND (w.name LIKE ? ESCAPE '\\' OR e.status LIKE ? ESCAPE '\\' OR e.trigger_type LIKE ? ESCAPE '\\' OR e.id LIKE ? ESCAPE '\\')
             ORDER BY e.created_at DESC
             LIMIT 5`
          )
          .all(wsId, likePattern, likePattern, likePattern, likePattern) as Array<{
          id: string;
          workflow_id: string;
          workflow_name: string;
          status: string;
          trigger_type: string;
          duration_ms: number | null;
          started_at: string | null;
          created_at: string;
        }>)
      : (db
          .prepare(
            `SELECT e.id, e.workflow_id, COALESCE(w.name, 'Deleted Workflow') AS workflow_name,
                    e.status, e.trigger_type, e.duration_ms, e.started_at, e.created_at
             FROM executions e
             LEFT JOIN workflows w ON w.id = e.workflow_id AND w.workspace_id = e.workspace_id
             WHERE e.workspace_id = ?
             ORDER BY e.created_at DESC
             LIMIT 4`
          )
          .all(wsId) as Array<{
          id: string;
          workflow_id: string;
          workflow_name: string;
          status: string;
          trigger_type: string;
          duration_ms: number | null;
          started_at: string | null;
          created_at: string;
        }>);

    res.json({
      query: rawQuery,
      workflows,
      connections,
      executions,
    });
  });

  // ==================== DASHBOARD ====================
  app.get('/api/dashboard', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const workflows = db
      .prepare('SELECT id, name, status, is_favorite, updated_at FROM workflows WHERE workspace_id = ? AND status != ? ORDER BY updated_at DESC')
      .all(wsId, 'archived') as Array<{
      id: string;
      name: string;
      status: string;
      is_favorite: number;
      updated_at: string;
    }>;

    const execStats = db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
           SUM(CASE WHEN status IN ('running', 'queued', 'waiting') THEN 1 ELSE 0 END) AS active
         FROM executions WHERE workspace_id = ?`
      )
      .get(wsId) as { total: number; succeeded: number; failed: number; active: number };

    const recentExecutions = db
      .prepare(
        `SELECT e.id, e.workflow_id, w.name AS workflow_name, e.trigger_type, e.status, e.started_at, e.duration_ms
         FROM executions e
         JOIN workflows w ON w.id = e.workflow_id
         WHERE e.workspace_id = ?
         ORDER BY e.created_at DESC LIMIT 8`
      )
      .all(wsId);

    // Daily activity series from real executions
    const dailyRows = db
      .prepare(
        `SELECT substr(created_at, 1, 10) AS day,
                COUNT(*) AS total,
                SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
                SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM executions
         WHERE workspace_id = ?
         GROUP BY day
         ORDER BY day DESC LIMIT 14`
      )
      .all(wsId) as Array<{ day: string; total: number; succeeded: number; failed: number }>;

    const connections = db
      .prepare(
        'SELECT id, provider, connection_name, connection_status, last_tested_at FROM connections WHERE workspace_id = ?'
      )
      .all(wsId);

    const { plan } = getWorkspacePlan(db, wsId);
    const usage = getWorkspaceUsage(db, wsId);

    const total = Number(execStats.total || 0);
    const succeeded = Number(execStats.succeeded || 0);
    const successRate = total > 0 ? Math.round((succeeded / total) * 100) : 0;

    res.json({
      metrics: {
        totalWorkflows: workflows.length,
        activeWorkflows: workflows.filter((w) => w.status === 'active').length,
        inactiveWorkflows: workflows.filter((w) => w.status === 'inactive' || w.status === 'draft').length,
        totalExecutions: total,
        successfulExecutions: succeeded,
        failedExecutions: Number(execStats.failed || 0),
        runningExecutions: Number(execStats.active || 0),
        successRate,
      },
      activityChart: dailyRows.reverse(),
      recentExecutions,
      recentWorkflows: workflows.slice(0, 6),
      favoriteWorkflows: workflows.filter((w) => w.is_favorite === 1),
      connections,
      usage,
      plan,
      providers: getProviderConfigurationStatus(),
    });
  });

  // ==================== FOLDERS & WORKFLOWS ====================
  app.get('/api/folders', authGuard, (req, res) => {
    const folders = db
      .prepare('SELECT * FROM workflow_folders WHERE workspace_id = ? ORDER BY name ASC')
      .all(req.auth!.workspaceId);
    res.json({ folders });
  });

  app.post('/api/folders', authGuard, (req, res) => {
    const schema = z.object({ name: z.string().min(1).max(60) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Folder name is required.' });
    const id = newId();
    try {
      db.prepare(
        'INSERT INTO workflow_folders (id, workspace_id, name, created_at) VALUES (?, ?, ?, ?)'
      ).run(id, req.auth!.workspaceId, parsed.data.name.trim(), nowIso());
      res.status(201).json({ folder: { id, name: parsed.data.name.trim() } });
    } catch {
      res.status(409).json({ error: 'Folder already exists.' });
    }
  });

  app.delete('/api/folders/:id', authGuard, (req, res) => {
    db.prepare('DELETE FROM workflow_folders WHERE id = ? AND workspace_id = ?').run(
      req.params.id,
      req.auth!.workspaceId
    );
    res.json({ ok: true });
  });

  app.get('/api/workflows', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const rows = db
      .prepare(
        `SELECT w.*,
                (SELECT v.version_number FROM workflow_versions v WHERE v.id = w.published_version_id) AS published_version_number,
                (SELECT v.version_number FROM workflow_versions v WHERE v.id = w.current_draft_version_id) AS draft_version_number,
                (SELECT e.id || '|' || e.status || '|' || COALESCE(e.started_at, '') || '|' || COALESCE(e.duration_ms, 0)
                 FROM executions e WHERE e.workflow_id = w.id ORDER BY e.created_at DESC LIMIT 1) AS last_exec_pack
         FROM workflows w
         WHERE w.workspace_id = ?
         ORDER BY w.updated_at DESC`
      )
      .all(wsId) as Array<Record<string, unknown>>;

    const workflows = rows.map((r) => {
      let last_execution = null;
      if (typeof r.last_exec_pack === 'string' && r.last_exec_pack) {
        const [id, status, started_at, duration] = r.last_exec_pack.split('|');
        last_execution = {
          id,
          status,
          started_at: started_at || null,
          duration_ms: Number(duration || 0),
        };
      }
      return {
        id: r.id,
        workspace_id: r.workspace_id,
        folder_id: r.folder_id,
        name: r.name,
        description: r.description,
        status: r.status,
        is_favorite: r.is_favorite === 1,
        tags: normalizeWorkflowTags(r.tags),
        current_draft_version_id: r.current_draft_version_id,
        published_version_id: r.published_version_id,
        published_version_number: r.published_version_number || null,
        draft_version_number: r.draft_version_number || 1,
        created_at: r.created_at,
        updated_at: r.updated_at,
        last_execution,
      };
    });

    res.json({ workflows });
  });

  app.post('/api/workflows', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const { plan } = getWorkspacePlan(db, wsId);
    const countRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM workflows WHERE workspace_id = ? AND status != ?')
      .get(wsId, 'archived') as { cnt: number };

    if (countRow.cnt >= plan.limits.maxWorkflows) {
      return res.status(403).json({
        error: `Plan limit reached (${plan.limits.maxWorkflows} workflows on ${plan.name} plan). Upgrade in Billing.`,
      });
    }

    const schema = z.object({
      name: z.string().min(1).max(120),
      description: z.string().max(500).optional(),
      folder_id: z.string().nullable().optional(),
      tags: z.array(z.string().max(40)).max(20).optional(),
      graph: z.any().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Workflow name is required.' });

    const defaultGraph: WorkflowGraph = parsed.data.graph || {
      nodes: [
        {
          id: 'trigger_1',
          type: 'trigger',
          version: 1,
          position: { x: 120, y: 160 },
          data: {
            label: 'Manual Trigger',
            nodeType: 'manual_trigger',
            config: {
              label: 'Manual Run',
              testPayload: {
                customer: { name: 'Aarav Mehta', email: 'aarav@example.com' },
                amount: 1500,
              },
            },
          },
        },
      ],
      edges: [],
    };

    const wfId = newId();
    const verId = newId();
    const now = nowIso();
    const validation = validateWorkflowGraph(defaultGraph);
    const normalizedTags = normalizeWorkflowTags(parsed.data.tags);

    db.prepare(
      `INSERT INTO workflows (id, workspace_id, folder_id, name, description, status, is_favorite, tags, current_draft_version_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'draft', 0, ?, ?, ?, ?)`
    ).run(
      wfId,
      wsId,
      parsed.data.folder_id || null,
      parsed.data.name.trim(),
      parsed.data.description || '',
      JSON.stringify(normalizedTags),
      verId,
      now,
      now
    );

    db.prepare(
      `INSERT INTO workflow_versions (id, workflow_id, workspace_id, version_number, graph_definition, validation_result, snapshot_label, created_at)
       VALUES (?, ?, ?, 1, ?, ?, '', ?)`
    ).run(verId, wfId, wsId, JSON.stringify(defaultGraph), JSON.stringify(validation), now);

    syncWorkflowTriggers(db, wsId, wfId, verId, defaultGraph, false);
    writeAuditLog(db, wsId, req.auth!.userId, 'workflow.created', 'workflow', wfId);

    res.status(201).json({ id: wfId });
  });

  app.post('/api/workflows/import', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const rawBody = req.body as Record<string, unknown> | undefined;
    if (!rawBody || typeof rawBody !== 'object') {
      return res.status(400).json({ error: 'Invalid JSON payload.' });
    }

    const importItemSchema = z.object({
      name: z.string().max(120).optional(),
      description: z.string().max(500).optional(),
      tags: z.any().optional(),
      folder_id: z.string().nullable().optional(),
      graph: z.object({
        nodes: z.array(z.any()),
        edges: z.array(z.any()),
        variables: z.record(z.string(), z.any()).optional(),
        settings: z.record(z.string(), z.any()).optional(),
      }),
    });

    const isBundle =
      rawBody.kind === 'flowstudio_bundle' || Array.isArray(rawBody.workflows);
    const itemsToImport: Array<z.infer<typeof importItemSchema>> = [];

    if (isBundle) {
      const bundleSchema = z.object({
        workflows: z.array(importItemSchema).min(1).max(50),
        folder_id: z.string().nullable().optional(),
      });
      const parsedBundle = bundleSchema.safeParse(rawBody);
      if (!parsedBundle.success) {
        return res.status(400).json({
          error: 'Invalid workflow backup bundle: expected non-empty workflows array.',
        });
      }
      for (const wfItem of parsedBundle.data.workflows) {
        itemsToImport.push({
          ...wfItem,
          folder_id: wfItem.folder_id ?? parsedBundle.data.folder_id ?? null,
        });
      }
    } else {
      const parsedSingle = importItemSchema.safeParse(rawBody);
      if (!parsedSingle.success) {
        return res.status(400).json({
          error: 'Invalid portable workflow JSON: missing graph.nodes or graph.edges.',
        });
      }
      itemsToImport.push(parsedSingle.data);
    }

    const { plan } = getWorkspacePlan(db, wsId);
    const countRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM workflows WHERE workspace_id = ? AND status != ?')
      .get(wsId, 'archived') as { cnt: number };
    if (countRow.cnt + itemsToImport.length > plan.limits.maxWorkflows) {
      return res.status(403).json({
        error: `Plan limit reached (${plan.limits.maxWorkflows} workflows on ${plan.name} plan). Upgrade in Billing or import fewer workflows.`,
      });
    }

    const setupSteps: string[] = [];
    const prepared: Array<{
      name: string;
      description: string;
      folderId: string | null;
      tags: string[];
      graph: WorkflowGraph;
      validation: ReturnType<typeof validateWorkflowGraph>;
    }> = [];

    for (const item of itemsToImport) {
      let verifiedFolderId: string | null = null;
      if (item.folder_id) {
        const folderRow = db
          .prepare('SELECT id FROM workflow_folders WHERE id = ? AND workspace_id = ?')
          .get(item.folder_id, wsId) as { id: string } | undefined;
        if (folderRow) {
          verifiedFolderId = folderRow.id;
        }
      }

      const nodeIdMap = new Map<string, string>();
      const importedNodes: WorkflowNode[] = [];

      for (const rawNode of item.graph.nodes) {
        const node = rawNode as WorkflowNode;
        const nodeType = node.data?.nodeType || node.type;
        const def = getNodeDefinition(nodeType);
        if (!def) {
          return res.status(400).json({
            error: `Unsupported node type "${nodeType}" in import JSON.`,
          });
        }
        const nextNodeId = `${nodeType}_${newId().slice(0, 6)}`;
        nodeIdMap.set(node.id, nextNodeId);

        const cleanedConfig = { ...(node.data?.config || {}) };
        if (cleanedConfig.credentialId) {
          delete cleanedConfig.credentialId;
          setupSteps.push(
            `Select a workspace connection for "${node.data?.label || def.name}".`
          );
        } else if (def.requiresCredentialProvider) {
          setupSteps.push(
            `Link a ${def.requiresCredentialProvider} connection for "${node.data?.label || def.name}".`
          );
        }

        importedNodes.push({
          ...node,
          id: nextNodeId,
          type: def.isTrigger
            ? 'trigger'
            : nodeType === 'if_else' || nodeType === 'switch'
              ? 'condition'
              : 'action',
          version: Number(node.version || def.version || 1),
          position: {
            x: Number.isFinite(Number(node.position?.x)) ? Number(node.position.x) : 160,
            y: Number.isFinite(Number(node.position?.y)) ? Number(node.position.y) : 140,
          },
          data: {
            ...node.data,
            label: String(node.data?.label || def.name),
            nodeType,
            config: cleanedConfig,
          },
        });
      }

      const importedEdges = item.graph.edges
        .filter((e: { source?: string; target?: string }) => e?.source && e?.target && nodeIdMap.has(e.source) && nodeIdMap.has(e.target))
        .map((e: Record<string, unknown>) => ({
          id: `e_${newId().slice(0, 8)}`,
          source: nodeIdMap.get(String(e.source))!,
          target: nodeIdMap.get(String(e.target))!,
          sourceHandle: typeof e.sourceHandle === 'string' ? e.sourceHandle : null,
          targetHandle: typeof e.targetHandle === 'string' ? e.targetHandle : null,
          label: typeof e.label === 'string' ? e.label : undefined,
        }));

      const newGraph: WorkflowGraph = {
        nodes: importedNodes,
        edges: importedEdges,
        variables: (item.graph.variables as Record<string, unknown>) || {},
        settings: (item.graph.settings as WorkflowGraph['settings']) || {},
      };

      const validation = validateWorkflowGraph(newGraph);
      prepared.push({
        name: (item.name || 'Imported Workflow').trim().slice(0, 120) || 'Imported Workflow',
        description: (item.description || '').slice(0, 500),
        folderId: verifiedFolderId,
        tags: normalizeWorkflowTags(item.tags),
        graph: newGraph,
        validation,
      });
    }

    const importedIds: string[] = [];
    const now = nowIso();
    db.exec('BEGIN');
    try {
      for (const wf of prepared) {
        const wfId = newId();
        const verId = newId();
        db.prepare(
          `INSERT INTO workflows (id, workspace_id, folder_id, name, description, status, tags, current_draft_version_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)`
        ).run(
          wfId,
          wsId,
          wf.folderId,
          wf.name,
          wf.description,
          JSON.stringify(wf.tags),
          verId,
          now,
          now
        );
        db.prepare(
          `INSERT INTO workflow_versions (id, workflow_id, workspace_id, version_number, graph_definition, validation_result, snapshot_label, created_at)
           VALUES (?, ?, ?, 1, ?, ?, 'Imported snapshot', ?)`
        ).run(
          verId,
          wfId,
          wsId,
          JSON.stringify(wf.graph),
          JSON.stringify(wf.validation),
          now
        );
        syncWorkflowTriggers(db, wsId, wfId, verId, wf.graph, false);
        writeAuditLog(db, wsId, req.auth!.userId, 'workflow.imported', 'workflow', wfId, {
          name: wf.name,
          bundle: isBundle,
        });
        importedIds.push(wfId);
      }
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to import workflow JSON.',
      });
    }

    res.status(201).json({
      id: importedIds[0],
      importedIds,
      importedCount: importedIds.length,
      setupSteps: Array.from(new Set(setupSteps)),
      validation: prepared[0].validation,
    });
  });

  app.post('/api/workflows/export-bundle', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const schema = z.object({
      ids: z.array(z.string().min(1).max(100)).max(100).optional(),
      includeArchived: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid export bundle request.' });
    }

    const requestedIds = parsed.data.ids ? Array.from(new Set(parsed.data.ids)) : null;
    let rows: Array<Record<string, unknown>> = [];

    if (requestedIds && requestedIds.length > 0) {
      const placeholders = requestedIds.map(() => '?').join(',');
      rows = db
        .prepare(
          `SELECT w.id, w.name, w.description, w.tags, v.version_number, v.graph_definition
           FROM workflows w
           LEFT JOIN workflow_versions v ON v.id = w.current_draft_version_id
           WHERE w.workspace_id = ? AND w.id IN (${placeholders})
           ORDER BY w.updated_at DESC`
        )
        .all(wsId, ...requestedIds) as Array<Record<string, unknown>>;
    } else if (parsed.data.includeArchived) {
      rows = db
        .prepare(
          `SELECT w.id, w.name, w.description, w.tags, v.version_number, v.graph_definition
           FROM workflows w
           LEFT JOIN workflow_versions v ON v.id = w.current_draft_version_id
           WHERE w.workspace_id = ?
           ORDER BY w.updated_at DESC`
        )
        .all(wsId) as Array<Record<string, unknown>>;
    } else {
      rows = db
        .prepare(
          `SELECT w.id, w.name, w.description, w.tags, v.version_number, v.graph_definition
           FROM workflows w
           LEFT JOIN workflow_versions v ON v.id = w.current_draft_version_id
           WHERE w.workspace_id = ? AND w.status != 'archived'
           ORDER BY w.updated_at DESC`
        )
        .all(wsId) as Array<Record<string, unknown>>;
    }

    if (rows.length === 0) {
      return res.status(404).json({ error: 'No workflows found to export.' });
    }

    const bundle = buildPortableWorkspaceBundle(
      rows.map((row) => {
        let graph: WorkflowGraph = { nodes: [], edges: [] };
        if (typeof row.graph_definition === 'string' && row.graph_definition) {
          try {
            graph = JSON.parse(row.graph_definition) as WorkflowGraph;
          } catch {
            graph = { nodes: [], edges: [] };
          }
        }
        return {
          name: String(row.name || 'Untitled Workflow'),
          description: String(row.description || ''),
          tags: row.tags,
          versionNumber: Number(row.version_number || 1),
          graph,
        };
      })
    );

    writeAuditLog(db, wsId, req.auth!.userId, 'workflow.bundle_exported', 'workspace', wsId, {
      count: bundle.workflowCount,
    });

    res.json(bundle);
  });

  app.get('/api/workflows/stats', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;

    const wfRows = db
      .prepare(
        `SELECT w.id, w.status, w.published_version_id, w.current_draft_version_id,
                COALESCE(pub.graph_definition, draft.graph_definition) AS active_graph
         FROM workflows w
         LEFT JOIN workflow_versions pub ON pub.id = w.published_version_id
         LEFT JOIN workflow_versions draft ON draft.id = w.current_draft_version_id
         WHERE w.workspace_id = ? AND w.status != 'archived'`
      )
      .all(wsId) as Array<{
      id: string;
      status: string;
      active_graph: string | null;
    }>;

    const activeWorkflowGraphs: WorkflowGraph[] = [];
    let activeWorkflows = 0;
    let draftWorkflows = 0;
    let inactiveWorkflows = 0;

    for (const wf of wfRows) {
      if (wf.status === 'active') {
        activeWorkflows += 1;
        if (wf.active_graph) {
          try {
            activeWorkflowGraphs.push(JSON.parse(wf.active_graph) as WorkflowGraph);
          } catch {
            // Skip malformed graph JSON
          }
        }
      } else if (wf.status === 'draft') {
        draftWorkflows += 1;
      } else if (wf.status === 'inactive') {
        inactiveWorkflows += 1;
      }
    }

    const schedRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM schedules s
         JOIN workflows w ON w.id = s.workflow_id
         WHERE s.workspace_id = ? AND s.enabled = 1 AND w.status = 'active'`
      )
      .get(wsId) as { cnt: number };

    const webhookRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM webhook_endpoints we
         JOIN workflows w ON w.id = we.workflow_id
         WHERE we.workspace_id = ? AND we.enabled = 1 AND w.status = 'active'`
      )
      .get(wsId) as { cnt: number };

    const activeTriggers = summarizeActiveTriggers(
      activeWorkflowGraphs,
      Number(schedRow?.cnt || 0),
      Number(webhookRow?.cnt || 0)
    );

    const errorWindowDays = 30;
    const errorSinceIso = getWindowStartUtcIso(errorWindowDays);
    const errorCountRow = db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM executions
         WHERE workspace_id = ? AND status IN ('failed', 'timed_out') AND created_at >= ?`
      )
      .get(wsId, errorSinceIso) as { cnt: number };

    const recentErrorRows = db
      .prepare(
        `SELECT e.id, e.workflow_id, COALESCE(w.name, 'Deleted Workflow') AS workflow_name,
                e.status, e.error, e.created_at
         FROM executions e
         LEFT JOIN workflows w ON w.id = e.workflow_id AND w.workspace_id = e.workspace_id
         WHERE e.workspace_id = ? AND e.status IN ('failed', 'timed_out') AND e.created_at >= ?
         ORDER BY e.created_at DESC, e.rowid DESC
         LIMIT 5`
      )
      .all(wsId, errorSinceIso) as Array<{
      id: string;
      workflow_id: string;
      workflow_name: string;
      status: string;
      error: string | null;
      created_at: string;
    }>;

    const recentErrorItems = recentErrorRows.map((row) => {
      let message = row.status === 'timed_out' ? 'Execution timed out' : 'Execution failed';
      if (row.error) {
        try {
          const parsedErr = JSON.parse(row.error) as { message?: string };
          if (parsedErr?.message) {
            message = String(parsedErr.message);
          }
        } catch {
          message = String(row.error);
        }
      }
      return {
        id: row.id,
        workflowId: row.workflow_id,
        workflowName: row.workflow_name,
        message,
        status: row.status,
        createdAt: row.created_at,
      };
    });

    const sixMonthsStartIso = getMonthWindowStartUtcIso(6);
    const monthlyRows = db
      .prepare(
        `SELECT substr(created_at, 1, 7) AS month,
                COUNT(*) AS total,
                SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
                SUM(CASE WHEN status IN ('failed', 'timed_out') THEN 1 ELSE 0 END) AS failed,
                SUM(CASE WHEN status NOT IN ('succeeded', 'failed', 'timed_out') THEN 1 ELSE 0 END) AS other
         FROM executions
         WHERE workspace_id = ? AND created_at >= ?
         GROUP BY substr(created_at, 1, 7)
         ORDER BY month ASC`
      )
      .all(wsId, sixMonthsStartIso) as Array<{
      month: string;
      total: number;
      succeeded: number;
      failed: number;
      other: number;
    }>;

    const monthlyExecutionVolume = buildMonthlyExecutionSeries(monthlyRows, new Date(), 6);

    res.json({
      totalWorkflows: wfRows.length,
      activeWorkflows,
      draftWorkflows,
      inactiveWorkflows,
      activeTriggers,
      recentErrors: {
        count: Number(errorCountRow?.cnt || 0),
        windowDays: errorWindowDays,
        items: recentErrorItems,
      },
      monthlyExecutionVolume,
    });
  });

  app.post('/api/workflows/bulk', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const schema = z.object({
      action: z.enum(['pause', 'duplicate', 'delete']),
      ids: z.array(z.string().min(1).max(100)).min(1).max(100),
      permanent: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid bulk workflow action request.' });
    }

    const uniqueIds = Array.from(new Set(parsed.data.ids));
    const placeholders = uniqueIds.map(() => '?').join(',');
    const matching = db
      .prepare(`SELECT * FROM workflows WHERE workspace_id = ? AND id IN (${placeholders})`)
      .all(wsId, ...uniqueIds) as Array<Record<string, unknown>>;

    if (matching.length === 0) {
      return res.status(404).json({ error: 'No matching workflows found.' });
    }

    const matchedIds = matching.map((w) => String(w.id));
    const matchPlaceholders = matchedIds.map(() => '?').join(',');
    const now = nowIso();
    const { action } = parsed.data;

    if (action === 'duplicate') {
      const { plan } = getWorkspacePlan(db, wsId);
      const countRow = db
        .prepare('SELECT COUNT(*) AS cnt FROM workflows WHERE workspace_id = ? AND status != ?')
        .get(wsId, 'archived') as { cnt: number };
      if (countRow.cnt + matching.length > plan.limits.maxWorkflows) {
        return res.status(403).json({
          error: `Plan limit reached (${plan.limits.maxWorkflows} workflows on ${plan.name} plan). Select fewer workflows or upgrade in Billing.`,
        });
      }
    }

    const createdIds: string[] = [];
    try {
      db.exec('BEGIN');
      if (action === 'pause') {
        db.prepare(
          `UPDATE workflows SET status = 'inactive', updated_at = ? WHERE workspace_id = ? AND id IN (${matchPlaceholders})`
        ).run(now, wsId, ...matchedIds);
        db.prepare(
          `UPDATE schedules SET enabled = 0 WHERE workspace_id = ? AND workflow_id IN (${matchPlaceholders})`
        ).run(wsId, ...matchedIds);
        db.prepare(
          `UPDATE webhook_endpoints SET enabled = 0 WHERE workspace_id = ? AND workflow_id IN (${matchPlaceholders})`
        ).run(wsId, ...matchedIds);
        writeAuditLog(db, wsId, req.auth!.userId, 'workflow.bulk_paused', 'workflow', matchedIds[0], {
          count: matchedIds.length,
        });
      } else if (action === 'duplicate') {
        for (const wf of matching) {
          const ver = db
            .prepare('SELECT * FROM workflow_versions WHERE id = ? AND workflow_id = ?')
            .get(String(wf.current_draft_version_id || ''), String(wf.id)) as
            | Record<string, unknown>
            | undefined;
          const graphStr = ver ? String(ver.graph_definition) : JSON.stringify({ nodes: [], edges: [] });
          const validationStr = ver
            ? String(ver.validation_result)
            : JSON.stringify({ valid: true, errors: [], warnings: [] });
          const newWfId = newId();
          const newVerId = newId();

          const copiedTags = normalizeWorkflowTags(wf.tags);
          db.prepare(
            `INSERT INTO workflows (id, workspace_id, folder_id, name, description, status, is_favorite, tags, current_draft_version_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'draft', 0, ?, ?, ?, ?)`
          ).run(
            newWfId,
            wsId,
            (wf.folder_id as string | null) || null,
            `${String(wf.name)} (Copy)`.slice(0, 120),
            String(wf.description || ''),
            JSON.stringify(copiedTags),
            newVerId,
            now,
            now
          );
          db.prepare(
            `INSERT INTO workflow_versions (id, workflow_id, workspace_id, version_number, graph_definition, validation_result, snapshot_label, created_at)
             VALUES (?, ?, ?, 1, ?, ?, '', ?)`
          ).run(newVerId, newWfId, wsId, graphStr, validationStr, now);

          try {
            const parsedGraph = JSON.parse(graphStr) as WorkflowGraph;
            syncWorkflowTriggers(db, wsId, newWfId, newVerId, parsedGraph, false);
          } catch {
            // Skip trigger sync if historical draft graph is malformed
          }
          createdIds.push(newWfId);
        }
        writeAuditLog(
          db,
          wsId,
          req.auth!.userId,
          'workflow.bulk_duplicated',
          'workflow',
          createdIds[0],
          { count: createdIds.length }
        );
      } else if (action === 'delete') {
        const permanent = parsed.data.permanent !== false;
        if (permanent) {
          db.prepare(
            `DELETE FROM workflows WHERE workspace_id = ? AND id IN (${matchPlaceholders})`
          ).run(wsId, ...matchedIds);
        } else {
          db.prepare(
            `UPDATE workflows SET status = 'archived', updated_at = ? WHERE workspace_id = ? AND id IN (${matchPlaceholders})`
          ).run(now, wsId, ...matchedIds);
          db.prepare(
            `UPDATE schedules SET enabled = 0 WHERE workspace_id = ? AND workflow_id IN (${matchPlaceholders})`
          ).run(wsId, ...matchedIds);
          db.prepare(
            `UPDATE webhook_endpoints SET enabled = 0 WHERE workspace_id = ? AND workflow_id IN (${matchPlaceholders})`
          ).run(wsId, ...matchedIds);
        }
        writeAuditLog(db, wsId, req.auth!.userId, 'workflow.bulk_deleted', 'workflow', matchedIds[0], {
          count: matchedIds.length,
          permanent,
        });
      }
      db.exec('COMMIT');
    } catch (err) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // Ignore rollback error
      }
      throw err;
    }

    res.json({
      ok: true,
      action,
      affectedCount: matchedIds.length,
      createdIds,
    });
  });

  app.get('/api/workflows/:id', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const wf = db
      .prepare('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as Record<string, unknown> | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    const versions = db
      .prepare(
        'SELECT * FROM workflow_versions WHERE workflow_id = ? AND workspace_id = ? ORDER BY version_number DESC'
      )
      .all(wf.id as string, wsId) as Array<Record<string, unknown>>;

    const draftVersion =
      versions.find((v) => v.id === wf.current_draft_version_id) || versions[0];
    const publishedVersion = versions.find((v) => v.id === wf.published_version_id) || null;
    const webhook = db
      .prepare('SELECT public_identifier, enabled FROM webhook_endpoints WHERE workflow_id = ? AND workspace_id = ?')
      .get(wf.id as string, wsId) as { public_identifier: string; enabled: number } | undefined;

    res.json({
      workflow: {
        ...wf,
        is_favorite: wf.is_favorite === 1,
        tags: normalizeWorkflowTags(wf.tags),
        draft_graph: draftVersion ? JSON.parse(String(draftVersion.graph_definition)) : { nodes: [], edges: [] },
        draft_version_number: draftVersion ? Number(draftVersion.version_number) : 1,
        published_version_number: publishedVersion ? Number(publishedVersion.version_number) : null,
      },
      versions: versions.map(serializeVersionRow),
      webhook: webhook
        ? {
            public_identifier: webhook.public_identifier,
            enabled: webhook.enabled === 1,
            path: `/api/webhooks/${webhook.public_identifier}`,
          }
        : null,
    });
  });

  app.patch('/api/workflows/:id', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const wf = db
      .prepare('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as Record<string, unknown> | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    const schema = z.object({
      name: z.string().min(1).max(120).optional(),
      description: z.string().max(500).optional(),
      folder_id: z.string().nullable().optional(),
      is_favorite: z.boolean().optional(),
      status: z.enum(['draft', 'active', 'inactive', 'archived']).optional(),
      tags: z.array(z.string().max(40)).max(20).optional(),
      graph: z.any().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid workflow update.' });
    }
    const body = parsed.data;

    const now = nowIso();
    const nextName = body.name !== undefined ? body.name.trim() : String(wf.name);
    const nextDesc = body.description !== undefined ? body.description : String(wf.description);
    const nextFolder = body.folder_id !== undefined ? body.folder_id : wf.folder_id;
    const nextFav = body.is_favorite !== undefined ? (body.is_favorite ? 1 : 0) : Number(wf.is_favorite);
    const nextStatus = body.status || String(wf.status);
    const nextTags =
      body.tags !== undefined ? normalizeWorkflowTags(body.tags) : normalizeWorkflowTags(wf.tags);

    db.prepare(
      'UPDATE workflows SET name = ?, description = ?, folder_id = ?, is_favorite = ?, status = ?, tags = ?, updated_at = ? WHERE id = ? AND workspace_id = ?'
    ).run(
      nextName,
      nextDesc,
      nextFolder as string | null,
      nextFav,
      nextStatus,
      JSON.stringify(nextTags),
      now,
      wf.id as string,
      wsId
    );

    let validation = null;
    let activeDraftVersionId = String(wf.current_draft_version_id || '');
    if (body.graph) {
      const graphPayload = body.graph as WorkflowGraph;
      const connRows = db
        .prepare('SELECT id FROM connections WHERE workspace_id = ?')
        .all(wsId) as Array<{ id: string }>;
      validation = validateWorkflowGraph(graphPayload, {
        availableConnectionIds: new Set(connRows.map((c) => c.id)),
      });

      const draftRow = db
        .prepare('SELECT id, published_at, snapshot_label FROM workflow_versions WHERE id = ? AND workflow_id = ?')
        .get(activeDraftVersionId, wf.id as string) as
        | { id: string; published_at: string | null; snapshot_label: string | null }
        | undefined;

      if (draftRow && !draftRow.published_at && !String(draftRow.snapshot_label || '').trim()) {
        db.prepare(
          'UPDATE workflow_versions SET graph_definition = ?, validation_result = ? WHERE id = ?'
        ).run(JSON.stringify(graphPayload), JSON.stringify(validation), draftRow.id);
        syncWorkflowTriggers(db, wsId, wf.id as string, draftRow.id, graphPayload, nextStatus === 'active');
      } else {
        // Current draft was published or frozen as a named snapshot; create a new unpublished draft version
        const maxRow = db
          .prepare('SELECT MAX(version_number) AS max_v FROM workflow_versions WHERE workflow_id = ?')
          .get(wf.id as string) as { max_v: number };
        const newVerId = newId();
        db.prepare(
          `INSERT INTO workflow_versions (id, workflow_id, workspace_id, version_number, graph_definition, validation_result, snapshot_label, created_at)
           VALUES (?, ?, ?, ?, ?, ?, '', ?)`
        ).run(
          newVerId,
          wf.id as string,
          wsId,
          Number(maxRow?.max_v || 0) + 1,
          JSON.stringify(graphPayload),
          JSON.stringify(validation),
          now
        );
        db.prepare('UPDATE workflows SET current_draft_version_id = ? WHERE id = ?').run(
          newVerId,
          wf.id as string
        );
        activeDraftVersionId = newVerId;
        syncWorkflowTriggers(db, wsId, wf.id as string, newVerId, graphPayload, nextStatus === 'active');
      }
    }

    const syncedHook = db
      .prepare('SELECT public_identifier, enabled FROM webhook_endpoints WHERE workflow_id = ? AND workspace_id = ?')
      .get(wf.id as string, wsId) as { public_identifier: string; enabled: number } | undefined;

    const updatedVersions = db
      .prepare('SELECT * FROM workflow_versions WHERE workflow_id = ? AND workspace_id = ? ORDER BY version_number DESC')
      .all(wf.id as string, wsId) as Array<Record<string, unknown>>;

    res.json({
      ok: true,
      tags: nextTags,
      current_draft_version_id: activeDraftVersionId,
      versions: updatedVersions.map(serializeVersionRow),
      validation,
      updated_at: now,
      webhook: syncedHook
        ? {
            public_identifier: syncedHook.public_identifier,
            enabled: syncedHook.enabled === 1,
            path: `/api/webhooks/${syncedHook.public_identifier}`,
          }
        : null,
    });
  });

  app.post('/api/workflows/:id/validate', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const wf = db
      .prepare('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as Record<string, unknown> | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    const graph = req.body?.graph as WorkflowGraph | undefined;
    let targetGraph = graph;
    if (!targetGraph) {
      const ver = db
        .prepare('SELECT graph_definition FROM workflow_versions WHERE id = ?')
        .get(wf.current_draft_version_id as string) as { graph_definition: string } | undefined;
      targetGraph = ver ? (JSON.parse(ver.graph_definition) as WorkflowGraph) : { nodes: [], edges: [] };
    }

    const connRows = db
      .prepare('SELECT id FROM connections WHERE workspace_id = ?')
      .all(wsId) as Array<{ id: string }>;
    const validation = validateWorkflowGraph(targetGraph, {
      availableConnectionIds: new Set(connRows.map((c) => c.id)),
    });
    res.json(validation);
  });

  app.post('/api/workflows/:id/publish', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const wf = db
      .prepare('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as Record<string, unknown> | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    const draftVer = db
      .prepare('SELECT * FROM workflow_versions WHERE id = ? AND workflow_id = ?')
      .get(wf.current_draft_version_id as string, wf.id as string) as Record<string, unknown> | undefined;
    if (!draftVer) return res.status(400).json({ error: 'No draft version found.' });

    const graph = JSON.parse(String(draftVer.graph_definition)) as WorkflowGraph;
    const connRows = db
      .prepare('SELECT id FROM connections WHERE workspace_id = ?')
      .all(wsId) as Array<{ id: string }>;
    const validation = validateWorkflowGraph(graph, {
      availableConnectionIds: new Set(connRows.map((c) => c.id)),
    });

    if (!validation.valid) {
      return res.status(422).json({ error: 'Workflow validation failed before publishing.', validation });
    }

    const now = nowIso();
    db.prepare('UPDATE workflow_versions SET published_at = ?, validation_result = ? WHERE id = ?').run(
      now,
      JSON.stringify(validation),
      draftVer.id as string
    );
    db.prepare(
      'UPDATE workflows SET published_version_id = ?, updated_at = ? WHERE id = ?'
    ).run(draftVer.id as string, now, wf.id as string);

    writeAuditLog(db, wsId, req.auth!.userId, 'workflow.published', 'workflow', wf.id as string, {
      version_number: draftVer.version_number,
    });
    res.json({ ok: true, published_version_id: draftVer.id, validation });
  });

  app.post('/api/workflows/:id/activate', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const wf = db
      .prepare('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as Record<string, unknown> | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    const targetVerId = String(wf.current_draft_version_id || wf.published_version_id || '');
    const ver = db
      .prepare('SELECT * FROM workflow_versions WHERE id = ? AND workflow_id = ?')
      .get(targetVerId, wf.id as string) as Record<string, unknown> | undefined;
    if (!ver) return res.status(400).json({ error: 'Workflow version missing.' });

    const graph = JSON.parse(String(ver.graph_definition)) as WorkflowGraph;
    const connRows = db
      .prepare('SELECT id FROM connections WHERE workspace_id = ?')
      .all(wsId) as Array<{ id: string }>;
    const validation = validateWorkflowGraph(graph, {
      availableConnectionIds: new Set(connRows.map((c) => c.id)),
    });
    if (!validation.valid) {
      return res.status(422).json({ error: 'Fix validation errors before activating.', validation });
    }

    const now = nowIso();
    db.prepare('UPDATE workflow_versions SET published_at = COALESCE(published_at, ?), validation_result = ? WHERE id = ?').run(
      now,
      JSON.stringify(validation),
      ver.id as string
    );
    db.prepare(
      "UPDATE workflows SET status = 'active', published_version_id = ?, updated_at = ? WHERE id = ?"
    ).run(ver.id as string, now, wf.id as string);
    syncWorkflowTriggers(db, wsId, wf.id as string, ver.id as string, graph, true);
    const syncedHook = db
      .prepare('SELECT public_identifier, enabled FROM webhook_endpoints WHERE workflow_id = ? AND workspace_id = ?')
      .get(wf.id as string, wsId) as { public_identifier: string; enabled: number } | undefined;

    res.json({
      ok: true,
      status: 'active',
      published_version_id: ver.id,
      webhook: syncedHook
        ? {
            public_identifier: syncedHook.public_identifier,
            enabled: syncedHook.enabled === 1,
            path: `/api/webhooks/${syncedHook.public_identifier}`,
          }
        : null,
    });
  });

  app.post('/api/workflows/:id/deactivate', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    db.prepare(
      "UPDATE workflows SET status = 'inactive', updated_at = ? WHERE id = ? AND workspace_id = ?"
    ).run(nowIso(), req.params.id, wsId);
    db.prepare('UPDATE schedules SET enabled = 0 WHERE workflow_id = ? AND workspace_id = ?').run(
      req.params.id,
      wsId
    );
    db.prepare('UPDATE webhook_endpoints SET enabled = 0 WHERE workflow_id = ? AND workspace_id = ?').run(
      req.params.id,
      wsId
    );
    res.json({ ok: true, status: 'inactive' });
  });

  app.post('/api/workflows/:id/duplicate', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const wf = db
      .prepare('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as Record<string, unknown> | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    const ver = db
      .prepare('SELECT * FROM workflow_versions WHERE id = ?')
      .get(wf.current_draft_version_id as string) as Record<string, unknown> | undefined;

    const newWfId = newId();
    const newVerId = newId();
    const now = nowIso();
    const copiedTags = normalizeWorkflowTags(wf.tags);
    db.prepare(
      `INSERT INTO workflows (id, workspace_id, folder_id, name, description, status, is_favorite, tags, current_draft_version_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'draft', 0, ?, ?, ?, ?)`
    ).run(
      newWfId,
      wsId,
      wf.folder_id as string | null,
      `${wf.name} (Copy)`,
      String(wf.description || ''),
      JSON.stringify(copiedTags),
      newVerId,
      now,
      now
    );
    db.prepare(
      `INSERT INTO workflow_versions (id, workflow_id, workspace_id, version_number, graph_definition, validation_result, snapshot_label, created_at)
       VALUES (?, ?, ?, 1, ?, ?, '', ?)`
    ).run(
      newVerId,
      newWfId,
      wsId,
      ver ? String(ver.graph_definition) : JSON.stringify({ nodes: [], edges: [] }),
      ver ? String(ver.validation_result) : JSON.stringify({ valid: true, errors: [], warnings: [] }),
      now
    );
    res.status(201).json({ id: newWfId });
  });

  app.get('/api/workflows/:id/export', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const wf = db
      .prepare('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as Record<string, unknown> | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    const ver = db
      .prepare('SELECT * FROM workflow_versions WHERE id = ?')
      .get(wf.current_draft_version_id as string) as Record<string, unknown> | undefined;
    const graph = ver ? (JSON.parse(String(ver.graph_definition)) as WorkflowGraph) : { nodes: [], edges: [] };

    const portable = buildPortableWorkflowConfig({
      name: String(wf.name || 'Untitled Workflow'),
      description: String(wf.description || ''),
      tags: wf.tags,
      versionNumber: Number(ver?.version_number || 1),
      graph,
      exportedAt: nowIso(),
    });

    res.json(portable);
  });

  app.post('/api/workflows/:id/versions', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const wf = db
      .prepare('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as Record<string, unknown> | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    const schema = z.object({
      label: z.string().max(100).optional(),
      graph: z.any().optional(),
    });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid snapshot request.' });
    }

    const draftRow = db
      .prepare('SELECT * FROM workflow_versions WHERE id = ? AND workflow_id = ? AND workspace_id = ?')
      .get(String(wf.current_draft_version_id || ''), wf.id as string, wsId) as
      | Record<string, unknown>
      | undefined;

    let targetGraph: WorkflowGraph;
    if (parsed.data.graph && Array.isArray(parsed.data.graph.nodes) && Array.isArray(parsed.data.graph.edges)) {
      targetGraph = parsed.data.graph as WorkflowGraph;
    } else if (draftRow) {
      targetGraph = JSON.parse(String(draftRow.graph_definition)) as WorkflowGraph;
    } else {
      targetGraph = { nodes: [], edges: [] };
    }

    const connRows = db
      .prepare('SELECT id FROM connections WHERE workspace_id = ?')
      .all(wsId) as Array<{ id: string }>;
    const validation = validateWorkflowGraph(targetGraph, {
      availableConnectionIds: new Set(connRows.map((c) => c.id)),
    });

    const now = nowIso();
    const rawLabel = (parsed.data.label || '').trim();
    let savedVersionId = '';

    if (
      draftRow &&
      !draftRow.published_at &&
      !String(draftRow.snapshot_label || '').trim()
    ) {
      const verNum = Number(draftRow.version_number || 1);
      const snapshotLabel = rawLabel || `Snapshot v${verNum}`;
      savedVersionId = String(draftRow.id);
      db.prepare(
        'UPDATE workflow_versions SET graph_definition = ?, validation_result = ?, snapshot_label = ?, created_at = ? WHERE id = ? AND workspace_id = ?'
      ).run(
        JSON.stringify(targetGraph),
        JSON.stringify(validation),
        snapshotLabel,
        now,
        savedVersionId,
        wsId
      );
      db.prepare('UPDATE workflows SET updated_at = ? WHERE id = ? AND workspace_id = ?').run(
        now,
        wf.id as string,
        wsId
      );
    } else {
      const maxRow = db
        .prepare('SELECT MAX(version_number) AS max_v FROM workflow_versions WHERE workflow_id = ?')
        .get(wf.id as string) as { max_v: number };
      const nextVerNum = Number(maxRow?.max_v || 0) + 1;
      const snapshotLabel = rawLabel || `Snapshot v${nextVerNum}`;
      savedVersionId = newId();
      db.prepare(
        `INSERT INTO workflow_versions (id, workflow_id, workspace_id, version_number, graph_definition, validation_result, snapshot_label, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        savedVersionId,
        wf.id as string,
        wsId,
        nextVerNum,
        JSON.stringify(targetGraph),
        JSON.stringify(validation),
        snapshotLabel,
        now
      );
      db.prepare(
        'UPDATE workflows SET current_draft_version_id = ?, updated_at = ? WHERE id = ? AND workspace_id = ?'
      ).run(savedVersionId, now, wf.id as string, wsId);
    }

    syncWorkflowTriggers(
      db,
      wsId,
      wf.id as string,
      savedVersionId,
      targetGraph,
      String(wf.status) === 'active'
    );
    writeAuditLog(db, wsId, req.auth!.userId, 'workflow.snapshot_created', 'workflow', wf.id as string, {
      version_id: savedVersionId,
      label: rawLabel || undefined,
    });

    const versions = db
      .prepare('SELECT * FROM workflow_versions WHERE workflow_id = ? AND workspace_id = ? ORDER BY version_number DESC')
      .all(wf.id as string, wsId) as Array<Record<string, unknown>>;
    const serialized = versions.map(serializeVersionRow);
    const createdVersion = serialized.find((v) => v.id === savedVersionId) || serialized[0];

    res.status(201).json({
      version: createdVersion,
      current_draft_version_id: savedVersionId,
      versions: serialized,
    });
  });

  app.post('/api/workflows/:id/restore-version', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const wf = db
      .prepare('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as Record<string, unknown> | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    const schema = z.object({ versionId: z.string().min(1).max(120) });
    const parsed = schema.safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'Valid versionId is required.' });

    const ver = db
      .prepare('SELECT * FROM workflow_versions WHERE id = ? AND workflow_id = ? AND workspace_id = ?')
      .get(parsed.data.versionId, req.params.id, wsId) as Record<string, unknown> | undefined;
    if (!ver) return res.status(404).json({ error: 'Version not found.' });

    const maxRow = db
      .prepare('SELECT MAX(version_number) AS max_v FROM workflow_versions WHERE workflow_id = ?')
      .get(req.params.id) as { max_v: number };
    const nextVerNum = Number(maxRow?.max_v || 0) + 1;
    const newVerId = newId();
    const now = nowIso();
    const restoredGraph = JSON.parse(String(ver.graph_definition)) as WorkflowGraph;
    const validationResult = JSON.parse(String(ver.validation_result));

    db.prepare(
      `INSERT INTO workflow_versions (id, workflow_id, workspace_id, version_number, graph_definition, validation_result, snapshot_label, created_at)
       VALUES (?, ?, ?, ?, ?, ?, '', ?)`
    ).run(
      newVerId,
      req.params.id,
      wsId,
      nextVerNum,
      String(ver.graph_definition),
      String(ver.validation_result),
      now
    );
    db.prepare('UPDATE workflows SET current_draft_version_id = ?, updated_at = ? WHERE id = ? AND workspace_id = ?').run(
      newVerId,
      now,
      req.params.id,
      wsId
    );

    syncWorkflowTriggers(
      db,
      wsId,
      req.params.id,
      newVerId,
      restoredGraph,
      String(wf.status) === 'active'
    );
    writeAuditLog(db, wsId, req.auth!.userId, 'workflow.version_restored', 'workflow', req.params.id, {
      from_version_id: ver.id,
      from_version_number: ver.version_number,
      new_version_id: newVerId,
      new_version_number: nextVerNum,
    });

    const versions = db
      .prepare('SELECT * FROM workflow_versions WHERE workflow_id = ? AND workspace_id = ? ORDER BY version_number DESC')
      .all(req.params.id, wsId) as Array<Record<string, unknown>>;
    const syncedHook = db
      .prepare('SELECT public_identifier, enabled FROM webhook_endpoints WHERE workflow_id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as { public_identifier: string; enabled: number } | undefined;

    res.json({
      ok: true,
      restoredVersionId: newVerId,
      restoredVersionNumber: nextVerNum,
      restoredGraph,
      validation: validationResult,
      versions: versions.map(serializeVersionRow),
      webhook: syncedHook
        ? {
            public_identifier: syncedHook.public_identifier,
            enabled: syncedHook.enabled === 1,
            path: `/api/webhooks/${syncedHook.public_identifier}`,
          }
        : null,
    });
  });

  app.delete('/api/workflows/:id', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const permanent = req.query.permanent === 'true';
    if (permanent) {
      db.prepare('DELETE FROM workflows WHERE id = ? AND workspace_id = ?').run(req.params.id, wsId);
    } else {
      db.prepare("UPDATE workflows SET status = 'archived', updated_at = ? WHERE id = ? AND workspace_id = ?").run(
        nowIso(),
        req.params.id,
        wsId
      );
      db.prepare('UPDATE schedules SET enabled = 0 WHERE workflow_id = ? AND workspace_id = ?').run(
        req.params.id,
        wsId
      );
    }
    res.json({ ok: true });
  });

  // ==================== WORKFLOW LOGS STREAM & 30-DAY ANALYTICS ====================
  function queryWorkflowLogs(
    workspaceId: string,
    workflowId: string,
    limit = 150,
    level?: string
  ): WorkflowLogEntry[] {
    const safeLimit = Math.max(1, Math.min(500, limit));
    const hasLevel = level === 'info' || level === 'warn' || level === 'error';
    const sql = hasLevel
      ? `SELECT ev.id, ev.execution_id, ev.node_id, ev.severity, ev.event_type, ev.message, ev.metadata, ev.created_at,
                e.workflow_id, e.status AS execution_status, e.trigger_type
         FROM execution_events ev
         JOIN executions e ON e.id = ev.execution_id
         WHERE e.workflow_id = ? AND e.workspace_id = ? AND ev.severity = ?
         ORDER BY ev.created_at DESC, ev.rowid DESC
         LIMIT ?`
      : `SELECT ev.id, ev.execution_id, ev.node_id, ev.severity, ev.event_type, ev.message, ev.metadata, ev.created_at,
                e.workflow_id, e.status AS execution_status, e.trigger_type
         FROM execution_events ev
         JOIN executions e ON e.id = ev.execution_id
         WHERE e.workflow_id = ? AND e.workspace_id = ?
         ORDER BY ev.created_at DESC, ev.rowid DESC
         LIMIT ?`;

    const rows = (
      hasLevel
        ? db.prepare(sql).all(workflowId, workspaceId, level, safeLimit)
        : db.prepare(sql).all(workflowId, workspaceId, safeLimit)
    ) as Array<Record<string, unknown>>;

    return rows.reverse().map((r) => {
      let metadata: Record<string, unknown> = {};
      if (typeof r.metadata === 'string' && r.metadata) {
        try {
          metadata = JSON.parse(r.metadata) as Record<string, unknown>;
        } catch {
          metadata = {};
        }
      }
      return {
        id: String(r.id),
        execution_id: String(r.execution_id),
        workflow_id: String(r.workflow_id),
        node_id: r.node_id ? String(r.node_id) : null,
        severity: (r.severity as 'info' | 'warn' | 'error') || 'info',
        event_type: String(r.event_type),
        message: String(r.message),
        metadata,
        created_at: String(r.created_at),
        execution_status: (r.execution_status as ExecutionStatus) || 'running',
        trigger_type: r.trigger_type ? String(r.trigger_type) : undefined,
      };
    });
  }

  function queryLatestWorkflowExecution(workspaceId: string, workflowId: string) {
    const row = db
      .prepare(
        `SELECT id, status, trigger_type, duration_ms, started_at, finished_at
         FROM executions
         WHERE workflow_id = ? AND workspace_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`
      )
      .get(workflowId, workspaceId) as
      | {
          id: string;
          status: ExecutionStatus;
          trigger_type: string;
          duration_ms: number | null;
          started_at: string | null;
          finished_at: string | null;
        }
      | undefined;
    return row || null;
  }

  app.get('/api/workflows/:id/logs', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const wfId = req.params.id as string;
    const wf = db
      .prepare('SELECT id FROM workflows WHERE id = ? AND workspace_id = ?')
      .get(wfId, wsId) as { id: string } | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    const querySchema = z.object({
      limit: z.coerce.number().int().min(1).max(500).optional(),
      level: z.enum(['all', 'info', 'warn', 'error']).optional(),
    });
    const parsed = querySchema.safeParse(req.query || {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid log query parameters.' });
    }

    const logs = queryWorkflowLogs(
      wsId,
      wfId,
      parsed.data.limit ?? 150,
      parsed.data.level === 'all' ? undefined : parsed.data.level
    );
    const latestExecution = queryLatestWorkflowExecution(wsId, wfId);
    res.json({ workflowId: wfId, logs, latestExecution });
  });

  app.get('/api/workflows/:id/logs/stream', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const wfId = req.params.id as string;
    const wf = db
      .prepare('SELECT id FROM workflows WHERE id = ? AND workspace_id = ?')
      .get(wfId, wsId) as { id: string } | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeEvent = (eventName: string, payload: unknown) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    const initialLogs = queryWorkflowLogs(wsId, wfId, 150);
    const latestExecution = queryLatestWorkflowExecution(wsId, wfId);
    writeEvent('snapshot', {
      workflowId: wfId,
      logs: initialLogs,
      latestExecution,
    });

    const unsubscribe = executionEventBus.subscribe(wsId, wfId, {
      onLog: (entry) => {
        writeEvent('log', entry);
      },
      onStatus: (statusPayload) => {
        writeEvent('status', statusPayload);
      },
    });

    const keepaliveTimer = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(': ping\n\n');
      }
    }, 20_000);

    const cleanup = () => {
      clearInterval(keepaliveTimer);
      unsubscribe();
    };

    req.on('close', cleanup);
    res.on('close', cleanup);
  });

  app.get('/api/workflows/:id/analytics', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const wfId = req.params.id as string;
    const wf = db
      .prepare('SELECT id FROM workflows WHERE id = ? AND workspace_id = ?')
      .get(wfId, wsId) as { id: string } | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    const querySchema = z.object({
      days: z.coerce.number().int().min(7).max(90).optional(),
    });
    const parsed = querySchema.safeParse(req.query || {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid analytics query parameters.' });
    }

    const days = parsed.data.days ?? 30;
    const sinceIso = getWindowStartUtcIso(days);

    const dailyRows = db
      .prepare(
        `SELECT substr(created_at, 1, 10) AS day,
                COUNT(*) AS total,
                SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
                SUM(CASE WHEN status IN ('failed', 'timed_out') THEN 1 ELSE 0 END) AS failed,
                SUM(CASE WHEN status NOT IN ('succeeded', 'failed', 'timed_out') THEN 1 ELSE 0 END) AS other
         FROM executions
         WHERE workflow_id = ? AND workspace_id = ? AND created_at >= ?
         GROUP BY substr(created_at, 1, 10)
         ORDER BY day ASC`
      )
      .all(wfId, wsId, sinceIso) as Array<{
      day: string;
      total: number;
      succeeded: number;
      failed: number;
      other: number;
    }>;

    const avgRow = db
      .prepare(
        `SELECT AVG(duration_ms) AS avg_duration_ms
         FROM executions
         WHERE workflow_id = ? AND workspace_id = ? AND created_at >= ? AND duration_ms IS NOT NULL`
      )
      .get(wfId, wsId, sinceIso) as { avg_duration_ms: number | null } | undefined;

    const summary = buildLast30DaysWorkflowStats(
      dailyRows,
      Number(avgRow?.avg_duration_ms || 0),
      new Date(),
      days
    );

    res.json({
      workflowId: wfId,
      ...summary,
    });
  });

  // ==================== WORKFLOW EXECUTION & NODE TESTING ====================
  app.post('/api/workflows/:id/run', authGuard, async (req, res) => {
    const wsId = req.auth!.workspaceId;
    const { plan } = getWorkspacePlan(db, wsId);
    const usage = getWorkspaceUsage(db, wsId);

    if (usage.execution_count >= plan.limits.maxMonthlyExecutions) {
      return res.status(403).json({
        error: `Monthly execution quota (${plan.limits.maxMonthlyExecutions}) reached on ${plan.name} plan.`,
      });
    }

    const runningRow = db
      .prepare("SELECT COUNT(*) AS cnt FROM executions WHERE workspace_id = ? AND status IN ('running', 'queued')")
      .get(wsId) as { cnt: number };
    if (runningRow.cnt >= plan.limits.maxConcurrentRuns) {
      return res.status(429).json({
        error: `Concurrent execution limit (${plan.limits.maxConcurrentRuns}) reached.`,
      });
    }

    const wf = db
      .prepare('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as Record<string, unknown> | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    const usePublished = req.body?.mode === 'published' && wf.published_version_id;
    const verId = String(usePublished ? wf.published_version_id : wf.current_draft_version_id);
    const ver = db
      .prepare('SELECT * FROM workflow_versions WHERE id = ? AND workspace_id = ?')
      .get(verId, wsId) as Record<string, unknown> | undefined;
    if (!ver) return res.status(400).json({ error: 'Workflow version missing.' });

    const graph = JSON.parse(String(ver.graph_definition)) as WorkflowGraph;
    const triggerNode = graph.nodes.find(
      (n) => n.type === 'trigger' || (n.data?.nodeType || '').endsWith('_trigger')
    );
    let triggerPayload = req.body?.triggerData;
    if (triggerPayload === undefined) {
      const rawTest = triggerNode?.data?.config?.testPayload;
      if (typeof rawTest === 'string') {
        try {
          triggerPayload = JSON.parse(rawTest);
        } catch {
          triggerPayload = { raw: rawTest };
        }
      } else {
        triggerPayload = rawTest ?? {};
      }
    }

    const exec = await runWorkflowExecution(db, {
      workspaceId: wsId,
      workflowId: wf.id as string,
      workflowVersionId: verId,
      graph,
      triggerType: 'manual',
      triggerData: triggerPayload,
      timezone: req.auth!.workspaceTimezone,
    });

    res.json({ execution: exec });
  });

  app.get('/api/workflows/:id/webhook', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const wf = db
      .prepare('SELECT id FROM workflows WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as { id: string } | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    const hook = db
      .prepare('SELECT id, public_identifier, enabled, created_at FROM webhook_endpoints WHERE workflow_id = ? AND workspace_id = ?')
      .get(wf.id, wsId) as { id: string; public_identifier: string; enabled: number; created_at: string } | undefined;

    const recentDeliveries = hook
      ? (db
          .prepare(
            `SELECT id, execution_id, method, status_code, received_at
             FROM webhook_deliveries
             WHERE webhook_endpoint_id = ? AND workspace_id = ?
             ORDER BY received_at DESC
             LIMIT 10`
          )
          .all(hook.id, wsId) as Array<Record<string, unknown>>)
      : [];

    res.json({
      webhook: hook
        ? {
            public_identifier: hook.public_identifier,
            enabled: hook.enabled === 1,
            path: `/api/webhooks/${hook.public_identifier}`,
          }
        : null,
      recentDeliveries,
    });
  });

  app.post('/api/workflows/:id/webhook/test-post', authGuard, async (req, res) => {
    const wsId = req.auth!.workspaceId;
    const wf = db
      .prepare('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as Record<string, unknown> | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    const verId = String(wf.current_draft_version_id || wf.published_version_id || '');
    const ver = db
      .prepare('SELECT * FROM workflow_versions WHERE id = ? AND workspace_id = ?')
      .get(verId, wsId) as Record<string, unknown> | undefined;
    if (!ver) return res.status(400).json({ error: 'Workflow version missing.' });

    const graph = JSON.parse(String(ver.graph_definition)) as WorkflowGraph;
    const rawBody = req.body?.body !== undefined ? req.body.body : req.body;
    const triggerData =
      rawBody && typeof rawBody === 'object' && 'method' in rawBody && 'body' in rawBody
        ? rawBody
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-flow-test': 'true' },
            query: {},
            body: rawBody ?? { event: 'test.webhook', sentAt: nowIso() },
          };

    const exec = await runWorkflowExecution(db, {
      workspaceId: wsId,
      workflowId: wf.id as string,
      workflowVersionId: verId,
      graph,
      triggerType: 'webhook',
      triggerData,
      timezone: req.auth!.workspaceTimezone,
    });

    const hook = db
      .prepare('SELECT id, public_identifier, enabled FROM webhook_endpoints WHERE workflow_id = ? AND workspace_id = ?')
      .get(wf.id as string, wsId) as { id: string; public_identifier: string; enabled: number } | undefined;

    if (hook) {
      db.prepare(
        `INSERT INTO webhook_deliveries (id, webhook_endpoint_id, workspace_id, execution_id, method, status_code, request_headers, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        newId(),
        hook.id,
        wsId,
        exec.id,
        'POST',
        202,
        JSON.stringify({ 'content-type': 'application/json', 'x-flow-test': 'true' }),
        nowIso()
      );
    }

    res.json({
      execution: exec,
      webhook: hook
        ? {
            public_identifier: hook.public_identifier,
            enabled: hook.enabled === 1,
            path: `/api/webhooks/${hook.public_identifier}`,
          }
        : null,
    });
  });

  app.post('/api/workflows/:id/test-node', authGuard, async (req, res) => {
    const wsId = req.auth!.workspaceId;
    const schema = z.object({
      node: z.any(),
      input: z.any().optional(),
      trigger: z.any().optional(),
      nodeOutputs: z.record(z.string(), z.any()).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid test node payload.' });

    try {
      const node = parsed.data.node as WorkflowNode;
      const scope = {
        trigger: parsed.data.trigger ?? {},
        input: parsed.data.input ?? parsed.data.trigger ?? {},
        prev: parsed.data.input ?? parsed.data.trigger ?? {},
        nodes: parsed.data.nodeOutputs ?? {},
        vars: {},
      };
      const result = await executeSingleNode(
        db,
        node,
        parsed.data.input ?? parsed.data.trigger ?? {},
        { primary: parsed.data.input ?? {} },
        scope,
        wsId,
        { inlineShortWait: true }
      );
      res.json({ ok: true, result });
    } catch (err) {
      res.status(400).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Node test failed.',
      });
    }
  });

  // ==================== TEMPLATES & DRY-RUN SIMULATION ====================
  app.get('/api/templates', authGuard, (req, res) => {
    const tag = req.query.tag ? String(req.query.tag) : 'All';
    const q = req.query.q ? String(req.query.q) : '';
    const templates = filterTemplatesByTagAndQuery(WORKFLOW_TEMPLATES, tag, q);
    const tags = getAllTemplateTags(WORKFLOW_TEMPLATES);
    res.json({ templates, tags });
  });

  app.post('/api/templates/:id/test-run', authGuard, async (req, res) => {
    const template = WORKFLOW_TEMPLATES.find((t) => t.id === req.params.id);
    if (!template) {
      return res.status(404).json({ error: 'Template not found.' });
    }

    const bodySchema = z.object({
      triggerData: z.unknown().optional(),
    });
    const parsed = bodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid triggerData payload.' });
    }

    try {
      const result = await simulateTemplateDryRun(template, parsed.data.triggerData);
      res.json({ dryRun: result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Template dry-run failed.',
      });
    }
  });

  // ==================== EXECUTIONS ====================
  app.get('/api/executions', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const status = req.query.status ? String(req.query.status) : '';
    const workflowId = req.query.workflowId ? String(req.query.workflowId) : '';
    const search = req.query.search ? String(req.query.search).toLowerCase() : '';

    let rows = db
      .prepare(
        `SELECT e.id, e.workflow_id, w.name AS workflow_name, e.workflow_version_id, e.trigger_type, e.status, e.started_at, e.finished_at, e.duration_ms, e.error, e.created_at,
                (SELECT COUNT(*) FROM execution_steps s WHERE s.execution_id = e.id) AS step_count,
                (SELECT s.node_label FROM execution_steps s WHERE s.execution_id = e.id AND s.status = 'failed' LIMIT 1) AS failed_node
         FROM executions e
         JOIN workflows w ON w.id = e.workflow_id
         WHERE e.workspace_id = ?
         ORDER BY e.created_at DESC
         LIMIT 200`
      )
      .all(wsId) as Array<Record<string, unknown>>;

    if (status && status !== 'all') {
      rows = rows.filter((r) => r.status === status);
    }
    if (workflowId) {
      rows = rows.filter((r) => r.workflow_id === workflowId);
    }
    if (search) {
      rows = rows.filter(
        (r) =>
          String(r.workflow_name).toLowerCase().includes(search) ||
          String(r.id).toLowerCase().includes(search)
      );
    }

    res.json({
      executions: rows.map((r) => ({
        ...r,
        error: r.error ? JSON.parse(String(r.error)) : null,
      })),
    });
  });

  app.get('/api/executions/:id', authGuard, (req, res) => {
    const detail = getExecutionDetail(db, req.auth!.workspaceId, req.params.id as string);
    if (!detail) return res.status(404).json({ error: 'Execution not found.' });
    res.json({ execution: detail });
  });

  app.post('/api/executions/:id/cancel', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const row = db
      .prepare('SELECT id, workflow_id, status, trigger_type FROM executions WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as
      | { id: string; workflow_id: string; status: string; trigger_type: string }
      | undefined;
    if (!row) return res.status(404).json({ error: 'Execution not found.' });
    if (!['queued', 'running', 'waiting'].includes(row.status)) {
      return res.status(400).json({ error: 'Only active or waiting executions can be cancelled.' });
    }
    const finishedAt = nowIso();
    db.prepare("UPDATE executions SET status = 'cancelled', finished_at = ? WHERE id = ?").run(
      finishedAt,
      row.id
    );
    executionEventBus.emitStatus({
      workspaceId: wsId,
      workflowId: row.workflow_id,
      executionId: row.id,
      status: 'cancelled',
      triggerType: row.trigger_type,
      finishedAt,
    });
    res.json({ ok: true });
  });

  app.post('/api/executions/:id/retry', authGuard, async (req, res) => {
    try {
      const exec = await resumeOrRetryExecution(db, req.auth!.workspaceId, req.params.id as string);
      res.json({ execution: exec });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Retry failed.' });
    }
  });

  app.post('/api/executions/:id/replay', authGuard, async (req, res) => {
    const wsId = req.auth!.workspaceId;
    const row = db
      .prepare(
        `SELECT e.*, v.graph_definition
         FROM executions e
         JOIN workflow_versions v ON v.id = e.workflow_version_id
         WHERE e.id = ? AND e.workspace_id = ?`
      )
      .get(req.params.id, wsId) as Record<string, unknown> | undefined;
    if (!row) return res.status(404).json({ error: 'Execution not found.' });

    const exec = await runWorkflowExecution(db, {
      workspaceId: wsId,
      workflowId: String(row.workflow_id),
      workflowVersionId: String(row.workflow_version_id),
      graph: JSON.parse(String(row.graph_definition)) as WorkflowGraph,
      triggerType: 'replay',
      triggerData: JSON.parse(String(row.trigger_data || '{}')),
      timezone: req.auth!.workspaceTimezone,
    });
    res.json({ execution: exec });
  });

  // ==================== CONNECTIONS VAULT & OAUTH2 ====================
  app.get('/api/connections', authGuard, (req, res) => {
    const rows = db
      .prepare(
        'SELECT id, workspace_id, provider, connection_name, encryption_version, connection_status, masked_hint, last_tested_at, last_error, created_at, updated_at FROM connections WHERE workspace_id = ? ORDER BY updated_at DESC'
      )
      .all(req.auth!.workspaceId);
    res.json({ connections: rows, providers: getProviderConfigurationStatus() });
  });

  app.post('/api/connections', authGuard, async (req, res) => {
    const schema = z.object({
      provider: z.string().min(1),
      connection_name: z.string().min(1).max(100),
      credentials: z.record(z.string(), z.unknown()),
      testOnSave: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid connection payload.' });

    const creds = parsed.data.credentials;
    const secretSample =
      String(
        creds.apiKey ||
          creds.token ||
          creds.botToken ||
          creds.webhookUrl ||
          creds.accessToken ||
          creds.password ||
          ''
      );
    const maskedHint = secretSample ? maskSecret(secretSample) : String(creds.url || creds.username || 'Configured');
    const encrypted = encryptCredentialPayload(creds);

    let status: 'connected' | 'configuration_required' | 'error' = 'configuration_required';
    let lastError: string | null = null;
    let testedAt: string | null = null;

    if (parsed.data.testOnSave !== false) {
      const testRes = await testConnectionCredentials(parsed.data.provider, creds);
      status = testRes.status;
      lastError = testRes.ok ? null : testRes.message;
      testedAt = nowIso();
    }

    const id = newId();
    const now = nowIso();
    db.prepare(
      `INSERT INTO connections (id, workspace_id, provider, connection_name, encrypted_credentials, encryption_version, connection_status, masked_hint, last_tested_at, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      req.auth!.workspaceId,
      parsed.data.provider,
      parsed.data.connection_name.trim(),
      encrypted,
      status,
      maskedHint,
      testedAt,
      lastError,
      now,
      now
    );

    writeAuditLog(db, req.auth!.workspaceId, req.auth!.userId, 'connection.created', 'connection', id, {
      provider: parsed.data.provider,
    });

    res.status(201).json({
      connection: {
        id,
        provider: parsed.data.provider,
        connection_name: parsed.data.connection_name.trim(),
        connection_status: status,
        masked_hint: maskedHint,
        last_tested_at: testedAt,
        last_error: lastError,
      },
    });
  });

  app.post('/api/connections/:id/test', authGuard, async (req, res) => {
    const wsId = req.auth!.workspaceId;
    const row = db
      .prepare('SELECT * FROM connections WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as Record<string, unknown> | undefined;
    if (!row) return res.status(404).json({ error: 'Connection not found.' });

    const creds = decryptCredentialPayload(String(row.encrypted_credentials));
    const testRes = await testConnectionCredentials(String(row.provider), creds);
    const now = nowIso();

    db.prepare(
      'UPDATE connections SET connection_status = ?, last_tested_at = ?, last_error = ?, updated_at = ? WHERE id = ? AND workspace_id = ?'
    ).run(testRes.status, now, testRes.ok ? null : testRes.message, now, row.id as string, wsId);

    res.json(testRes);
  });

  app.patch('/api/connections/:id', authGuard, async (req, res) => {
    const wsId = req.auth!.workspaceId;
    const row = db
      .prepare('SELECT * FROM connections WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as Record<string, unknown> | undefined;
    if (!row) return res.status(404).json({ error: 'Connection not found.' });

    const body = req.body as { connection_name?: string; credentials?: Record<string, unknown> };
    const nextName = body.connection_name?.trim() || String(row.connection_name);
    let nextEncrypted = String(row.encrypted_credentials);
    let nextHint = String(row.masked_hint);
    let nextStatus = String(row.connection_status);

    if (body.credentials && Object.keys(body.credentials).length > 0) {
      nextEncrypted = encryptCredentialPayload(body.credentials);
      const sample = String(
        body.credentials.apiKey ||
          body.credentials.token ||
          body.credentials.botToken ||
          body.credentials.webhookUrl ||
          ''
      );
      nextHint = sample ? maskSecret(sample) : nextHint;
      const t = await testConnectionCredentials(String(row.provider), body.credentials);
      nextStatus = t.status;
    }

    db.prepare(
      'UPDATE connections SET connection_name = ?, encrypted_credentials = ?, masked_hint = ?, connection_status = ?, updated_at = ? WHERE id = ? AND workspace_id = ?'
    ).run(nextName, nextEncrypted, nextHint, nextStatus, nowIso(), row.id as string, wsId);

    res.json({ ok: true });
  });

  app.delete('/api/connections/:id', authGuard, (req, res) => {
    db.prepare('DELETE FROM connections WHERE id = ? AND workspace_id = ?').run(
      req.params.id,
      req.auth!.workspaceId
    );
    res.json({ ok: true });
  });

  // Popup OAuth2 Flow for Google, Microsoft, Slack (following oauth-integration skill)
  app.get('/api/oauth/:provider/url', authGuard, (req, res) => {
    const provider = req.params.provider;
    const appUrl = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
    const redirectUri = `${appUrl}/api/oauth/callback`;
    const stateToken = `${provider}:${generateRandomToken(20)}`;
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    db.prepare(
      'INSERT INTO oauth_states (id, workspace_id, provider, state_token, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(newId(), req.auth!.workspaceId, provider, stateToken, expiresAt, nowIso());

    if (provider === 'google') {
      const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
      if (!clientId) {
        return res.status(400).json({
          error: 'Google OAuth2 requires GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in environment secrets.',
          redirectUri,
        });
      }
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        access_type: 'offline',
        prompt: 'consent',
        scope: 'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly openid email',
        state: stateToken,
      });
      return res.json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${params}`, redirectUri });
    }

    if (provider === 'microsoft') {
      const clientId = process.env.MICROSOFT_CLIENT_ID?.trim();
      const tenant = process.env.MICROSOFT_TENANT_ID?.trim() || 'common';
      if (!clientId) {
        return res.status(400).json({
          error: 'Microsoft OAuth2 requires MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET in environment secrets.',
          redirectUri,
        });
      }
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'offline_access User.Read Mail.Send Mail.Read Files.ReadWrite Sites.ReadWrite.All',
        state: stateToken,
      });
      return res.json({
        url: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize?${params}`,
        redirectUri,
      });
    }

    if (provider === 'slack') {
      const clientId = process.env.SLACK_CLIENT_ID?.trim();
      if (!clientId) {
        return res.status(400).json({
          error: 'Slack OAuth2 requires SLACK_CLIENT_ID and SLACK_CLIENT_SECRET, or save a Bot Token / Webhook directly.',
          redirectUri,
        });
      }
      const params = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: 'chat:write channels:read',
        state: stateToken,
      });
      return res.json({ url: `https://slack.com/oauth/v2/authorize?${params}`, redirectUri });
    }

    res.status(400).json({ error: `Unsupported OAuth provider "${provider}".` });
  });

  app.get(['/api/oauth/callback', '/api/oauth/callback/'], async (req, res) => {
    const code = String(req.query.code || '');
    const state = String(req.query.state || '');
    const stateRow = db
      .prepare('SELECT * FROM oauth_states WHERE state_token = ?')
      .get(state) as { id: string; workspace_id: string; provider: string; expires_at: string } | undefined;

    if (!stateRow || Date.parse(stateRow.expires_at) < Date.now() || !code) {
      return res.status(400).send('<html><body><p>Invalid or expired OAuth state.</p></body></html>');
    }
    db.prepare('DELETE FROM oauth_states WHERE id = ?').run(stateRow.id);

    const appUrl = (process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
    const redirectUri = `${appUrl}/api/oauth/callback`;
    const provider = stateRow.provider;

    try {
      let tokenData: Record<string, unknown> = {};
      if (provider === 'google') {
        const resp = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: process.env.GOOGLE_CLIENT_ID || '',
            client_secret: process.env.GOOGLE_CLIENT_SECRET || '',
            redirect_uri: redirectUri,
            grant_type: 'authorization_code',
          }),
        });
        tokenData = (await resp.json()) as Record<string, unknown>;
      } else if (provider === 'microsoft') {
        const tenant = process.env.MICROSOFT_TENANT_ID || 'common';
        const resp = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: process.env.MICROSOFT_CLIENT_ID || '',
            client_secret: process.env.MICROSOFT_CLIENT_SECRET || '',
            redirect_uri: redirectUri,
            grant_type: 'authorization_code',
          }),
        });
        tokenData = (await resp.json()) as Record<string, unknown>;
      } else if (provider === 'slack') {
        const resp = await fetch('https://slack.com/api/oauth.v2.access', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            code,
            client_id: process.env.SLACK_CLIENT_ID || '',
            client_secret: process.env.SLACK_CLIENT_SECRET || '',
            redirect_uri: redirectUri,
          }),
        });
        tokenData = (await resp.json()) as Record<string, unknown>;
      }

      const accessToken = String(tokenData.access_token || '');
      if (!accessToken) {
        throw new Error('OAuth provider did not return an access token.');
      }

      const now = nowIso();
      db.prepare(
        `INSERT INTO connections (id, workspace_id, provider, connection_name, encrypted_credentials, encryption_version, connection_status, masked_hint, last_tested_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, 'connected', ?, ?, ?, ?)`
      ).run(
        newId(),
        stateRow.workspace_id,
        provider,
        `${provider.charAt(0).toUpperCase() + provider.slice(1)} OAuth`,
        encryptCredentialPayload({
          accessToken,
          refreshToken: tokenData.refresh_token || null,
          expiresAt: tokenData.expires_in
            ? new Date(Date.now() + Number(tokenData.expires_in) * 1000).toISOString()
            : null,
        }),
        maskSecret(accessToken),
        now,
        now,
        now
      );

      res.send(`
        <html>
          <body>
            <script>
              if (window.opener) {
                window.opener.postMessage({ type: 'OAUTH_AUTH_SUCCESS', provider: '${provider}' }, '*');
                window.close();
              } else {
                window.location.href = '/connections';
              }
            </script>
            <p>Connected successfully. You can close this window.</p>
          </body>
        </html>
      `);
    } catch (err) {
      res
        .status(500)
        .send(`<html><body><p>OAuth connection error: ${err instanceof Error ? err.message : 'failed'}</p></body></html>`);
    }
  });

  // ==================== SCHEDULES & CRONJOB.ORG DISPATCHER ====================
  app.get('/api/schedules', authGuard, (req, res) => {
    const schedules = db
      .prepare(
        `SELECT s.*, w.name AS workflow_name, w.status AS workflow_status
         FROM schedules s
         JOIN workflows w ON w.id = s.workflow_id
         WHERE s.workspace_id = ?
         ORDER BY s.created_at DESC`
      )
      .all(req.auth!.workspaceId);
    res.json({
      schedules: (schedules as Array<Record<string, unknown>>).map((s) => ({
        ...s,
        enabled: s.enabled === 1,
      })),
      cronEndpoint: '/api/internal/scheduler/dispatch',
      cronSecretConfigured: Boolean(process.env.CRON_SECRET?.trim()),
    });
  });

  app.post('/api/schedules', authGuard, (req, res) => {
    const schema = z.object({
      workflow_id: z.string().min(1),
      cron_expression: z.string().min(5),
      timezone: z.string().default('Asia/Kolkata'),
      enabled: z.boolean().default(true),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid schedule payload.' });

    const wsId = req.auth!.workspaceId;
    const wf = db
      .prepare('SELECT id, published_version_id, current_draft_version_id FROM workflows WHERE id = ? AND workspace_id = ?')
      .get(parsed.data.workflow_id, wsId) as Record<string, string> | undefined;
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });

    const cronCheck = validateCronAndComputeNext(parsed.data.cron_expression, parsed.data.timezone);
    if (!cronCheck.valid) return res.status(400).json({ error: cronCheck.error });

    const id = newId();
    db.prepare(
      `INSERT INTO schedules (id, workspace_id, workflow_id, workflow_version_id, cron_expression, timezone, next_run_at, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      wsId,
      wf.id,
      wf.published_version_id || wf.current_draft_version_id,
      parsed.data.cron_expression.trim(),
      parsed.data.timezone,
      cronCheck.nextRunAt,
      parsed.data.enabled ? 1 : 0,
      nowIso()
    );

    res.status(201).json({ id, next_run_at: cronCheck.nextRunAt });
  });

  app.patch('/api/schedules/:id', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const row = db
      .prepare('SELECT * FROM schedules WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as Record<string, unknown> | undefined;
    if (!row) return res.status(404).json({ error: 'Schedule not found.' });

    const cron = req.body.cron_expression ? String(req.body.cron_expression) : String(row.cron_expression);
    const tz = req.body.timezone ? String(req.body.timezone) : String(row.timezone);
    const enabled = req.body.enabled !== undefined ? (req.body.enabled ? 1 : 0) : Number(row.enabled);
    const calc = validateCronAndComputeNext(cron, tz);
    if (!calc.valid) return res.status(400).json({ error: calc.error });

    db.prepare(
      'UPDATE schedules SET cron_expression = ?, timezone = ?, next_run_at = ?, enabled = ? WHERE id = ? AND workspace_id = ?'
    ).run(cron, tz, calc.nextRunAt, enabled, row.id as string, wsId);

    res.json({ ok: true, next_run_at: calc.nextRunAt });
  });

  app.delete('/api/schedules/:id', authGuard, (req, res) => {
    db.prepare('DELETE FROM schedules WHERE id = ? AND workspace_id = ?').run(
      req.params.id,
      req.auth!.workspaceId
    );
    res.json({ ok: true });
  });

  async function executeDispatcherPass(filterWorkspaceId?: string) {
    const claimed = claimDueSchedules(db).filter(
      (c) => !filterWorkspaceId || c.workspaceId === filterWorkspaceId
    );
    const dispatchedIds: string[] = [];

    for (const item of claimed) {
      const ver = db
        .prepare('SELECT graph_definition FROM workflow_versions WHERE id = ?')
        .get(item.workflowVersionId) as { graph_definition: string } | undefined;
      if (!ver) continue;
      const exec = await runWorkflowExecution(db, {
        workspaceId: item.workspaceId,
        workflowId: item.workflowId,
        workflowVersionId: item.workflowVersionId,
        graph: JSON.parse(ver.graph_definition) as WorkflowGraph,
        triggerType: 'schedule',
        triggerData: {
          scheduledFor: item.scheduledSlotIso,
          cronExpression: item.cronExpression,
          timezone: item.timezone,
        },
        timezone: item.timezone,
      });
      dispatchedIds.push(exec.id);
    }

    // Also resume due waiting executions (wait_delay durable suspension)
    const waitingDue = db
      .prepare(
        "SELECT id, workspace_id FROM executions WHERE status = 'waiting' AND resume_at IS NOT NULL AND resume_at <= ?"
      )
      .all(nowIso()) as Array<{ id: string; workspace_id: string }>;

    const resumedIds: string[] = [];
    for (const w of waitingDue) {
      if (filterWorkspaceId && w.workspace_id !== filterWorkspaceId) continue;
      await resumeOrRetryExecution(db, w.workspace_id, w.id);
      resumedIds.push(w.id);
    }

    return { dispatchedCount: dispatchedIds.length, dispatchedIds, resumedIds };
  }

  app.post('/api/schedules/dispatch-now', authGuard, async (req, res) => {
    const result = await executeDispatcherPass(req.auth!.workspaceId);
    res.json(result);
  });

  // External cronjob.org Dispatcher Endpoint
  app.all('/api/internal/scheduler/dispatch', async (req, res) => {
    const expectedSecret = process.env.CRON_SECRET?.trim();
    if (!expectedSecret) {
      return res.status(503).json({
        error: 'CRON_SECRET is not configured. Set CRON_SECRET in server environment variables to authorize cronjob.org.',
      });
    }
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const querySecret = req.query.secret ? String(req.query.secret) : '';
    const provided = bearer || querySecret;

    const a = Buffer.from(expectedSecret, 'utf8');
    const b = Buffer.from(provided, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(401).json({ error: 'Unauthorized scheduler dispatch request.' });
    }

    const result = await executeDispatcherPass();
    res.json({ ok: true, ...result });
  });

  // ==================== PUBLIC WEBHOOK INGRESS ====================
  app.all('/api/webhooks/:publicIdentifier', rateLimit('webhook', 60, 60_000), async (req, res) => {
    const hook = db
      .prepare(
        `SELECT we.*, w.published_version_id, w.current_draft_version_id, w.status AS workflow_status
         FROM webhook_endpoints we
         JOIN workflows w ON w.id = we.workflow_id
         WHERE we.public_identifier = ?`
      )
      .get(req.params.publicIdentifier) as Record<string, unknown> | undefined;

    if (!hook || hook.enabled !== 1 || hook.workflow_status !== 'active') {
      return res.status(404).json({ error: 'Webhook endpoint not found or inactive.' });
    }

    const verId = String(hook.published_version_id || hook.current_draft_version_id);
    const ver = db
      .prepare('SELECT graph_definition FROM workflow_versions WHERE id = ?')
      .get(verId) as { graph_definition: string } | undefined;
    if (!ver) return res.status(404).json({ error: 'Workflow version missing.' });

    const graph = JSON.parse(ver.graph_definition) as WorkflowGraph;
    const triggerNode = graph.nodes.find((n) => (n.data?.nodeType || n.type) === 'webhook_trigger');
    const allowedMethod = String(triggerNode?.data?.config?.httpMethod || 'POST').toUpperCase();
    if (allowedMethod !== 'ANY' && req.method.toUpperCase() !== allowedMethod) {
      return res.status(405).json({ error: `Method ${req.method} not allowed; expected ${allowedMethod}.` });
    }

    if (triggerNode?.data?.config?.verifySignature) {
      const sig = String(req.headers['x-flow-signature'] || '');
      const secretObj = decryptCredentialPayload(String(hook.encrypted_signing_secret));
      const rawBody = JSON.stringify(req.body || {});
      if (!sig || !verifyHmacSha256(rawBody, String(secretObj.secret || ''), sig)) {
        return res.status(401).json({ error: 'Invalid webhook HMAC signature.' });
      }
    }

    const exec = await runWorkflowExecution(db, {
      workspaceId: String(hook.workspace_id),
      workflowId: String(hook.workflow_id),
      workflowVersionId: verId,
      graph,
      triggerType: 'webhook',
      triggerData: {
        method: req.method,
        headers: req.headers,
        query: req.query,
        body: req.body,
      },
    });

    db.prepare(
      `INSERT INTO webhook_deliveries (id, webhook_endpoint_id, workspace_id, execution_id, method, status_code, request_headers, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      newId(),
      String(hook.id),
      String(hook.workspace_id),
      exec.id,
      req.method,
      200,
      JSON.stringify({ 'content-type': req.headers['content-type'] || '' }),
      nowIso()
    );

    // If workflow uses Webhook Response node and responseMode is last_node, return its custom output
    if (triggerNode?.data?.config?.responseMode === 'last_node') {
      const respStep = exec.steps?.find((s) => s.node_type === 'webhook_response' && s.status === 'succeeded');
      if (respStep?.output_data && typeof respStep.output_data === 'object') {
        const out = respStep.output_data as {
          statusCode?: number;
          headers?: Record<string, string>;
          body?: unknown;
        };
        if (out.headers) {
          for (const [k, v] of Object.entries(out.headers)) {
            res.setHeader(k, String(v));
          }
        }
        return res.status(out.statusCode || 200).send(out.body);
      }
    }

    res.status(202).json({ accepted: true, executionId: exec.id, status: exec.status });
  });

  // ==================== BILLING (RAZORPAY) ====================
  app.get('/api/billing', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const { plan, subscription } = getWorkspacePlan(db, wsId);
    const usage = getWorkspaceUsage(db, wsId);
    res.json({
      plans: Object.values(PLAN_CATALOG),
      currentPlan: plan,
      subscription,
      usage,
      razorpayConfigured: isRazorpayConfigured(),
    });
  });

  app.post('/api/billing/subscribe', authGuard, async (req, res) => {
    const schema = z.object({ planId: z.enum(['starter', 'pro']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid plan selected.' });

    if (!isRazorpayConfigured()) {
      return res.status(400).json({
        error: 'Razorpay credentials are not configured on this server. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET to enable live checkout.',
        configurationRequired: true,
      });
    }

    try {
      const session = await createRazorpaySubscription(parsed.data.planId, req.auth!.workspaceId);
      res.json(session);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Subscription initiation failed.' });
    }
  });

  app.post('/api/billing/verify', authGuard, (req, res) => {
    const schema = z.object({
      planId: z.enum(['starter', 'pro']),
      razorpay_payment_id: z.string(),
      razorpay_subscription_id: z.string(),
      razorpay_signature: z.string(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid payment verification payload.' });

    const valid = verifyRazorpayPaymentSignature({
      paymentId: parsed.data.razorpay_payment_id,
      subscriptionId: parsed.data.razorpay_subscription_id,
      signature: parsed.data.razorpay_signature,
    });
    if (!valid) return res.status(400).json({ error: 'Invalid Razorpay payment signature.' });

    const { start, end } = getCurrentBillingPeriod();
    db.prepare(
      `UPDATE billing_subscriptions
       SET plan_id = ?, status = 'active', subscription_reference = ?, current_period_start = ?, current_period_end = ?, updated_at = ?
       WHERE workspace_id = ?`
    ).run(
      parsed.data.planId,
      parsed.data.razorpay_subscription_id,
      start,
      end,
      nowIso(),
      req.auth!.workspaceId
    );
    res.json({ ok: true, planId: parsed.data.planId });
  });

  app.post('/api/billing/cancel', authGuard, (req, res) => {
    db.prepare(
      "UPDATE billing_subscriptions SET plan_id = 'free', status = 'active', subscription_reference = NULL, updated_at = ? WHERE workspace_id = ?"
    ).run(nowIso(), req.auth!.workspaceId);
    res.json({ ok: true, planId: 'free' });
  });

  app.post('/api/billing/webhook/razorpay', (req, res) => {
    const sig = String(req.headers['x-razorpay-signature'] || '');
    const rawBody = JSON.stringify(req.body || {});
    if (!verifyRazorpayWebhookSignature(rawBody, sig)) {
      return res.status(401).json({ error: 'Invalid Razorpay webhook signature.' });
    }
    const event = String(req.body?.event || '');
    const subEntity = req.body?.payload?.subscription?.entity;
    const subId = subEntity?.id as string | undefined;
    if (subId) {
      if (event === 'subscription.activated' || event === 'subscription.charged') {
        db.prepare("UPDATE billing_subscriptions SET status = 'active', updated_at = ? WHERE subscription_reference = ?").run(
          nowIso(),
          subId
        );
      } else if (event === 'subscription.cancelled' || event === 'subscription.halted') {
        db.prepare("UPDATE billing_subscriptions SET status = 'cancelled', plan_id = 'free', updated_at = ? WHERE subscription_reference = ?").run(
          nowIso(),
          subId
        );
      }
    }
    res.json({ received: true });
  });

  // ==================== NOTIFICATIONS, API KEYS & FILES ====================
  app.get('/api/notifications', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const preferences = db
      .prepare('SELECT notification_type, enabled FROM notification_preferences WHERE workspace_id = ?')
      .all(wsId) as Array<{ notification_type: string; enabled: number }>;
    const deliveries = db
      .prepare(
        'SELECT * FROM notification_deliveries WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 30'
      )
      .all(wsId);
    res.json({
      preferences: preferences.map((p) => ({
        notification_type: p.notification_type,
        enabled: p.enabled === 1,
      })),
      deliveries,
    });
  });

  app.patch('/api/notifications/preferences', authGuard, (req, res) => {
    const schema = z.object({
      notification_type: z.string().min(1),
      enabled: z.boolean(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid preference.' });

    db.prepare(
      `INSERT INTO notification_preferences (id, workspace_id, notification_type, enabled, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(workspace_id, notification_type) DO UPDATE SET enabled = excluded.enabled`
    ).run(
      newId(),
      req.auth!.workspaceId,
      parsed.data.notification_type,
      parsed.data.enabled ? 1 : 0,
      nowIso()
    );
    res.json({ ok: true });
  });

  app.get('/api/api-keys', authGuard, (req, res) => {
    const keys = db
      .prepare(
        'SELECT id, name, key_prefix, last_used_at, revoked_at, created_at FROM api_keys WHERE workspace_id = ? ORDER BY created_at DESC'
      )
      .all(req.auth!.workspaceId);
    res.json({ apiKeys: keys });
  });

  app.post('/api/api-keys', authGuard, (req, res) => {
    const schema = z.object({ name: z.string().min(1).max(80) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'API key name required.' });

    const rawKey = `fs_live_${generateRandomToken(24)}`;
    const prefix = `${rawKey.slice(0, 14)}••••`;
    const id = newId();
    db.prepare(
      'INSERT INTO api_keys (id, workspace_id, name, key_prefix, key_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, req.auth!.workspaceId, parsed.data.name.trim(), prefix, hashApiKey(rawKey), nowIso());

    res.status(201).json({ id, name: parsed.data.name.trim(), key_prefix: prefix, plainKey: rawKey });
  });

  app.delete('/api/api-keys/:id', authGuard, (req, res) => {
    db.prepare('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND workspace_id = ?').run(
      nowIso(),
      req.params.id,
      req.auth!.workspaceId
    );
    res.json({ ok: true });
  });

  // Workspace File Management
  app.get('/api/files', authGuard, (req, res) => {
    const files = db
      .prepare('SELECT * FROM workspace_files WHERE workspace_id = ? ORDER BY created_at DESC')
      .all(req.auth!.workspaceId);
    res.json({ files });
  });

  app.post('/api/files/upload', authGuard, express.raw({ type: '*/*', limit: '5mb' }), (req, res) => {
    const fileName = path.basename(String(req.headers['x-file-name'] || 'upload.json'));
    const mimeType = String(req.headers['content-type'] || 'application/octet-stream');
    const bodyBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || ''));
    if (bodyBuf.byteLength === 0) return res.status(400).json({ error: 'Empty file payload.' });

    const wsId = req.auth!.workspaceId;
    const fileId = newId();
    const wsDir = path.join(FILES_DIR, wsId, 'uploads');
    fs.mkdirSync(wsDir, { recursive: true });
    const diskPath = path.resolve(wsDir, `${fileId}_${fileName}`);
    if (!diskPath.startsWith(wsDir + path.sep)) {
      return res.status(400).json({ error: 'Invalid file name.' });
    }
    fs.writeFileSync(diskPath, bodyBuf);

    const storagePath = `${wsId}/uploads/${fileId}_${fileName}`;
    db.prepare(
      'INSERT INTO workspace_files (id, workspace_id, storage_path, file_name, mime_type, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(fileId, wsId, storagePath, fileName, mimeType, bodyBuf.byteLength, nowIso());

    res.status(201).json({ id: fileId, file_name: fileName, size_bytes: bodyBuf.byteLength });
  });

  app.get('/api/files/:id/download', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const file = db
      .prepare('SELECT * FROM workspace_files WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as { storage_path: string; file_name: string; mime_type: string } | undefined;
    if (!file) return res.status(404).json({ error: 'File not found.' });

    const diskPath = path.resolve(FILES_DIR, file.storage_path);
    if (!diskPath.startsWith(FILES_DIR + path.sep) || !fs.existsSync(diskPath)) {
      return res.status(404).json({ error: 'File content missing.' });
    }
    res.setHeader('Content-Type', file.mime_type);
    res.setHeader('Content-Disposition', `attachment; filename="${file.file_name}"`);
    res.sendFile(diskPath);
  });

  app.delete('/api/files/:id', authGuard, (req, res) => {
    const wsId = req.auth!.workspaceId;
    const file = db
      .prepare('SELECT storage_path FROM workspace_files WHERE id = ? AND workspace_id = ?')
      .get(req.params.id, wsId) as { storage_path: string } | undefined;
    if (file) {
      const diskPath = path.resolve(FILES_DIR, file.storage_path);
      if (diskPath.startsWith(FILES_DIR + path.sep) && fs.existsSync(diskPath)) {
        fs.unlinkSync(diskPath);
      }
      db.prepare('DELETE FROM workspace_files WHERE id = ? AND workspace_id = ?').run(
        req.params.id,
        wsId
      );
    }
    res.json({ ok: true });
  });
}
