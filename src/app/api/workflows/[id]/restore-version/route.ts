import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { withAuth, fail, json } from '@/server/http';
import { withUser, parseJsonCol, dbBool } from '@/server/db';
import type { DbRow } from '@/server/db';
import { serializeVersionRow, syncWorkflowTriggers } from '@/server/api-helpers';
import { newId, nowIso, writeAuditLog } from '@/server/db/store';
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

const restoreSchema = z.object({ versionId: z.string().min(1).max(120) });

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const wf = await db.get<DbRow>('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?', id, wsId);
      if (!wf) return fail(404, 'Workflow not found.');

      const rawBody = await readJsonBody<unknown>(request);
      if (rawBody === null) return fail(400, 'Invalid request body.');
      const parsed = restoreSchema.safeParse(rawBody);
      if (!parsed.success) return fail(400, 'Valid versionId is required.');

      const ver = await db.get<
        DbRow & {
          graph_definition: WorkflowGraph | string | null;
          validation_result: Record<string, unknown> | string | null;
        }
      >(
        'SELECT * FROM workflow_versions WHERE id = ? AND workflow_id = ? AND workspace_id = ?',
        parsed.data.versionId,
        id,
        wsId
      );
      if (!ver) return fail(404, 'Version not found.');

      const maxRow = await db.get<{ max_v: number | string | null }>(
        'SELECT MAX(version_number) AS max_v FROM workflow_versions WHERE workflow_id = ?',
        id
      );
      const nextVerNum = Number(maxRow?.max_v || 0) + 1;
      const newVerId = newId();
      const now = nowIso();
      const restoredGraph = parseJsonCol<WorkflowGraph>(ver.graph_definition, { nodes: [], edges: [] });
      const validationResult = parseJsonCol<Record<string, unknown>>(ver.validation_result, {});

      await db.run(
        `INSERT INTO workflow_versions (id, workflow_id, workspace_id, version_number, graph_definition, validation_result, snapshot_label, created_at)
         VALUES (?, ?, ?, ?, ?, ?, '', ?)`,
        newVerId,
        id,
        wsId,
        nextVerNum,
        JSON.stringify(restoredGraph),
        JSON.stringify(validationResult),
        now
      );
      await db.run(
        'UPDATE workflows SET current_draft_version_id = ?, updated_at = ? WHERE id = ? AND workspace_id = ?',
        newVerId,
        now,
        id,
        wsId
      );

      await syncWorkflowTriggers(db, wsId, id, newVerId, restoredGraph, String(wf.status) === 'active');
      await writeAuditLog(db, wsId, auth.userId, 'workflow.version_restored', 'workflow', id, {
        from_version_id: ver.id,
        from_version_number: ver.version_number,
        new_version_id: newVerId,
        new_version_number: nextVerNum,
      });

      const versions = await db.all<DbRow>(
        'SELECT * FROM workflow_versions WHERE workflow_id = ? AND workspace_id = ? ORDER BY version_number DESC',
        id,
        wsId
      );
      const syncedHook = await db.get<{ public_identifier: string; enabled: number | boolean }>(
        'SELECT public_identifier, enabled FROM webhook_endpoints WHERE workflow_id = ? AND workspace_id = ?',
        id,
        wsId
      );

      return json({
        ok: true,
        restoredVersionId: newVerId,
        restoredVersionNumber: nextVerNum,
        restoredGraph,
        validation: validationResult,
        versions: versions.map(serializeVersionRow),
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
