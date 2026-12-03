import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = path.resolve(process.cwd(), '.data');
const DB_PATH = path.join(DATA_DIR, 'flowstudio.sqlite');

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

  // Idempotent migration for pre-existing local SQLite databases (schedule origin tracking:
  // graph-managed schedules are rebuilt on workflow save; manual schedules are user-owned)
  const schCols = db.prepare('PRAGMA table_info(schedules)').all() as Array<{ name: string }>;
  if (!schCols.some((c) => c.name === 'origin')) {
    // Pre-existing rows were all created by graph sync, hence the 'graph' backfill default
    db.exec(
      "ALTER TABLE schedules ADD COLUMN origin TEXT NOT NULL DEFAULT 'graph' CHECK (origin IN ('graph', 'manual'));"
    );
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

export function incrementWorkspaceUsage(
  db: DatabaseSync,
  workspaceId: string,
  executionsDelta: number,
  nodeOpsDelta: number,
  storageDelta = 0
): void {
  const { start, end } = getCurrentBillingPeriod();
  const now = nowIso();
  const existing = db
    .prepare(
      'SELECT id, execution_count, node_operation_count, storage_bytes FROM usage_records WHERE workspace_id = ? AND billing_period_start = ?'
    )
    .get(workspaceId, start) as
    | {
        id: string;
        execution_count: number;
        node_operation_count: number;
        storage_bytes: number;
      }
    | undefined;

  if (!existing) {
    db.prepare(
      'INSERT INTO usage_records (id, workspace_id, billing_period_start, billing_period_end, execution_count, node_operation_count, storage_bytes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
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
    db.prepare(
      'UPDATE usage_records SET execution_count = ?, node_operation_count = ?, storage_bytes = ?, updated_at = ? WHERE id = ?'
    ).run(
      existing.execution_count + executionsDelta,
      existing.node_operation_count + nodeOpsDelta,
      Math.max(0, existing.storage_bytes + storageDelta),
      now,
      existing.id
    );
  }
}

export function writeAuditLog(
  db: DatabaseSync,
  workspaceId: string,
  actorUserId: string | null,
  action: string,
  resourceType: string,
  resourceId: string | null,
  metadata: Record<string, unknown> = {}
): void {
  db.prepare(
    'INSERT INTO audit_logs (id, workspace_id, actor_user_id, action, resource_type, resource_id, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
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
