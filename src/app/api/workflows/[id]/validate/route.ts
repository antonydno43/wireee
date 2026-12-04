import type { NextRequest } from 'next/server';
import { withAuth, fail, json } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';
import type { DbRow } from '@/server/db';
import { validateWorkflowGraph } from '@/core/graph-validator';
import type { WorkflowGraph } from '@/core/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Read the JSON request body; an empty body parses as `{}` (Express parity). */
async function readJsonBody<T>(request: NextRequest): Promise<T | null> {
  try {
    const raw = await request.text();
    if (!raw.trim()) return {} as T;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const wf = await db.get<DbRow>('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?', id, wsId);
      if (!wf) return fail(404, 'Workflow not found.');

      const rawBody = await readJsonBody<{ graph?: WorkflowGraph } | null>(request);
      if (rawBody === null) return fail(400, 'Invalid request body.');
      const graph = rawBody?.graph;
      let targetGraph = graph;
      if (!targetGraph) {
        const ver = await db.get<{ graph_definition: WorkflowGraph | string | null }>(
          'SELECT graph_definition FROM workflow_versions WHERE id = ?',
          String(wf.current_draft_version_id || '')
        );
        targetGraph = ver
          ? parseJsonCol<WorkflowGraph>(ver.graph_definition, { nodes: [], edges: [] })
          : { nodes: [], edges: [] };
      }

      const connRows = await db.all<{ id: string }>('SELECT id FROM connections WHERE workspace_id = ?', wsId);
      const validation = validateWorkflowGraph(targetGraph, {
        availableConnectionIds: new Set(connRows.map((c) => c.id)),
      });
      return json(validation);
    })
  );
}
