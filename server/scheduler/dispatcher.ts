import { CronExpressionParser } from 'cron-parser';
import type { DatabaseSync } from 'node:sqlite';
import { callPgFunction, isPostgresMode, withSystem, withUser } from '../db';
import type { DbClient } from '../db/types';
import { parseJsonCol } from '../db/types';
import { getSqliteClient } from '../db/sqlite';
import { newId, nowIso } from '../db/store';
import { resumeOrRetryExecution, runWorkflowExecution } from '../engine/executor';
import { testConnectionCredentials } from '../connectors/adapters';
import { createInAppNotification } from '../notifications/resend-notifier';
import { decryptCredentialPayload } from '../security/crypto';
import type { WorkflowGraph } from '../../src/core/types';

/**
 * Upper bound of schedules claimed in a single dispatch pass.
 *
 * cron-job.org pings this endpoint every minute and aborts the request after
 * ~30 seconds. Each pass therefore claims at most MAX_CLAIMS_PER_PASS due
 * schedules (oldest first) and returns quickly; any remaining due schedules
 * are picked up by the next ping. The `schedule_dispatch_claims` UNIQUE
 * execution_key makes the split passes idempotent — no slot can ever fire
 * twice, so throughput simply converges to MAX_CLAIMS_PER_PASS per minute.
 */
export const MAX_CLAIMS_PER_PASS = 25;

/** Same contract for resumed `wait_delay` executions per pass. */
export const MAX_RESUMES_PER_PASS = 25;

/** Upper bound of concurrency-queued executions started per pass. */
const MAX_QUEUE_STARTS_PER_PASS = 25;

/** Connection auto-tests run whenever the UTC minute is a multiple of 10 (F14). */
const CONNECTION_TEST_MINUTE_MODULO = 10;

/** After this many consecutive failures a connection is flagged 'error' (F14). */
const CONNECTION_FAILURE_THRESHOLD = 3;

/** Trashed workflows older than 30 days are hard-deleted (F08 auto-purge). */
const TRASH_AUTO_PURGE_DAYS = 30;

export function validateCronAndComputeNext(
  cronExpression: string,
  timezone: string,
  fromDate = new Date()
): { valid: boolean; nextRunAt: string | null; error?: string } {
  try {
    const expr = CronExpressionParser.parse(cronExpression.trim(), {
      tz: timezone || 'UTC',
      currentDate: fromDate,
    });
    const next = expr.next().toDate();
    return { valid: true, nextRunAt: next.toISOString() };
  } catch (err) {
    return {
      valid: false,
      nextRunAt: null,
      error: err instanceof Error ? err.message : 'Invalid cron expression or timezone.',
    };
  }
}

export interface ClaimedSchedule {
  scheduleId: string;
  workspaceId: string;
  workflowId: string;
  workflowVersionId: string;
  cronExpression: string;
  timezone: string;
  scheduledSlotIso: string;
  /** Workspaces the schedule belongs to — the dispatch pass runs under this identity. */
  ownerUserId: string;
  /** Same instant as scheduledSlotIso (explicit slot field for newer callers). */
  slotAt: string;
}

export type ClaimRow = {
  id: string;
  workspace_id: string;
  workflow_id: string;
  workflow_version_id: string;
  cron_expression: string;
  timezone: string;
  next_run_at: string;
  start_date?: string | null;
  end_date?: string | null;
  owner_user_id: string;
  slot_at?: string;
}

function mapClaimRow(row: ClaimRow): ClaimedSchedule {
  const slotIso = String(row.slot_at || row.next_run_at);
  return {
    scheduleId: String(row.id),
    workspaceId: String(row.workspace_id),
    workflowId: String(row.workflow_id),
    workflowVersionId: String(row.workflow_version_id),
    cronExpression: String(row.cron_expression),
    timezone: String(row.timezone),
    scheduledSlotIso: slotIso,
    ownerUserId: String(row.owner_user_id),
    slotAt: slotIso,
  };
}

function isLegacySyncDb(db: unknown): db is DatabaseSync {
  return typeof (db as DatabaseSync | null | undefined)?.prepare === 'function';
}

