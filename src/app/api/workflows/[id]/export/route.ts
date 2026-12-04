import type { NextRequest } from 'next/server';
import { withAuth, fail, json } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';
import type { DbRow } from '@/server/db';
import { nowIso } from '@/server/db/store';
import { buildPortableWorkflowConfig } from '@/core/workflow-portability';
import type { WorkflowGraph } from '@/core/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const wf = await db.get<DbRow>('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?', id, wsId);
      if (!wf) return fail(404, 'Workflow not found.');

      const ver = await db.get<
        DbRow & { graph_definition: WorkflowGraph | string | null; version_number: number | string }
      >('SELECT * FROM workflow_versions WHERE id = ?', String(wf.current_draft_version_id || ''));
      const graph = ver
        ? parseJsonCol<WorkflowGraph>(ver.graph_definition, { nodes: [], edges: [] })
        : { nodes: [], edges: [] };

      const portable = buildPortableWorkflowConfig({
        name: String(wf.name || 'Untitled Workflow'),
        description: String(wf.description || ''),
        tags: wf.tags,
        versionNumber: Number(ver?.version_number || 1),
        graph,
        exportedAt: nowIso(),
      });

      return json(portable);
    })
  );
}
