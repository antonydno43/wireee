import { CronExpressionParser } from 'cron-parser';
import type { DatabaseSync } from 'node:sqlite';
import { newId, nowIso } from '../db/store';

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
}

export function claimDueSchedules(db: DatabaseSync, referenceNow = new Date()): ClaimedSchedule[] {
  const nowIsoStr = referenceNow.toISOString();
  const dueRows = db
    .prepare(
      `SELECT s.id, s.workspace_id, s.workflow_id, s.workflow_version_id, s.cron_expression, s.timezone, s.next_run_at, s.start_date, s.end_date
       FROM schedules s
       JOIN workflows w ON w.id = s.workflow_id
       WHERE s.enabled = 1
         AND w.status = 'active'
         AND s.next_run_at IS NOT NULL
         AND s.next_run_at <= ?
       ORDER BY s.next_run_at ASC
       LIMIT ?`
    )
    .all(nowIsoStr, MAX_CLAIMS_PER_PASS) as Array<{
    id: string;
    workspace_id: string;
    workflow_id: string;
    workflow_version_id: string;
    cron_expression: string;
    timezone: string;
    next_run_at: string;
    start_date: string | null;
    end_date: string | null;
  }>;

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

      claimed.push({
        scheduleId: row.id,
        workspaceId: row.workspace_id,
        workflowId: row.workflow_id,
        workflowVersionId: row.workflow_version_id,
        cronExpression: row.cron_expression,
        timezone: row.timezone,
        scheduledSlotIso: row.next_run_at,
      });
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