/**
 * Atomically claim due schedules (advance next_run_at + insert a unique
 * execution_key claim so no slot can ever fire twice).
 *
 * - Postgres mode: SECURITY DEFINER `public.claim_due_schedules(limit, now)`
 *   performs the claim server-side (RLS-safe, cross-workspace).
 * - SQLite via DbClient: direct port of the legacy claim loop with the new
 *   filters (workflow not trashed, workspace not paused).
 * - Legacy sync DatabaseSync: the Express server's handle — the claim loop is
 *   kept verbatim (transactional BEGIN IMMEDIATE) so it stays bit-compatible
 *   until that server is deleted. Trash/pause filters live in the async path,
 *   which is the only path the Next.js scheduler uses.
 */
export function claimDueSchedules(db: DatabaseSync, referenceNow?: Date): ClaimedSchedule[];
export function claimDueSchedules(db?: DbClient, referenceNow?: Date): Promise<ClaimedSchedule[]>;
export function claimDueSchedules(
  db: DbClient | DatabaseSync | undefined,
  referenceNow = new Date()
): ClaimedSchedule[] | Promise<ClaimedSchedule[]> {
  if (isLegacySyncDb(db)) {
    return claimDueSchedulesSyncLegacy(db, referenceNow);
  }
  return claimDueSchedulesAsync(db as DbClient | undefined, referenceNow);
}

