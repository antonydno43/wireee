import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { withAuth, fail, json } from '@/server/http';
import { withUser, parseJsonCol, dbBool } from '@/server/db';
import type { DbRow } from '@/server/db';
import { serializeVersionRow, syncWorkflowTriggers } from '@/server/api-helpers';
import { newId, nowIso } from '@/server/db/store';
import { validateWorkflowGraph } from '@/core/graph-validator';
import { normalizeWorkflowTags } from '@/core/workflow-filters';
import type { ValidationResult, WorkflowGraph } from '@/core/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type WorkflowVersionRow = {
  id: string;
  workflow_id: string;
  version_number: number | string;
  graph_definition: WorkflowGraph | string | null;
  validation_result: Record<string, unknown> | string | null;
  snapshot_label: string | null;
  created_at: string;
  published_at: string | null;
};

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

const updateSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  description: z.string().max(500).optional(),
  folder_id: z.string().nullable().optional(),
  is_favorite: z.boolean().optional(),
  status: z.enum(['draft', 'active', 'inactive', 'archived']).optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
  graph: z.any().optional(),
  // F09 — per-workflow concurrency & queueing (NULL = unlimited).
  maxConcurrentRuns: z.number().int().min(1).nullable().optional(),
  overflowPolicy: z.enum(['queue', 'reject']).optional(),
});

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      // F08 — trashed workflows are as good as gone: 404.
      const wf = await db.get<DbRow>(
        'SELECT * FROM workflows WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL',
        id,
        wsId
      );
      if (!wf) return fail(404, 'Workflow not found.');

      const versions = await db.all<WorkflowVersionRow>(
        'SELECT * FROM workflow_versions WHERE workflow_id = ? AND workspace_id = ? ORDER BY version_number DESC',
        String(wf.id),
        wsId
      );
      const draftVersion =
        versions.find((v) => v.id === wf.current_draft_version_id) || versions[0];
      const publishedVersion = versions.find((v) => v.id === wf.published_version_id) || null;
      const webhook = await db.get<{ public_identifier: string; enabled: number | boolean }>(
        'SELECT public_identifier, enabled FROM webhook_endpoints WHERE workflow_id = ? AND workspace_id = ?',
        String(wf.id),
        wsId
      );

      return json({
        workflow: {
          ...wf,
          is_favorite: dbBool(wf.is_favorite),
          tags: normalizeWorkflowTags(wf.tags),
          max_concurrent_runs: wf.max_concurrent_runs !== undefined && wf.max_concurrent_runs !== null ? Number(wf.max_concurrent_runs) : null,
          overflow_policy: String(wf.overflow_policy || 'queue'),
          draft_graph: draftVersion
            ? parseJsonCol<WorkflowGraph>(draftVersion.graph_definition, { nodes: [], edges: [] })
            : { nodes: [], edges: [] },
          draft_version_number: draftVersion ? Number(draftVersion.version_number) : 1,
          published_version_number: publishedVersion ? Number(publishedVersion.version_number) : null,
        },
        versions: versions.map(serializeVersionRow),
        webhook: webhook
          ? {
              public_identifier: webhook.public_identifier,
              enabled: dbBool(webhook.enabled),
              path: `/api/webhooks/${webhook.public_identifier}`,
            }
          : null,
      });
    })
  );
}

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      // F08 — trashed workflows cannot be edited (404 like GET).
      const wf = await db.get<DbRow>(
        'SELECT * FROM workflows WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL',
        id,
        wsId
      );
      if (!wf) return fail(404, 'Workflow not found.');

      const rawBody = await readJsonBody<unknown>(request);
      if (rawBody === null) return fail(400, 'Invalid request body.');
      const parsed = updateSchema.safeParse(rawBody);
      if (!parsed.success) {
        return fail(400, parsed.error.issues[0]?.message || 'Invalid workflow update.');
      }
      const body = parsed.data;

      const now = nowIso();
      const nextName = body.name !== undefined ? body.name.trim() : String(wf.name);
      const nextDesc = body.description !== undefined ? body.description : String(wf.description);
      const nextFolder = body.folder_id !== undefined ? body.folder_id : ((wf.folder_id as string | null) ?? null);
      const nextFav = body.is_favorite !== undefined ? body.is_favorite : dbBool(wf.is_favorite);
      const nextStatus = body.status || String(wf.status);
      const nextTags =
        body.tags !== undefined ? normalizeWorkflowTags(body.tags) : normalizeWorkflowTags(wf.tags);
      const nextMaxConcurrentRuns =
        body.maxConcurrentRuns !== undefined
          ? body.maxConcurrentRuns
          : wf.max_concurrent_runs !== undefined && wf.max_concurrent_runs !== null
            ? Number(wf.max_concurrent_runs)
            : null;
      const nextOverflowPolicy = body.overflowPolicy || String(wf.overflow_policy || 'queue');

      await db.run(
        'UPDATE workflows SET name = ?, description = ?, folder_id = ?, is_favorite = ?, status = ?, tags = ?, max_concurrent_runs = ?, overflow_policy = ?, updated_at = ? WHERE id = ? AND workspace_id = ?',
        nextName,
        nextDesc,
        nextFolder,
        nextFav,
        nextStatus,
        JSON.stringify(nextTags),
        nextMaxConcurrentRuns,
        nextOverflowPolicy,
        now,
        String(wf.id),
        wsId
      );

      let validation: ValidationResult | null = null;
      let activeDraftVersionId = String(wf.current_draft_version_id || '');
      if (body.graph) {
        const graphPayload = body.graph as WorkflowGraph;
        const connRows = await db.all<{ id: string }>('SELECT id FROM connections WHERE workspace_id = ?', wsId);
        validation = validateWorkflowGraph(graphPayload, {
          availableConnectionIds: new Set(connRows.map((c) => c.id)),
        });

        const draftRow = await db.get<{ id: string; published_at: string | null; snapshot_label: string | null }>(
          'SELECT id, published_at, snapshot_label FROM workflow_versions WHERE id = ? AND workflow_id = ?',
          activeDraftVersionId,
          String(wf.id)
        );

        if (draftRow && !draftRow.published_at && !String(draftRow.snapshot_label || '').trim()) {
          await db.run(
            'UPDATE workflow_versions SET graph_definition = ?, validation_result = ? WHERE id = ?',
            JSON.stringify(graphPayload),
            JSON.stringify(validation),
            draftRow.id
          );
          await syncWorkflowTriggers(db, wsId, String(wf.id), draftRow.id, graphPayload, nextStatus === 'active');
        } else {
          // Current draft was published or frozen as a named snapshot; create a new unpublished draft version
          const maxRow = await db.get<{ max_v: number | string | null }>(
            'SELECT MAX(version_number) AS max_v FROM workflow_versions WHERE workflow_id = ?',
            String(wf.id)
          );
          const newVerId = newId();
          await db.run(
            `INSERT INTO workflow_versions (id, workflow_id, workspace_id, version_number, graph_definition, validation_result, snapshot_label, created_at)
             VALUES (?, ?, ?, ?, ?, ?, '', ?)`,
            newVerId,
            String(wf.id),
            wsId,
            Number(maxRow?.max_v || 0) + 1,
            JSON.stringify(graphPayload),
            JSON.stringify(validation),
            now
          );
          await db.run('UPDATE workflows SET current_draft_version_id = ? WHERE id = ?', newVerId, String(wf.id));
          activeDraftVersionId = newVerId;
          await syncWorkflowTriggers(db, wsId, String(wf.id), newVerId, graphPayload, nextStatus === 'active');
        }
      }

      const syncedHook = await db.get<{ public_identifier: string; enabled: number | boolean }>(
        'SELECT public_identifier, enabled FROM webhook_endpoints WHERE workflow_id = ? AND workspace_id = ?',
        String(wf.id),
        wsId
      );

      const updatedVersions = await db.all<WorkflowVersionRow>(
        'SELECT * FROM workflow_versions WHERE workflow_id = ? AND workspace_id = ? ORDER BY version_number DESC',
        String(wf.id),
        wsId
      );

      return json({
        ok: true,
        tags: nextTags,
        current_draft_version_id: activeDraftVersionId,
        versions: updatedVersions.map(serializeVersionRow),
        validation,
        updated_at: now,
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

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const permanent = new URL(request.url).searchParams.get('permanent') === 'true';
      if (permanent) {
        // Hard delete — FKs cascade versions, schedules, webhook endpoints,
        // gates and executions.
        await db.run('DELETE FROM workflows WHERE id = ? AND workspace_id = ?', id, wsId);
      } else {
        // F08 — default is a SOFT delete (trash): keep versions + executions,
        // restorable for 30 days via /api/workflows/[id]/restore. The
        // dispatcher and webhook ingress already skip soft-deleted workflows.
        await db.run(
          'UPDATE workflows SET deleted_at = ?, updated_at = ? WHERE id = ? AND workspace_id = ?',
          nowIso(),
          nowIso(),
          id,
          wsId
        );
        await db.run('UPDATE schedules SET enabled = FALSE WHERE workflow_id = ? AND workspace_id = ?', id, wsId);
      }
      return json({ ok: true });
    })
  );
}
