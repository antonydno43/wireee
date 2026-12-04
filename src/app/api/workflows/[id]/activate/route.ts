import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { withAuth, fail, json } from '@/server/http';
import { withUser, parseJsonCol, dbBool } from '@/server/db';
import type { DbRow } from '@/server/db';
import { syncWorkflowTriggers } from '@/server/api-helpers';
import { nowIso } from '@/server/db/store';
import { validateWorkflowGraph } from '@/core/graph-validator';
import type { WorkflowGraph } from '@/core/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const wf = await db.get<DbRow>('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?', id, wsId);
      if (!wf) return fail(404, 'Workflow not found.');

      const targetVerId = String(wf.current_draft_version_id || wf.published_version_id || '');
      const ver = await db.get<DbRow & { graph_definition: WorkflowGraph | string | null }>(
        'SELECT * FROM workflow_versions WHERE id = ? AND workflow_id = ?',
        targetVerId,
        String(wf.id)
      );
      if (!ver) return fail(400, 'Workflow version missing.');

      const graph = parseJsonCol<WorkflowGraph>(ver.graph_definition, { nodes: [], edges: [] });
      const connRows = await db.all<{ id: string }>('SELECT id FROM connections WHERE workspace_id = ?', wsId);
      const validation = validateWorkflowGraph(graph, {
        availableConnectionIds: new Set(connRows.map((c) => c.id)),
      });
      if (!validation.valid) {
        return NextResponse.json(
          { error: 'Fix validation errors before activating.', validation },
          { status: 422 }
        );
      }

      const now = nowIso();
      await db.run(
        'UPDATE workflow_versions SET published_at = COALESCE(published_at, ?), validation_result = ? WHERE id = ?',
        now,
        JSON.stringify(validation),
        String(ver.id)
      );
      await db.run(
        "UPDATE workflows SET status = 'active', published_version_id = ?, updated_at = ? WHERE id = ?",
        String(ver.id),
        now,
        String(wf.id)
      );
      await syncWorkflowTriggers(db, wsId, String(wf.id), String(ver.id), graph, true);
      const syncedHook = await db.get<{ public_identifier: string; enabled: number | boolean }>(
        'SELECT public_identifier, enabled FROM webhook_endpoints WHERE workflow_id = ? AND workspace_id = ?',
        String(wf.id),
        wsId
      );

      return json({
        ok: true,
        status: 'active',
        published_version_id: ver.id,
        webhook: syncedHook
          ? {
              public_identifier: syncedHook.public_identifier,
              enabled: dbBool(syncedHook.enabled),
              path: `/api/webhooks/${syncedHook.public_identifier}`,
            }
          : null,
      });
    })
  );
}