/** Legacy Express server path (node:sqlite, sync, transactional). */
function claimDueSchedulesSyncLegacy(db: DatabaseSync, referenceNow: Date): ClaimedSchedule[] {
  const nowIsoStr = referenceNow.toISOString();
  const dueRows = db
    .prepare(
      `SELECT s.id, s.workspace_id, s.workflow_id, s.workflow_version_id, s.cron_expression, s.timezone, s.next_run_at, s.start_date, s.end_date, ws.owner_user_id
       FROM schedules s
       JOIN workflows w ON w.id = s.workflow_id
       JOIN workspaces ws ON ws.id = s.workspace_id
       WHERE s.enabled = 1
         AND w.status = 'active'
         AND s.next_run_at IS NOT NULL
         AND s.next_run_at <= ?
       ORDER BY s.next_run_at ASC
       LIMIT ?`
    )
    .all(nowIsoStr, MAX_CLAIMS_PER_PASS) as unknown as unknown as ClaimRow[];

  const claimed: ClaimedSchedule[] = [];

  for (const row of dueRows) {
    if (row.start_date && nowIsoStr < row.start_date) continue;
    if (row.end_date && nowIsoStr > row.end_date) {
      db.prepare('UPDATE schedules SET enabled = 0 WHERE id = ?').run(row.id);
      continue;
    }

    const executionKey = `${row.id}:${row.next_run_at}`;
    const nextCalc = validateCronAndComputeNext(
      row.cron_expression,
      row.timezone,
      new Date(Math.max(referenceNow.getTime(), Date.parse(row.next_run_at)) + 1000)
    );

    try {
      db.exec('BEGIN IMMEDIATE');
      db.prepare(
        'INSERT INTO schedule_dispatch_claims (id, schedule_id, execution_key, claimed_at) VALUES (?, ?, ?, ?)'
      ).run(newId(), row.id, executionKey, nowIso());

      db.prepare('UPDATE schedules SET last_run_at = ?, next_run_at = ? WHERE id = ?').run(
        nowIsoStr,
        nextCalc.nextRunAt,
        row.id
      );
      db.exec('COMMIT');

      claimed.push(mapClaimRow(row));
    } catch {
      try {
        db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      // Duplicate claim for same execution_key safely skipped
    }
  }

  return claimed;
}

/** Async path used by the Next.js scheduler route. */
async function claimDueSchedulesAsync(
  db: DbClient | undefined,
  referenceNow: Date
): Promise<ClaimedSchedule[]> {
  // Postgres: the SECURITY DEFINER RPC claims + advances atomically.
  if (isPostgresMode()) {
    const rows = await callPgFunction<ClaimRow & Record<string, unknown>>(
      'public.claim_due_schedules',
      [MAX_CLAIMS_PER_PASS, referenceNow.toISOString()]
    );
    return rows.map((r) => mapClaimRow(r as ClaimRow));
  }

  const client = db || getSqliteClient();
  const nowIsoStr = referenceNow.toISOString();
  const dueRows = await client.all<ClaimRow>(
    `SELECT s.id, s.workspace_id, s.workflow_id, s.workflow_version_id, s.cron_expression, s.timezone, s.next_run_at, s.start_date, s.end_date, ws.owner_user_id
     FROM schedules s
     JOIN workflows w ON w.id = s.workflow_id
     JOIN workspaces ws ON ws.id = s.workspace_id
     WHERE s.enabled = TRUE
       AND w.status = 'active'
       AND w.deleted_at IS NULL
       AND ws.paused = FALSE
       AND s.next_run_at IS NOT NULL
       AND s.next_run_at <= ?
     ORDER BY s.next_run_at ASC
     LIMIT ?`,
    nowIsoStr,
    MAX_CLAIMS_PER_PASS
  );

  const claimed: ClaimedSchedule[] = [];

  for (const row of dueRows) {
    if (row.start_date && nowIsoStr < row.start_date) continue;
    if (row.end_date && nowIsoStr > row.end_date) {
      await client.run('UPDATE schedules SET enabled = FALSE WHERE id = ?', row.id);
      continue;
    }

    const executionKey = `${row.id}:${row.next_run_at}`;
    const nextCalc = validateCronAndComputeNext(
      row.cron_expression,
      row.timezone,
      new Date(Math.max(referenceNow.getTime(), Date.parse(row.next_run_at)) + 1000)
    );

    try {
      await client.run(
        'INSERT INTO schedule_dispatch_claims (id, schedule_id, execution_key, claimed_at) VALUES (?, ?, ?, ?)',
        newId(),
        row.id,
        executionKey,
        nowIso()
      );
      await client.run(
        'UPDATE schedules SET last_run_at = ?, next_run_at = ? WHERE id = ?',
        nowIsoStr,
        nextCalc.nextRunAt,
        row.id
      );
      claimed.push(mapClaimRow(row));
    } catch {
      // Duplicate claim for the same execution_key: the slot is already owned
      // by another pass. Still advance next_run_at (guarded on the claimed
      // slot) so a crash between claim and advance cannot livelock it.
      await client
        .run(
          'UPDATE schedules SET next_run_at = ? WHERE id = ? AND next_run_at = ?',
          nextCalc.nextRunAt,
          row.id,
          row.next_run_at
        )
        .catch(() => undefined);
    }
  }

  return claimed;
}

// ---------------------------------------------------------------------------
// Full dispatcher pass (F09/F14/F15/F17/F20)
// ---------------------------------------------------------------------------

export interface SchedulerRunSummary {
  claimed: number;
  dispatched: number;
  resumed: number;
  queuedStarted: number;
  connectionsTested: number;
  purged: number;
  durationMs: number;
  errors: string;
}

export type QueuedExecutionRow = {
  id: string;
  workspace_id: string;
  workflow_id: string;
  workflow_version_id: string;
  trigger_type: string;
  trigger_data: unknown;
  checkpoint_state: unknown;
  timezone: string;
  owner_user_id: string;
}

/**
 * The complete scheduler pass — what POST /api/internal/scheduler/dispatch
 * invokes every minute:
 *
 *  1. Claim due schedules and dispatch them under their owner identity.
 *  2. Resume `wait_delay` executions whose resume_at is due (approval-gate
 *     parked executions have resume_at NULL and are never auto-resumed).
 *  3. Start concurrency-queued executions whose workflow has capacity again.
 *  4. Connection auto-tests (every 10th minute).
 *  5. Retention purge (old executions, expired files, trashed workflows).
 *  6. Record a scheduler_runs row (F17).
 *
 * Every step is individually guarded; the pass never throws. NOTE (Postgres
 * RLS): cross-workspace enumeration in steps 2/3/5 uses direct SQL under the
 * system scope, which returns zero rows behind RLS — those steps rely on the
 * SQLite/self-host mode today and need SECURITY DEFINER enumeration RPCs from
 * the 0002 migration to become active on Postgres (tracked for the schema
 * integrator). Steps 1/4/6 use the RPCs in Postgres mode and are RLS-safe.
 */
export async function runSchedulerPass(referenceNow = new Date()): Promise<SchedulerRunSummary> {
  const startedMs = Date.now();
  const errors: string[] = [];
  const pushError = (scope: string, err: unknown) => {
    const msg = `${scope}: ${err instanceof Error ? err.message : String(err)}`;
    errors.push(msg);
    if (errors.length <= 5) {
      console.warn(`[scheduler] ${msg}`);
    }
  };

  let claimed = 0;
  let dispatched = 0;
  let resumed = 0;
  let queuedStarted = 0;
  let connectionsTested = 0;
  let purged = 0;

  // 1. Claim due schedules and dispatch each under the workspace owner.
  try {
    const items = await claimDueSchedulesAsync(undefined, referenceNow);
    claimed = items.length;
    for (const item of items) {
      try {
        await withUser(item.ownerUserId, async (db) => {
          // Idempotent guarded advance — claimDueSchedules already moved
          // next_run_at in both dialects, so this normally no-ops; it exists
          // so a claim implementation that only claims cannot livelock.
          const next = validateCronAndComputeNext(
            item.cronExpression,
            item.timezone,
            new Date(Math.max(referenceNow.getTime(), Date.parse(item.scheduledSlotIso)) + 1000)
          );
          if (next.valid && next.nextRunAt) {
            await db
              .run(
                'UPDATE schedules SET next_run_at = ? WHERE id = ? AND next_run_at = ?',
                next.nextRunAt,
                item.scheduleId,
                item.scheduledSlotIso
              )
              .catch(() => undefined);
          }

          const ver = await db.get<{ graph_definition: unknown }>(
            'SELECT graph_definition FROM workflow_versions WHERE id = ? AND workspace_id = ?',
            item.workflowVersionId,
            item.workspaceId
          );
          if (!ver) return;
          const graph = parseJsonCol<WorkflowGraph>(ver.graph_definition, { nodes: [], edges: [] });
          await runWorkflowExecution(db, {
            workspaceId: item.workspaceId,
            workflowId: item.workflowId,
            workflowVersionId: item.workflowVersionId,
            graph,
            triggerType: 'schedule',
            triggerData: {
              type: 'schedule',
              slotAt: item.scheduledSlotIso,
              cronExpression: item.cronExpression,
              timezone: item.timezone,
            },
            timezone: item.timezone,
          });
          dispatched++;
        });
      } catch (err) {
        pushError(`dispatch schedule ${item.scheduleId}`, err);
      }
    }
  } catch (err) {
    pushError('claim schedules', err);
  }

  // 2. Resume due waiting executions (wait_delay durable suspensions).
  try {
    const waitingDue = await withSystem((db) =>
      db.all<{ id: string; workspace_id: string; owner_user_id: string }>(
        `SELECT e.id, e.workspace_id, w.owner_user_id
         FROM executions e
         JOIN workspaces w ON w.id = e.workspace_id
         WHERE e.status = 'waiting' AND e.resume_at IS NOT NULL AND e.resume_at <= ?
         ORDER BY e.resume_at ASC
         LIMIT ?`,
        referenceNow.toISOString(),
        MAX_RESUMES_PER_PASS
      )
    );
    for (const row of waitingDue) {
      try {
        await withUser(row.owner_user_id, async (db) => {
          await resumeOrRetryExecution(db, row.workspace_id, row.id);
          resumed++;
        });
      } catch (err) {
        pushError(`resume execution ${row.id}`, err);
      }
    }
  } catch (err) {
    pushError('resume waiting executions', err);
  }

  // 3. Start concurrency-queued executions whose workflow has capacity again.
  try {
    const queuedRows = await withSystem((db) =>
      db.all<QueuedExecutionRow>(
        `SELECT e.id, e.workspace_id, e.workflow_id, e.workflow_version_id, e.trigger_type, e.trigger_data, e.checkpoint_state, ws.owner_user_id, ws.timezone
         FROM executions e
         JOIN workflows w ON w.id = e.workflow_id
         JOIN workspaces ws ON ws.id = e.workspace_id
         WHERE e.status = 'queued' AND e.checkpoint_state IS NOT NULL
         ORDER BY e.created_at ASC
         LIMIT ?`,
        MAX_QUEUE_STARTS_PER_PASS * 2
      )
    );
    const cqRows = queuedRows.filter(
      (r) => parseJsonCol<{ type?: string }>(r.checkpoint_state, {})?.type === 'concurrency_queue'
    );
    for (const row of cqRows.slice(0, MAX_QUEUE_STARTS_PER_PASS)) {
      try {
        await withUser(row.owner_user_id, async (db) => {
          const wf = await db.get<Record<string, unknown>>(
            'SELECT * FROM workflows WHERE id = ? AND workspace_id = ?',
            row.workflow_id,
            row.workspace_id
          );
          if (!wf) return;
          const rawMax = wf.max_concurrent_runs;
          const maxConcurrent =
            rawMax === null || rawMax === undefined || rawMax === ''
              ? null
              : Math.max(1, Number(rawMax) || 1);
          if (maxConcurrent !== null) {
            const activeRows = await db.all<{ id: string; status: string; checkpoint_state: unknown }>(
              `SELECT id, status, checkpoint_state FROM executions
               WHERE workflow_id = ? AND workspace_id = ? AND status IN ('queued', 'running', 'waiting')`,
              row.workflow_id,
              row.workspace_id
            );
            const activeCount = activeRows.filter((r) => {
              if (r.id === row.id) return false;
              if (r.status !== 'queued') return true;
              const cp = parseJsonCol<{ type?: string }>(r.checkpoint_state, {});
              return cp?.type !== 'concurrency_queue';
            }).length;
            if (activeCount >= maxConcurrent) return; // still at capacity
          }

          const ver = await db.get<{ graph_definition: unknown }>(
            'SELECT graph_definition FROM workflow_versions WHERE id = ? AND workspace_id = ?',
            row.workflow_version_id,
            row.workspace_id
          );
          if (!ver) return;
          const graph = parseJsonCol<WorkflowGraph>(ver.graph_definition, { nodes: [], edges: [] });
          await runWorkflowExecution(db, {
            executionId: row.id,
            workspaceId: row.workspace_id,
            workflowId: row.workflow_id,
            workflowVersionId: row.workflow_version_id,
            graph,
            triggerType: String(row.trigger_type),
            triggerData: parseJsonCol<unknown>(row.trigger_data, {}),
            timezone: row.timezone,
          });
          queuedStarted++;
        });
      } catch (err) {
        pushError(`start queued execution ${row.id}`, err);
      }
    }
  } catch (err) {
    pushError('start queued executions', err);
  }

  // 4. Connection auto-tests (every 10th minute, F14).
  if (referenceNow.getUTCMinutes() % CONNECTION_TEST_MINUTE_MODULO === 0) {
    try {
      let dueConnections: Array<{
        id: string;
        workspace_id: string;
        provider: string;
        connection_name: string;
        encrypted_credentials: string;
        owner_user_id: string;
      }>;
      if (isPostgresMode()) {
        // public.get_auto_test_connections returns connection_id /
        // encrypted_credentials / provider columns (0002 migration) —
        // normalized here into the row shape this pass works with.
        const rows = await callPgFunction<Record<string, unknown>>(
          'public.get_auto_test_connections',
          [referenceNow.toISOString()]
        );
        dueConnections = rows.map((r) => ({
          id: String(r.connection_id ?? r.id ?? ''),
          workspace_id: String(r.workspace_id ?? ''),
          provider: String(r.provider ?? ''),
          connection_name: String(r.connection_name ?? `${r.provider ?? 'connection'} connection`),
          encrypted_credentials: String(r.encrypted_credentials ?? ''),
          owner_user_id: String(r.owner_user_id ?? ''),
        }));
      } else {
        dueConnections = await withSystem((db) =>
          db.all(
            `SELECT c.id, c.workspace_id, c.provider, c.connection_name, c.encrypted_credentials, w.owner_user_id
             FROM connections c
             JOIN workspaces w ON w.id = c.workspace_id
             WHERE c.auto_test_enabled = TRUE AND w.paused = FALSE`
          )
        );
      }

      for (const conn of dueConnections) {
        try {
          await withUser(conn.owner_user_id, async (db) => {
            const startMs = Date.now();
            let creds: Record<string, unknown> = {};
            try {
              creds = decryptCredentialPayload(String(conn.encrypted_credentials));
            } catch {
              creds = {};
            }
            const result = await testConnectionCredentials(String(conn.provider), creds);
            const latencyMs = Date.now() - startMs;

            // Derive the consecutive-failure count BEFORE recording this run.
            const recent = await db.all<{ success: number | boolean }>(
              'SELECT success FROM connection_test_history WHERE connection_id = ? ORDER BY tested_at DESC, id DESC LIMIT ?',
              conn.id,
              CONNECTION_FAILURE_THRESHOLD - 1
            );
            let priorConsecutiveFailures = 0;
            for (const r of recent) {
              if (r.success === 1 || r.success === true) break;
              priorConsecutiveFailures++;
            }

            await db.run(
              'INSERT INTO connection_test_history (id, connection_id, workspace_id, success, error, latency_ms, tested_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
              newId(),
              conn.id,
              conn.workspace_id,
              result.ok,
              result.ok ? null : result.message,
              latencyMs,
              nowIso()
            );

            if (result.ok) {
              await db.run(
                'UPDATE connections SET last_tested_at = ?, last_error = NULL, updated_at = ? WHERE id = ? AND workspace_id = ?',
                nowIso(),
                nowIso(),
                conn.id,
                conn.workspace_id
              );
              if (priorConsecutiveFailures > 0) {
                // First success after failures — restore health.
                await db.run(
                  "UPDATE connections SET connection_status = 'connected', updated_at = ? WHERE id = ? AND workspace_id = ?",
                  nowIso(),
                  conn.id,
                  conn.workspace_id
                );
              }
            } else {
              await db.run(
                'UPDATE connections SET last_tested_at = ?, last_error = ?, updated_at = ? WHERE id = ? AND workspace_id = ?',
                nowIso(),
                result.message,
                nowIso(),
                conn.id,
                conn.workspace_id
              );
              if (priorConsecutiveFailures + 1 >= CONNECTION_FAILURE_THRESHOLD) {
                await db.run(
                  "UPDATE connections SET connection_status = 'error', updated_at = ? WHERE id = ? AND workspace_id = ?",
                  nowIso(),
                  conn.id,
                  conn.workspace_id
                );
                try {
                  await createInAppNotification(
                    db,
                    conn.workspace_id,
                    'connection_error',
                    `Connection failing: ${conn.connection_name}`,
                    `Auto-test failed ${priorConsecutiveFailures + 1} times in a row: ${result.message}`,
                    '#/connections'
                  );
                } catch {
                  // in_app_notifications table not present on legacy schemas.
                }
              }
            }
            connectionsTested++;
          });
        } catch (err) {
          pushError(`auto-test connection ${conn.id}`, err);
        }
      }
    } catch (err) {
      pushError('connection auto-tests', err);
    }
  }

  // 5. Retention purge (F20) — old executions, expired files, trashed workflows.
  try {
    const workspaces = await withSystem((db) =>
      db.all<{ id: string; owner_user_id: string; default_retention_days: number | string }>(
        'SELECT id, owner_user_id, default_retention_days FROM workspaces'
      )
    );
    const trashCutoff = new Date(
      referenceNow.getTime() - TRASH_AUTO_PURGE_DAYS * 86_400_000
    ).toISOString();
    for (const ws of workspaces) {
      try {
        await withUser(ws.owner_user_id, async (db) => {
          const retentionDays = Math.max(1, Number(ws.default_retention_days) || 30);
          const executionCutoff = new Date(
            referenceNow.getTime() - retentionDays * 86_400_000
          ).toISOString();
          // Never purge running/waiting executions.
          const r1 = await db.run(
            "DELETE FROM executions WHERE workspace_id = ? AND created_at < ? AND status NOT IN ('running', 'waiting')",
            ws.id,
            executionCutoff
          );
          purged += r1.changes;
          const r2 = await db.run(
            'DELETE FROM workspace_files WHERE workspace_id = ? AND retention_expires_at IS NOT NULL AND retention_expires_at < ?',
            ws.id,
            referenceNow.toISOString()
          );
          purged += r2.changes;
          // Hard delete trashed workflows (F08 auto-purge); FKs cascade.
          const r3 = await db.run(
            'DELETE FROM workflows WHERE workspace_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?',
            ws.id,
            trashCutoff
          );
          purged += r3.changes;
        });
      } catch (err) {
        pushError(`retention purge workspace ${ws.id}`, err);
      }
    }
  } catch (err) {
    pushError('retention purge', err);
  }

  // 6. Record the run (F17).
  const durationMs = Date.now() - startedMs;
  try {
    if (isPostgresMode()) {
      await callPgFunction('public.record_scheduler_run', [
        claimed,
        dispatched,
        resumed,
        queuedStarted,
        connectionsTested,
        purged,
        durationMs,
        errors.join('; '),
      ]);
    } else {
      await withSystem((db) =>
        db.run(
          'INSERT INTO scheduler_runs (id, ran_at, claimed, dispatched, resumed, queued_started, connections_tested, purged, duration_ms, errors) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          newId(),
          nowIso(),
          claimed,
          dispatched,
          resumed,
          queuedStarted,
          connectionsTested,
          purged,
          durationMs,
          errors.join('; ')
        )
      );
    }
  } catch (err) {
    console.warn(
      `[scheduler] failed to record scheduler run: ${err instanceof Error ? err.message : err}`
    );
  }

  return {
    claimed,
    dispatched,
    resumed,
    queuedStarted,
    connectionsTested,
    purged,
    durationMs,
    errors: errors.join('; '),
  };
}
