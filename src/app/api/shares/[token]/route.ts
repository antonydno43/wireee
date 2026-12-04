import type { NextRequest } from 'next/server';
import { fail, json } from '@/server/http';
import { withUser, parseJsonCol, dbBool } from '@/server/db';
import { getPublicShare } from '@/server/db/rpc';
import type { WorkflowGraph } from '@/core/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * F01 — PUBLIC share link view (GET /api/shares/[token], no auth).
 *
 * The share token is a public identifier (like webhook public_identifier). In
 * Postgres mode the lookup goes through the SECURITY DEFINER
 * public.get_public_share (revoked shares / soft-deleted workflows never
 * resolve); in SQLite mode the direct join applies the same conditions.
 * Execution stats are computed only when allow_execution_stats is set, under
 * the workspace owner's identity.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!token) return fail(404, 'Share link not found or revoked.');

  const share = await getPublicShare(token);
  if (!share) {
    return fail(404, 'Share link not found or revoked.');
  }

  const graph = parseJsonCol<WorkflowGraph>(share.graph_definition, { nodes: [], edges: [] });

  let stats: { total: number; succeeded: number; failed: number } | null = null;
  if (dbBool(share.allow_execution_stats) && share.owner_user_id) {
    stats = await withUser(String(share.owner_user_id), async (db) => {
      const row = await db.get<{
        total: number | string | null;
        succeeded: number | string | null;
        failed: number | string | null;
      }>(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
                SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM executions
         WHERE workflow_id = ? AND workflow_version_id = ?`,
        share.workflow_id,
        share.version_id
      );
      return {
        total: Number(row?.total || 0),
        succeeded: Number(row?.succeeded || 0),
        failed: Number(row?.failed || 0),
      };
    });
  }

  return json({
    share: {
      token: share.token,
      workflow_name: share.workflow_name,
      description: share.description,
      created_at: share.created_at,
      allow_execution_stats: dbBool(share.allow_execution_stats),
    },
    graph,
    stats,
  });
}
