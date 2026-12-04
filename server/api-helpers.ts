import { z } from 'zod';
import type { DbClient, DbRow } from './db/types';
import { parseJsonCol } from './db/types';
import { getCurrentBillingPeriod, newId, nowIso } from './db/store';
import type { WorkflowGraph } from '../src/core/types';
import { PLAN_CATALOG } from '../src/config/brand';
import { validateCronAndComputeNext } from './scheduler/dispatcher';
import { encryptCredentialPayload, generateRandomToken } from './security/crypto';

/**
 * Shared helpers used by multiple API route handlers
 * (ported from the former Express server/routes/api.ts to the async
 * DbClient contract — see server/db/index.ts).
 */

export function getWorkspacePlan(db: DbClient, workspaceId: string) {
  return (async () => {
    const sub = await db.get<{
      plan_id: 'free' | 'starter' | 'pro';
      status: string;
      current_period_start: string;
      current_period_end: string;
      subscription_reference: string | null;
    }>('SELECT * FROM billing_subscriptions WHERE workspace_id = ?', workspaceId);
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
  })();
}

export async function getWorkspaceUsage(db: DbClient, workspaceId: string) {
  const { start, end } = getCurrentBillingPeriod();
  const row = await db.get<{
    execution_count: number | string | bigint;
    node_operation_count: number | string | bigint;
    storage_bytes: number | string | bigint;
  }>('SELECT * FROM usage_records WHERE workspace_id = ? AND billing_period_start = ?', workspaceId, start);
  const toNum = (v: number | string | bigint | undefined): number => (v === undefined ? 0 : Number(v) || 0);
  return {
    billing_period_start: start,
    billing_period_end: end,
    execution_count: toNum(row?.execution_count),
    node_operation_count: toNum(row?.node_operation_count),
    storage_bytes: toNum(row?.storage_bytes),
  };
}

export function serializeVersionRow(v: DbRow) {
  return {
    id: v.id,
    workflow_id: v.workflow_id,
    version_number: Number(v.version_number),
    graph_definition: parseJsonCol<WorkflowGraph>(v.graph_definition, { nodes: [], edges: [] }),
    validation_result: parseJsonCol<Record<string, unknown>>(v.validation_result, {}),
    snapshot_label: String(v.snapshot_label || ''),
    created_at: v.created_at,
    published_at: v.published_at || null,
  };
}

/**
 * Re-sync graph-managed triggers after a workflow save/publish:
 *  - `origin = 'graph'` schedule rows are rebuilt from schedule_trigger nodes
 *    (manual schedules are user-owned and survive re-syncs)
 *  - the webhook endpoint is created when a webhook_trigger node exists and
 *    enabled/disabled to match the workflow's active state
 */
export async function syncWorkflowTriggers(
  db: DbClient,
  workspaceId: string,
  workflowId: string,
  versionId: string,
  graph: WorkflowGraph,
  workflowActive: boolean
): Promise<void> {
  const scheduleNodes = graph.nodes.filter((n) => (n.data?.nodeType || n.type) === 'schedule_trigger');
  await db.run(
    "DELETE FROM schedules WHERE workflow_id = ? AND workspace_id = ? AND origin = 'graph'",
    workflowId,
    workspaceId
  );

  for (const node of scheduleNodes) {
    const cfg = node.data?.config || {};
    const cron = String(cfg.cronExpression || '0 * * * *');
    const tz = String(cfg.timezone || 'Asia/Kolkata');
    const enabled = workflowActive && cfg.enabled !== false;
    const calc = validateCronAndComputeNext(cron, tz);
    if (calc.valid) {
      await db.run(
        `INSERT INTO schedules (id, workspace_id, workflow_id, workflow_version_id, cron_expression, timezone, next_run_at, start_date, end_date, enabled, origin, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'graph', ?)`,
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

  const hasWebhook = graph.nodes.some((n) => (n.data?.nodeType || n.type) === 'webhook_trigger');
  const existingHook = await db.get<{ id: string }>(
    'SELECT id FROM webhook_endpoints WHERE workflow_id = ? AND workspace_id = ?',
    workflowId,
    workspaceId
  );

  if (hasWebhook && !existingHook) {
    const publicId = `wh_${generateRandomToken(16)}`;
    const signingSecret = `whsec_${generateRandomToken(24)}`;
    await db.run(
      `INSERT INTO webhook_endpoints (id, workspace_id, workflow_id, public_identifier, encrypted_signing_secret, enabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      newId(),
      workspaceId,
      workflowId,
      publicId,
      encryptCredentialPayload({ secret: signingSecret }),
      workflowActive,
      nowIso()
    );
  } else if (existingHook) {
    await db.run('UPDATE webhook_endpoints SET enabled = ? WHERE id = ?', hasWebhook && workflowActive, existingHook.id);
  }
}

/** Shared validation schemas (formerly inline in server/routes/api.ts). */
export const updateAccountSchema = z.object({
  fullName: z.string().trim().min(1, 'Full name is required').max(120).optional(),
  avatarUrl: z.string().trim().url('Avatar URL must be a valid URL').max(500).optional(),
});

export const folderSchema = z.object({
  name: z.string().trim().min(1, 'Folder name is required').max(80),
});
