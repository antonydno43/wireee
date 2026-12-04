import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type ExecutionListRow = {
  id: string;
  workflow_id: string;
  workflow_name: string;
  workflow_version_id: string;
  trigger_type: string;
  status: string;
  started_at: string | null;
  finished_at: string | null;
  duration_ms: number | null;
  error: Record<string, unknown> | string | null;
  created_at: string;
  step_count: number | string | bigint;
  failed_node: string | null;
};

/**
 * E1 — executions list with server-side pagination + filters.
 *
 *   GET /api/executions?page=1&pageSize=50&status=&workflow_id=&search=
 *
 * (The legacy `workflowId` param keeps working.) Response keeps the previous
 * `executions` shape and adds `page`, `page_size`, `total` and per-status
 * `status_counts` for the workspace.
 */
export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const searchParams = new URL(request.url).searchParams;

      const page = Math.max(Number(searchParams.get('page') || 1) || 1, 1);
      const pageSize = Math.min(Math.max(Number(searchParams.get('pageSize') || 50) || 50, 1), 200);
      const status = (searchParams.get('status') || '').trim();
      // E1 uses workflow_id; the legacy client used workflowId — accept both.
      const workflowId = (
        searchParams.get('workflow_id') ||
        searchParams.get('workflowId') ||
        ''
      ).trim();
      const search = (searchParams.get('search') || '').trim();

      const conditions: string[] = ['e.workspace_id = ?'];
      const filterParams: unknown[] = [wsId];

      if (status && status !== 'all') {
        conditions.push('e.status = ?');
        filterParams.push(status);
      }
      if (workflowId) {
        conditions.push('e.workflow_id = ?');
        filterParams.push(workflowId);
      }
      if (search) {
        const escaped = search.replace(/[\\%_]/g, '\\$&');
        const likePattern = `%${escaped}%`;
        conditions.push(
          "(w.name LIKE ? ESCAPE '\\' OR CAST(e.id AS TEXT) LIKE ? ESCAPE '\\' OR e.status LIKE ? ESCAPE '\\' OR e.trigger_type LIKE ? ESCAPE '\\')"
        );
        filterParams.push(likePattern, likePattern, likePattern, likePattern);
      }
      const whereSql = conditions.join(' AND ');

      const totalRow = await db.get<{ cnt: number | string | bigint }>(
        `SELECT COUNT(*) AS cnt
         FROM executions e
         JOIN workflows w ON w.id = e.workflow_id
         WHERE ${whereSql}`,
        ...filterParams
      );

      const rows = await db.all<ExecutionListRow>(
        `SELECT e.id, e.workflow_id, w.name AS workflow_name, e.workflow_version_id, e.trigger_type, e.status, e.started_at, e.finished_at, e.duration_ms, e.error, e.created_at,
                (SELECT COUNT(*) FROM execution_steps s WHERE s.execution_id = e.id) AS step_count,
                (SELECT s.node_label FROM execution_steps s WHERE s.execution_id = e.id AND s.status = 'failed' LIMIT 1) AS failed_node
         FROM executions e
         JOIN workflows w ON w.id = e.workflow_id
         WHERE ${whereSql}
         ORDER BY e.created_at DESC
         LIMIT ? OFFSET ?`,
        ...filterParams,
        pageSize,
        (page - 1) * pageSize
      );

      const statusCountRows = await db.all<{ status: string; cnt: number | string | bigint }>(
        `SELECT status, COUNT(*) AS cnt FROM executions WHERE workspace_id = ? GROUP BY status`,
        wsId
      );
      const statusCounts: Record<string, number> = {};
      for (const row of statusCountRows) {
        statusCounts[row.status] = Number(row.cnt || 0);
      }

      return json({
        executions: rows.map((r) => ({
          ...r,
          step_count: Number(r.step_count || 0),
          error: r.error ? parseJsonCol<Record<string, unknown> | null>(r.error, null) : null,
        })),
        page,
        page_size: pageSize,
        total: Number(totalRow?.cnt || 0),
        status_counts: statusCounts,
      });
    })
  );
}
