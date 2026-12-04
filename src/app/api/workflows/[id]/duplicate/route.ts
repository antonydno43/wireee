import type { NextRequest } from 'next/server';
import { withAuth, fail, json } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';
import type { DbRow } from '@/server/db';
import { syncWorkflowTriggers } from '@/server/api-helpers';
import { newId, nowIso } from '@/server/db/store';
import { normalizeWorkflowTags } from '@/core/workflow-filters';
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

      const ver = await db.get<
        DbRow & {
          graph_definition: WorkflowGraph | string | null;
          validation_result: Record<string, unknown> | string | null;
        }
      >('SELECT * FROM workflow_versions WHERE id = ?', String(wf.current_draft_version_id || ''));

      const newWfId = newId();
      const newVerId = newId();
      const now = nowIso();
      const copiedTags = normalizeWorkflowTags(wf.tags);
      await db.run(
        `INSERT INTO workflows (id, workspace_id, folder_id, name, description, status, is_favorite, tags, current_draft_version_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'draft', FALSE, ?, ?, ?, ?)`,
        newWfId,
        wsId,
        (wf.folder_id as string | null) ?? null,
        `${String(wf.name)} (Copy)`,
        String(wf.description || ''),
        JSON.stringify(copiedTags),
        newVerId,
        now,
        now
      );
      const copiedGraph = ver
        ? parseJsonCol<WorkflowGraph>(ver.graph_definition, { nodes: [], edges: [] })
        : { nodes: [], edges: [] };
      const copiedValidation = ver
        ? parseJsonCol<Record<string, unknown>>(ver.validation_result, {
            valid: true,
            errors: [],
            warnings: [],
          })
        : { valid: true, errors: [], warnings: [] };
      await db.run(
        `INSERT INTO workflow_versions (id, workflow_id, workspace_id, version_number, graph_definition, validation_result, snapshot_label, created_at)
         VALUES (?, ?, ?, 1, ?, ?, '', ?)`,
        newVerId,
        newWfId,
        wsId,
        JSON.stringify(copiedGraph),
        JSON.stringify(copiedValidation),
        now
      );
      // Mirror bulk-duplicate behaviour: provision triggers (schedules/webhook endpoint)
      // for the copy. They stay disabled until the copy is activated.
      await syncWorkflowTriggers(db, wsId, newWfId, newVerId, copiedGraph, false);
      return json({ id: newWfId }, 201);
    })
  );
}
