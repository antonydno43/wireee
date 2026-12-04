import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser, dbBool } from '@/server/db';
import { normalizeWorkflowTags } from '@/core/workflow-filters';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * F08 — GET /api/workflows/trash/list — soft-deleted workflows.
 * (Static `trash` segment wins over the sibling [id] route.)
 */
export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const rows = await db.all<Record<string, unknown>>(
        `SELECT w.*,
                (SELECT COUNT(*) FROM executions e WHERE e.workflow_id = w.id) AS execution_count
         FROM workflows w
         WHERE w.workspace_id = ? AND w.deleted_at IS NOT NULL
         ORDER BY w.deleted_at DESC`,
        auth.workspaceId
      );

      return json({
        workflows: rows.map((r) => ({
          id: r.id,
          workspace_id: r.workspace_id,
          folder_id: r.folder_id,
          name: r.name,
          description: r.description,
          status: r.status,
          is_favorite: dbBool(r.is_favorite),
          tags: normalizeWorkflowTags(r.tags),
          current_draft_version_id: r.current_draft_version_id,
          published_version_id: r.published_version_id,
          created_at: r.created_at,
          updated_at: r.updated_at,
          deleted_at: r.deleted_at,
          execution_count: Number(r.execution_count || 0),
        })),
      });
    })
  );
}
