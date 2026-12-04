import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withSystem, withUser } from '@/server/db';
import { requireWorkspaceRole } from '@/server/api-guards';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CRON_HINT =
  'POST /api/internal/scheduler/dispatch every minute via cronjob.org with Bearer CRON_SECRET';

/**
 * F17 — GET /api/scheduler/status (auth + admin role).
 *
 * Workspace stats (due schedules, waiting/queued executions) are read under
 * the caller's identity; the global scheduler_runs table carries NO RLS
 * policies in Postgres mode (system-written only by the
 * record_scheduler_run definer), so the run history is read via a system
 * scope. NOTE: under Postgres RLS the system scope still sees zero
 * scheduler_runs rows (deny-by-default by design) — the run table is only
 * readable in SQLite mode until a read definer exists; the live stats above
 * stay accurate in both modes.
 */
export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) => {
    // System scope must be opened BEFORE the user scope (withSystem reuses
    // the active user scope otherwise).
    const runs = await withSystem((db) =>
      db.all<Record<string, unknown>>(
        'SELECT id, ran_at, claimed, dispatched, resumed, queued_started, connections_tested, purged, duration_ms, errors FROM scheduler_runs ORDER BY ran_at DESC LIMIT 20'
      )
    );

    return withUser(auth.userId, async (db) => {
      const guard = await requireWorkspaceRole(auth, db, 'admin');
      if (guard) return guard;

      const wsId = auth.workspaceId;
      const nowIso = new Date().toISOString();

      const dueRow = await db.get<{ cnt: number | string | bigint }>(
        `SELECT COUNT(*) AS cnt
         FROM schedules
         WHERE workspace_id = ? AND enabled = TRUE AND next_run_at IS NOT NULL AND next_run_at <= ?`,
        wsId,
        nowIso
      );
      const waitingRow = await db.get<{ cnt: number | string | bigint }>(
        `SELECT COUNT(*) AS cnt
         FROM executions
         WHERE workspace_id = ? AND status = 'waiting' AND resume_at IS NOT NULL AND resume_at <= ?`,
        wsId,
        nowIso
      );
      const queuedRow = await db.get<{ cnt: number | string | bigint }>(
        `SELECT COUNT(*) AS cnt FROM executions WHERE workspace_id = ? AND status = 'queued'`,
        wsId
      );

      return json({
        runs: runs.map((r) => ({
          id: r.id,
          ran_at: r.ran_at,
          claimed: Number(r.claimed || 0),
          dispatched: Number(r.dispatched || 0),
          resumed: Number(r.resumed || 0),
          queued_started: Number(r.queued_started || 0),
          connections_tested: Number(r.connections_tested || 0),
          purged: Number(r.purged || 0),
          duration_ms: Number(r.duration_ms || 0),
          errors: String(r.errors || ''),
        })),
        stats: {
          due_now: Number(dueRow?.cnt || 0),
          waiting_now: Number(waitingRow?.cnt || 0),
          queued_now: Number(queuedRow?.cnt || 0),
          last_run: runs[0]
            ? {
                id: runs[0].id,
                ran_at: runs[0].ran_at,
                claimed: Number(runs[0].claimed || 0),
                dispatched: Number(runs[0].dispatched || 0),
                resumed: Number(runs[0].resumed || 0),
                queued_started: Number(runs[0].queued_started || 0),
                connections_tested: Number(runs[0].connections_tested || 0),
                purged: Number(runs[0].purged || 0),
                duration_ms: Number(runs[0].duration_ms || 0),
                errors: String(runs[0].errors || ''),
              }
            : null,
        },
        cron_hint: CRON_HINT,
      });
    });
  });
}
