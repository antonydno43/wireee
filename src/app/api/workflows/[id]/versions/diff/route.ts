import type { NextRequest } from 'next/server';
import { fail, json, withAuth } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';
import { diffWorkflowGraphs } from '@/server/workflows/graph-diff';
import type { WorkflowGraph } from '@/core/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * F12 — GET /api/workflows/[id]/versions/diff?a=<versionId>&b=<versionId>
 *
 * Loads both versions (same workflow + workspace), runs the pure graph diff
 * from server/workflows/graph-diff.ts and returns the structured result.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wf = await db.get<{ id: string }>(
        'SELECT id FROM workflows WHERE id = ? AND workspace_id = ?',
        id,
        auth.workspaceId
      );
      if (!wf) return fail(404, 'Workflow not found.');

      const searchParams = new URL(request.url).searchParams;
      const aId = searchParams.get('a') || '';
      const bId = searchParams.get('b') || '';
      if (!aId || !bId) {
        return fail(400, 'Both ?a= and ?b= version ids are required.');
      }
      if (aId === bId) {
        return fail(400, 'Cannot diff a version against itself.');
      }

      const rows = await db.all<{
        id: string;
        version_number: number | string;
        graph_definition: unknown;
        snapshot_label: string | null;
        created_at: string;
      }>(
        `SELECT id, version_number, graph_definition, snapshot_label, created_at
         FROM workflow_versions
         WHERE id IN (?, ?) AND workflow_id = ? AND workspace_id = ?`,
        aId,
        bId,
        wf.id,
        auth.workspaceId
      );

      const versionA = rows.find((r) => r.id === aId);
      const versionB = rows.find((r) => r.id === bId);
      if (!versionA || !versionB) {
        return fail(404, 'One or both versions were not found for this workflow.');
      }

      const diff = diffWorkflowGraphs(
        parseJsonCol<WorkflowGraph>(versionA.graph_definition, { nodes: [], edges: [] }),
        parseJsonCol<WorkflowGraph>(versionB.graph_definition, { nodes: [], edges: [] }),
        {
          id: versionA.id,
          version_number: Number(versionA.version_number),
          created_at: versionA.created_at,
          snapshot_label: String(versionA.snapshot_label || ''),
        },
        {
          id: versionB.id,
          version_number: Number(versionB.version_number),
          created_at: versionB.created_at,
          snapshot_label: String(versionB.snapshot_label || ''),
        }
      );

      return json(diff);
    })
  );
}
