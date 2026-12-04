import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * F03 — approval gates of the caller's workspace
 * (GET /api/gates?status=pending), joined with the workflow name and the
 * parked execution's status.
 */
export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const status = new URL(request.url).searchParams.get('status') || 'pending';

      const baseSql = `
        SELECT g.id, g.workspace_id, g.execution_id, g.node_id, g.status, g.approver_email, g.note,
               g.decided_at, g.created_at, w.name AS workflow_name, e.status AS execution_status
        FROM execution_gates g
        JOIN executions e ON e.id = g.execution_id
        JOIN workflows w ON w.id = e.workflow_id
        WHERE g.workspace_id = ?`;

      const rows =
        status === 'all'
          ? await db.all<Record<string, unknown>>(`${baseSql} ORDER BY g.created_at DESC`, wsId)
          : await db.all<Record<string, unknown>>(
              `${baseSql} AND g.status = ? ORDER BY g.created_at DESC`,
              wsId,
              status
            );

      return json({ gates: rows });
    })
  );
}
