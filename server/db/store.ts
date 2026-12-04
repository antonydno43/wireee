import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { DbClient } from './types';

/**
 * Local SQLite database path (development / self-host). Honors a `file:`
 * DATABASE_URL (platform convention); defaults to .data/flowstudio.sqlite
 * so pre-existing local data keeps working. In production the app runs on
 * Postgres (server/db/postgres.ts) and this module is only used for the
 * local schema bootstrap (scripts/db-push.ts).
 */
function resolveSqlitePath(): string {
  const url = process.env.DATABASE_URL?.trim();
  if (url && url.startsWith('file:')) {
    const p = url.slice('file:'.length).replace(/^\/\//, '');
    if (p === ':memory:') return ':memory:';
    if (path.isAbsolute(p)) return p;
  }
  const DATA_DIR = path.resolve(process.cwd(), '.data');
  return path.join(DATA_DIR, 'flowstudio.sqlite');
}
const DB_PATH = resolveSqlitePath();

let dbInstance: DatabaseSync | null = null;

export function getDb(customPath?: string): DatabaseSync {
  if (dbInstance && !customPath) return dbInstance;
  const targetPath = customPath || DB_PATH;
  if (targetPath !== ':memory:') {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  }
  const db = new DatabaseSync(targetPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  initSchema(db);
  if (!customPath) {
    dbInstance = db;
  }
  return db;
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      avatar_url TEXT,
      email_verified INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS password_resets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspaces (
      id TEXT PRIMARY KEY,
      owner_user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL DEFAULT 'Personal Workspace',
      timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
      default_retention_days INTEGER NOT NULL DEFAULT 30,
      guided_tour_completed INTEGER NOT NULL DEFAULT 0,
      guided_tour_completed_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workflow_folders (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (workspace_id, name)
    );

    CREATE TABLE IF NOT EXISTS workflows (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      folder_id TEXT REFERENCES workflow_folders(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'inactive', 'archived')),
      is_favorite INTEGER NOT NULL DEFAULT 0,
      tags TEXT NOT NULL DEFAULT '[]',
      current_draft_version_id TEXT,
      published_version_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workflow_versions (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      version_number INTEGER NOT NULL,
      graph_definition TEXT NOT NULL,
      validation_result TEXT NOT NULL,
      snapshot_label TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      published_at TEXT,
      UNIQUE (workflow_id, version_number)
    );

    CREATE TABLE IF NOT EXISTS connections (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      connection_name TEXT NOT NULL,
      encrypted_credentials TEXT NOT NULL,
      encryption_version INTEGER NOT NULL DEFAULT 1,
      connection_status TEXT NOT NULL DEFAULT 'configuration_required',
      masked_hint TEXT NOT NULL DEFAULT '',
      last_tested_at TEXT,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS schedules (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
      workflow_version_id TEXT NOT NULL REFERENCES workflow_versions(id) ON DELETE CASCADE,
      cron_expression TEXT NOT NULL,
      timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
      next_run_at TEXT,
      last_run_at TEXT,
      start_date TEXT,
      end_date TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      origin TEXT NOT NULL DEFAULT 'graph' CHECK (origin IN ('graph', 'manual')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS schedule_dispatch_claims (
      id TEXT PRIMARY KEY,
      schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
      execution_key TEXT NOT NULL UNIQUE,
      claimed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhook_endpoints (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
      public_identifier TEXT NOT NULL UNIQUE,
      encrypted_signing_secret TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id TEXT PRIMARY KEY,
      webhook_endpoint_id TEXT NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      execution_id TEXT,
      method TEXT NOT NULL,
      status_code INTEGER NOT NULL,
      request_headers TEXT NOT NULL,
      received_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS executions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
      workflow_version_id TEXT NOT NULL REFERENCES workflow_versions(id) ON DELETE CASCADE,
      trigger_type TEXT NOT NULL,
      trigger_data TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      started_at TEXT,
      finished_at TEXT,
      duration_ms INTEGER,
      resume_at TEXT,
      checkpoint_state TEXT,
      error TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS execution_steps (
      id TEXT PRIMARY KEY,
      execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      node_type TEXT NOT NULL,
      node_label TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      input_data TEXT,
      output_data TEXT,
      attempt_number INTEGER NOT NULL DEFAULT 1,
      started_at TEXT,
      finished_at TEXT,
      duration_ms INTEGER,
      error TEXT
    );

    CREATE TABLE IF NOT EXISTS execution_events (
      id TEXT PRIMARY KEY,
      execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      node_id TEXT,
      severity TEXT NOT NULL DEFAULT 'info',
      event_type TEXT NOT NULL,
      message TEXT NOT NULL,
      metadata TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_files (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      execution_id TEXT,
      storage_path TEXT NOT NULL UNIQUE,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      retention_expires_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_preferences (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      notification_type TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      UNIQUE (workspace_id, notification_type)
    );

    CREATE TABLE IF NOT EXISTS notification_deliveries (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      notification_type TEXT NOT NULL,
      recipient_email TEXT NOT NULL,
      subject TEXT NOT NULL,
      status TEXT NOT NULL,
      provider_message_id TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS usage_records (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      billing_period_start TEXT NOT NULL,
      billing_period_end TEXT NOT NULL,
      execution_count INTEGER NOT NULL DEFAULT 0,
      node_operation_count INTEGER NOT NULL DEFAULT 0,
      storage_bytes INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      UNIQUE (workspace_id, billing_period_start)
    );

    CREATE TABLE IF NOT EXISTS billing_subscriptions (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL UNIQUE REFERENCES workspaces(id) ON DELETE CASCADE,
      provider TEXT NOT NULL DEFAULT 'razorpay',
      customer_reference TEXT,
      subscription_reference TEXT,
      plan_id TEXT NOT NULL DEFAULT 'free',
      status TEXT NOT NULL DEFAULT 'active',
      current_period_start TEXT NOT NULL,
      current_period_end TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      key_prefix TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      last_used_at TEXT,
      revoked_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS oauth_states (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      state_token TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      actor_user_id TEXT,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      metadata TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_workflows_ws ON workflows(workspace_id, updated_at);
    CREATE INDEX IF NOT EXISTS idx_executions_ws ON executions(workspace_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_executions_ws_status_created ON executions(workspace_id, status, created_at);
    CREATE INDEX IF NOT EXISTS idx_executions_workflow_created ON executions(workflow_id, workspace_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_execution_events_ws_created ON execution_events(workspace_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules(enabled, next_run_at);
    CREATE INDEX IF NOT EXISTS idx_schedules_ws_enabled ON schedules(workspace_id, enabled);
    CREATE INDEX IF NOT EXISTS idx_webhook_endpoints_ws_enabled ON webhook_endpoints(workspace_id, enabled);

    -- ---------------------------------------------------------------------
    -- 0002: collaboration & platform features (mirrors
    -- supabase/migrations/0002_collaboration_and_platform_features.sql).
    -- SQLite has no RLS and no SECURITY DEFINER — identity enforcement is
    -- application-level in this mode, so only the tables/columns/indexes
    -- are mirrored here.
    -- ---------------------------------------------------------------------

    -- F02: team members & invitations (owner is implicit admin, never a row)
    CREATE TABLE IF NOT EXISTS workspace_members (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
      created_at TEXT NOT NULL,
      UNIQUE (workspace_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS workspace_invitations (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
      token_hash TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
      expires_at TEXT,
      created_at TEXT NOT NULL
    );

    -- F01: public sharing links (share_token is a public identifier, kept raw;
    -- version_id is a bare app-maintained pointer like workflows.published_version_id)
    CREATE TABLE IF NOT EXISTS workflow_shares (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
      version_id TEXT NOT NULL,
      share_token TEXT NOT NULL UNIQUE,
      allow_execution_stats INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      revoked_at TEXT
    );

    -- F03: approval gates (token_hash = SHA-256 hex of the raw gate token)
    CREATE TABLE IF NOT EXISTS execution_gates (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      execution_id TEXT NOT NULL REFERENCES executions(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
      approver_email TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      token_hash TEXT NOT NULL UNIQUE,
      decided_at TEXT,
      created_at TEXT NOT NULL
    );

    -- F05: workspace environment variables (AES-GCM ciphertext only)
    CREATE TABLE IF NOT EXISTS workspace_variables (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      encrypted_value TEXT NOT NULL,
      masked_hint TEXT NOT NULL DEFAULT '',
      is_secret INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (workspace_id, name)
    );

    -- F06: data store (append-only rows, 10k-per-table cap enforced app-side)
    CREATE TABLE IF NOT EXISTS data_store_tables (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE (workspace_id, name)
    );

    CREATE TABLE IF NOT EXISTS data_store_rows (
      id TEXT PRIMARY KEY,
      table_id TEXT NOT NULL REFERENCES data_store_tables(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    -- F07: in-app notification center
    CREATE TABLE IF NOT EXISTS in_app_notifications (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('execution_failed', 'execution_succeeded', 'gate_pending', 'member_joined', 'connection_error', 'share_created', 'system')),
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      link TEXT NOT NULL DEFAULT '',
      read_at TEXT,
      created_at TEXT NOT NULL
    );

    -- F13: personal template library
    CREATE TABLE IF NOT EXISTS user_templates (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      tags TEXT NOT NULL DEFAULT '[]',
      graph_definition TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    -- F14: connection health monitoring
    CREATE TABLE IF NOT EXISTS connection_test_history (
      id TEXT PRIMARY KEY,
      connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
      workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      success INTEGER NOT NULL,
      error TEXT,
      latency_ms INTEGER,
      tested_at TEXT NOT NULL
    );

    -- F18: one-time TOTP recovery codes
    CREATE TABLE IF NOT EXISTS user_recovery_codes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      code_hash TEXT NOT NULL UNIQUE,
      used_at TEXT,
      created_at TEXT NOT NULL
    );

    -- F17: scheduler observability (one row per dispatcher pass)
    CREATE TABLE IF NOT EXISTS scheduler_runs (
      id TEXT PRIMARY KEY,
      ran_at TEXT NOT NULL,
      claimed INTEGER NOT NULL,
      dispatched INTEGER NOT NULL,
      resumed INTEGER NOT NULL,
      queued_started INTEGER NOT NULL DEFAULT 0,
      connections_tested INTEGER NOT NULL DEFAULT 0,
      purged INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL,
      errors TEXT NOT NULL DEFAULT ''
    );

    -- 0002 indexes (names match the Postgres migration; SQLite supports
    -- partial indexes, so the unread hot-path index keeps its WHERE clause)
    CREATE INDEX IF NOT EXISTS idx_workspace_members_user ON workspace_members(user_id);
    CREATE INDEX IF NOT EXISTS idx_workspace_invitations_workspace ON workspace_invitations(workspace_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_workflow_shares_workspace ON workflow_shares(workspace_id);
    CREATE INDEX IF NOT EXISTS idx_workflow_shares_workflow ON workflow_shares(workflow_id);
    CREATE INDEX IF NOT EXISTS idx_execution_gates_status ON execution_gates(status);
    CREATE INDEX IF NOT EXISTS idx_execution_gates_workspace ON execution_gates(workspace_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_data_store_rows_table_created ON data_store_rows(table_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_in_app_notifications_workspace_created ON in_app_notifications(workspace_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_in_app_notifications_unread ON in_app_notifications(workspace_id, created_at DESC) WHERE read_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_user_templates_workspace_updated ON user_templates(workspace_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_connection_test_history_connection ON connection_test_history(connection_id, tested_at DESC);
    CREATE INDEX IF NOT EXISTS idx_user_recovery_codes_user ON user_recovery_codes(user_id);
    CREATE INDEX IF NOT EXISTS idx_scheduler_runs_ran_at ON scheduler_runs(ran_at DESC);
  `);

  // Idempotent migration for pre-existing local SQLite databases (0002_guided_tour_state)
  const wsCols = db.prepare('PRAGMA table_info(workspaces)').all() as Array<{ name: string }>;
  const wsColNames = new Set(wsCols.map((c) => c.name));
  if (!wsColNames.has('guided_tour_completed')) {
    db.exec('ALTER TABLE workspaces ADD COLUMN guided_tour_completed INTEGER NOT NULL DEFAULT 0;');
  }
  if (!wsColNames.has('guided_tour_completed_at')) {
    db.exec('ALTER TABLE workspaces ADD COLUMN guided_tour_completed_at TEXT;');
  }

  // Idempotent migration for pre-existing local SQLite databases (0003_workflow_tags_and_version_snapshots)
  const wfCols = db.prepare('PRAGMA table_info(workflows)').all() as Array<{ name: string }>;
  const wfColNames = new Set(wfCols.map((c) => c.name));
  if (!wfColNames.has('tags')) {
    db.exec("ALTER TABLE workflows ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';");
  }

  const wvCols = db.prepare('PRAGMA table_info(workflow_versions)').all() as Array<{ name: string }>;
  const wvColNames = new Set(wvCols.map((c) => c.name));
  if (!wvColNames.has('snapshot_label')) {
    db.exec("ALTER TABLE workflow_versions ADD COLUMN snapshot_label TEXT NOT NULL DEFAULT '';");
  }

  // Idempotent migration for pre-existing local SQLite databases (Supabase
  // Auth identity mapping: production signups happen through Supabase Auth's
  // built-in email confirmation; the app links auth.users ids to local users)
  const uCols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!uCols.some((c) => c.name === 'supabase_user_id')) {
    db.exec('ALTER TABLE users ADD COLUMN supabase_user_id TEXT;');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_supabase_id ON users(supabase_user_id) WHERE supabase_user_id IS NOT NULL;');
  }

  // Insertion-order column for execution_steps (matches migration 0002 on
  // Postgres; older local rows keep NULL which sorts first under ASC).
  const esCols = db.prepare('PRAGMA table_info(execution_steps)').all() as Array<{ name: string }>;
  if (!esCols.some((c) => c.name === 'created_at')) {
    db.exec('ALTER TABLE execution_steps ADD COLUMN created_at TEXT;');
  }

  // Idempotent migration for pre-existing local SQLite databases (schedule origin tracking:
  // graph-managed schedules are rebuilt on workflow save; manual schedules are user-owned)
  const schCols = db.prepare('PRAGMA table_info(schedules)').all() as Array<{ name: string }>;
  if (!schCols.some((c) => c.name === 'origin')) {
    // Pre-existing rows were all created by graph sync, hence the 'graph' backfill default
    db.exec(
      "ALTER TABLE schedules ADD COLUMN origin TEXT NOT NULL DEFAULT 'graph' CHECK (origin IN ('graph', 'manual'));"
    );
  }

  // Idempotent migration for pre-existing local SQLite databases
  // (0002_collaboration_and_platform_features — mirrors the Postgres ALTERs;
  // the SQLite users table already gained supabase_user_id in the block above,
  // so it is deliberately not duplicated here)

  // F19 session manager: recorded at login for the "active devices" list
  const sessCols = db.prepare('PRAGMA table_info(sessions)').all() as Array<{ name: string }>;
  if (!sessCols.some((c) => c.name === 'user_agent')) {
    db.exec("ALTER TABLE sessions ADD COLUMN user_agent TEXT NOT NULL DEFAULT '';");
  }

  // F18 TOTP two-factor: secret + enablement flag
  const userCols = db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!userCols.some((c) => c.name === 'totp_secret')) {
    db.exec('ALTER TABLE users ADD COLUMN totp_secret TEXT;');
  }
  if (!userCols.some((c) => c.name === 'totp_enabled')) {
    db.exec('ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0;');
  }

  // F15 global pause / maintenance mode
  const wsCols2 = db.prepare('PRAGMA table_info(workspaces)').all() as Array<{ name: string }>;
  if (!wsCols2.some((c) => c.name === 'paused')) {
    db.exec('ALTER TABLE workspaces ADD COLUMN paused INTEGER NOT NULL DEFAULT 0;');
  }

  // F08 soft delete & trash + F09 per-workflow concurrency & queueing
  const wfCols2 = db.prepare('PRAGMA table_info(workflows)').all() as Array<{ name: string }>;
  if (!wfCols2.some((c) => c.name === 'deleted_at')) {
    db.exec('ALTER TABLE workflows ADD COLUMN deleted_at TEXT;');
  }
  if (!wfCols2.some((c) => c.name === 'max_concurrent_runs')) {
    db.exec('ALTER TABLE workflows ADD COLUMN max_concurrent_runs INTEGER CHECK (max_concurrent_runs >= 1);');
  }
  if (!wfCols2.some((c) => c.name === 'overflow_policy')) {
    db.exec(
      "ALTER TABLE workflows ADD COLUMN overflow_policy TEXT NOT NULL DEFAULT 'queue' CHECK (overflow_policy IN ('queue', 'reject'));"
    );
  }

  // F04 sub-workflows: parent link, deliberately no FK (app-maintained chain)
  const exCols = db.prepare('PRAGMA table_info(executions)').all() as Array<{ name: string }>;
  if (!exCols.some((c) => c.name === 'parent_execution_id')) {
    db.exec('ALTER TABLE executions ADD COLUMN parent_execution_id TEXT;');
  }

  // F14 connection health monitoring: opt-in periodic credential tests
  const connCols = db.prepare('PRAGMA table_info(connections)').all() as Array<{ name: string }>;
  if (!connCols.some((c) => c.name === 'auto_test_enabled')) {
    db.exec('ALTER TABLE connections ADD COLUMN auto_test_enabled INTEGER NOT NULL DEFAULT 0;');
  }
}

export function newId(): string {
  return crypto.randomUUID();
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function getCurrentBillingPeriod(): { start: string; end: string } {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0));
  return { start: start.toISOString(), end: end.toISOString() };
}

export async function incrementWorkspaceUsage(
  db: DbClient,
  workspaceId: string,
  executionsDelta: number,
  nodeOpsDelta: number,
  storageDelta = 0
): Promise<void> {
  const { start, end } = getCurrentBillingPeriod();
  const now = nowIso();
  const existing = await db.get<{
    id: string;
    execution_count: number | string | bigint;
    node_operation_count: number | string | bigint;
    storage_bytes: number | string | bigint;
  }>(
    'SELECT id, execution_count, node_operation_count, storage_bytes FROM usage_records WHERE workspace_id = ? AND billing_period_start = ?',
    workspaceId,
    start
  );

  const toNum = (v: number | string | bigint): number => Number(v) || 0;

  if (!existing) {
    await db.run(
      'INSERT INTO usage_records (id, workspace_id, billing_period_start, billing_period_end, execution_count, node_operation_count, storage_bytes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      newId(),
      workspaceId,
      start,
      end,
      executionsDelta,
      nodeOpsDelta,
      Math.max(0, storageDelta),
      now
    );
  } else {
    await db.run(
      'UPDATE usage_records SET execution_count = ?, node_operation_count = ?, storage_bytes = ?, updated_at = ? WHERE id = ?',
      toNum(existing.execution_count) + executionsDelta,
      toNum(existing.node_operation_count) + nodeOpsDelta,
      Math.max(0, toNum(existing.storage_bytes) + storageDelta),
      now,
      existing.id
    );
  }
}

export async function writeAuditLog(
  db: DbClient,
  workspaceId: string,
  actorUserId: string | null,
  action: string,
  resourceType: string,
  resourceId: string | null,
  metadata: Record<string, unknown> = {}
): Promise<void> {
  await db.run(
    'INSERT INTO audit_logs (id, workspace_id, actor_user_id, action, resource_type, resource_id, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    newId(),
    workspaceId,
    actorUserId,
    action,
    resourceType,
    resourceId,
    JSON.stringify(metadata),
    nowIso()
  );
}
