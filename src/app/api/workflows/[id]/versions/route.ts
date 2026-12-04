import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { withAuth, fail, json } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';
import type { DbRow } from '@/server/db';
import { serializeVersionRow, syncWorkflowTriggers } from '@/server/api-helpers';
import { newId, nowIso, writeAuditLog } from '@/server/db/store';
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

const snapshotSchema = z.object({
  label: z.string().max(100).optional(),
  graph: z.any().optional(),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const wf = await db.get<DbRow>('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?', id, wsId);
      if (!wf) return fail(404, 'Workflow not found.');

      const rawBody = await readJsonBody<unknown>(request);
      if (rawBody === null) return fail(400, 'Invalid request body.');
      const parsed = snapshotSchema.safeParse(rawBody);
      if (!parsed.success) {
        return fail(400, parsed.error.issues[0]?.message || 'Invalid snapshot request.');
      }

      const draftRow = await db.get<
        DbRow & {
          published_at: string | null;
          snapshot_label: string | null;
          version_number: number | string;
          graph_definition: WorkflowGraph | string | null;
        }
      >(
        'SELECT * FROM workflow_versions WHERE id = ? AND workflow_id = ? AND workspace_id = ?',
        String(wf.current_draft_version_id || ''),
        String(wf.id),
        wsId
      );

      let targetGraph: WorkflowGraph;
      const bodyGraph = parsed.data.graph as WorkflowGraph | undefined;
      if (bodyGraph && Array.isArray(bodyGraph.nodes) && Array.isArray(bodyGraph.edges)) {
        targetGraph = bodyGraph;
      } else if (draftRow) {
        targetGraph = parseJsonCol<WorkflowGraph>(draftRow.graph_definition, { nodes: [], edges: [] });
      } else {
        targetGraph = { nodes: [], edges: [] };
      }

      const connRows = await db.all<{ id: string }>('SELECT id FROM connections WHERE workspace_id = ?', wsId);
      const validation = validateWorkflowGraph(targetGraph, {
        availableConnectionIds: new Set(connRows.map((c) => c.id)),
      });

      const now = nowIso();
      const rawLabel = (parsed.data.label || '').trim();
      let savedVersionId = '';

      if (draftRow && !draftRow.published_at && !String(draftRow.snapshot_label || '').trim()) {
        const verNum = Number(draftRow.version_number || 1);
        const snapshotLabel = rawLabel || `Snapshot v${verNum}`;
        savedVersionId = String(draftRow.id);
        await db.run(
          'UPDATE workflow_versions SET graph_definition = ?, validation_result = ?, snapshot_label = ?, created_at = ? WHERE id = ? AND workspace_id = ?',
          JSON.stringify(targetGraph),
          JSON.stringify(validation),
          snapshotLabel,
          now,
          savedVersionId,
          wsId
        );
        await db.run('UPDATE workflows SET updated_at = ? WHERE id = ? AND workspace_id = ?', now, String(wf.id), wsId);
      } else {
        const maxRow = await db.get<{ max_v: number | string | null }>(
          'SELECT MAX(version_number) AS max_v FROM workflow_versions WHERE workflow_id = ?',
          String(wf.id)
        );
        const nextVerNum = Number(maxRow?.max_v || 0) + 1;
        const snapshotLabel = rawLabel || `Snapshot v${nextVerNum}`;
        savedVersionId = newId();
        await db.run(
          `INSERT INTO workflow_versions (id, workflow_id, workspace_id, version_number, graph_definition, validation_result, snapshot_label, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          savedVersionId,
          String(wf.id),
          wsId,
          nextVerNum,
          JSON.stringify(targetGraph),
          JSON.stringify(validation),
          snapshotLabel,
          now
        );
        await db.run(
          'UPDATE workflows SET current_draft_version_id = ?, updated_at = ? WHERE id = ? AND workspace_id = ?',
          savedVersionId,
          now,
          String(wf.id),
          wsId
        );
      }

      await syncWorkflowTriggers(db, wsId, String(wf.id), savedVersionId, targetGraph, String(wf.status) === 'active');
      await writeAuditLog(db, wsId, auth.userId, 'workflow.snapshot_created', 'workflow', String(wf.id), {
        version_id: savedVersionId,
        label: rawLabel || undefined,
      });

      const versions = await db.all<DbRow>(
        'SELECT * FROM workflow_versions WHERE workflow_id = ? AND workspace_id = ? ORDER BY version_number DESC',
        String(wf.id),
        wsId
      );
      const serialized = versions.map(serializeVersionRow);
      const createdVersion = serialized.find((v) => v.id === savedVersionId) || serialized[0];

      return json(
        {
          version: createdVersion,
          current_draft_version_id: savedVersionId,
          versions: serialized,
        },
        201
      );
    })
  );
}
