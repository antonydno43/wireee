import type { NextRequest } from 'next/server';
import { fail, json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { writeAuditLog } from '@/server/db/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * F08 — POST /api/workflows/[id]/purge — HARD delete (irreversible).
 *
 * Runs under the owner identity; a single DELETE cascades through every FK
 * (workflow_versions, schedules, webhook_endpoints, execution_gates and
 * executions are all ON DELETE CASCADE in both the SQLite and Postgres
 * schemas), so the purge is one statement plus the counts for the response.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wf = await db.get<{ id: string; name: string }>(
        'SELECT id, name FROM workflows WHERE id = ? AND workspace_id = ?',
        id,
        auth.workspaceId
      );
      if (!wf) return fail(404, 'Workflow not found.');

      const counts = await db.get<{ executions: number | string | bigint | null }>(
        'SELECT COUNT(*) AS executions FROM executions WHERE workflow_id = ? AND workspace_id = ?',
        wf.id,
        auth.workspaceId
      );

      await db.run('DELETE FROM workflows WHERE id = ? AND workspace_id = ?', wf.id, auth.workspaceId);

      await writeAuditLog(db, auth.workspaceId, auth.userId, 'workflow.purged', 'workflow', wf.id, {
        name: wf.name,
        executions_deleted: Number(counts?.executions || 0),
      });

      return json({ ok: true, deleted_executions: Number(counts?.executions || 0) });
    })
  );
}
