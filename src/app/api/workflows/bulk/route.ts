import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, withAuth } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';
import { newId, nowIso, writeAuditLog } from '@/server/db/store';
import { getWorkspacePlan, syncWorkflowTriggers } from '@/server/api-helpers';
import { normalizeWorkflowTags } from '@/core/workflow-filters';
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

export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) => {
    const schema = z.object({
      action: z.enum(['pause', 'duplicate', 'delete']),
      ids: z.array(z.string().min(1).max(100)).min(1).max(100),
      permanent: z.boolean().optional(),
    });
    const rawBody = await readJsonBody<unknown>(request);
    if (rawBody === null) return fail(400, 'Invalid request body.');
    const parsed = schema.safeParse(rawBody);
    if (!parsed.success) {
      return fail(400, 'Invalid bulk workflow action request.');
    }

    return withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const uniqueIds = Array.from(new Set(parsed.data.ids));
      const placeholders = uniqueIds.map(() => '?').join(',');
      const matching = await db.all<Record<string, unknown>>(
        `SELECT * FROM workflows WHERE workspace_id = ? AND id IN (${placeholders})`,
        wsId,
        ...uniqueIds
      );

      if (matching.length === 0) {
        return fail(404, 'No matching workflows found.');
      }

      const matchedIds = matching.map((w) => String(w.id));
      const matchPlaceholders = matchedIds.map(() => '?').join(',');
      const now = nowIso();
      const { action } = parsed.data;

      if (action === 'duplicate') {
        const { plan } = await getWorkspacePlan(db, wsId);
        // F08 — trashed workflows don't count toward the live quota.
        const countRow = await db.get<{ cnt: number | string }>(
          'SELECT COUNT(*) AS cnt FROM workflows WHERE workspace_id = ? AND status != ? AND deleted_at IS NULL',
          wsId,
          'archived'
        );
        if (Number(countRow?.cnt || 0) + matching.length > plan.limits.maxWorkflows) {
          return fail(
            403,
            `Plan limit reached (${plan.limits.maxWorkflows} workflows on ${plan.name} plan). Select fewer workflows or upgrade in Billing.`
          );
        }
      }

      const createdIds: string[] = [];
      if (action === 'pause') {
        await db.run(
          `UPDATE workflows SET status = 'inactive', updated_at = ? WHERE workspace_id = ? AND id IN (${matchPlaceholders})`,
          now,
          wsId,
          ...matchedIds
        );
        await db.run(
          `UPDATE schedules SET enabled = FALSE WHERE workspace_id = ? AND workflow_id IN (${matchPlaceholders})`,
          wsId,
          ...matchedIds
        );
        await db.run(
          `UPDATE webhook_endpoints SET enabled = FALSE WHERE workspace_id = ? AND workflow_id IN (${matchPlaceholders})`,
          wsId,
          ...matchedIds
        );
        await writeAuditLog(db, wsId, auth.userId, 'workflow.bulk_paused', 'workflow', matchedIds[0], {
          count: matchedIds.length,
        });
      } else if (action === 'duplicate') {
        for (const wf of matching) {
          const ver = await db.get<{
            graph_definition: string | WorkflowGraph | null;
            validation_result: string | Record<string, unknown> | null;
          }>(
            'SELECT * FROM workflow_versions WHERE id = ? AND workflow_id = ?',
            String(wf.current_draft_version_id || ''),
            String(wf.id)
          );
          const graph = ver
            ? parseJsonCol<WorkflowGraph>(ver.graph_definition, { nodes: [], edges: [] })
            : { nodes: [], edges: [] };
          const validation = ver
            ? parseJsonCol<Record<string, unknown>>(ver.validation_result, {})
            : { valid: true, errors: [], warnings: [] };
          const newWfId = newId();
          const newVerId = newId();

          const copiedTags = normalizeWorkflowTags(wf.tags);
          await db.run(
            `INSERT INTO workflows (id, workspace_id, folder_id, name, description, status, is_favorite, tags, current_draft_version_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
            newWfId,
            wsId,
            (wf.folder_id as string | null) || null,
            `${String(wf.name)} (Copy)`.slice(0, 120),
            String(wf.description || ''),
            false,
            JSON.stringify(copiedTags),
            newVerId,
            now,
            now
          );
          await db.run(
            `INSERT INTO workflow_versions (id, workflow_id, workspace_id, version_number, graph_definition, validation_result, snapshot_label, created_at)
             VALUES (?, ?, ?, 1, ?, ?, '', ?)`,
            newVerId,
            newWfId,
            wsId,
            JSON.stringify(graph),
            JSON.stringify(validation),
            now
          );

          try {
            // Skip trigger sync if the historical draft graph is malformed.
            await syncWorkflowTriggers(db, wsId, newWfId, newVerId, graph, false);
          } catch {
            // Ignore malformed graph — the duplicate is still created.
          }
          createdIds.push(newWfId);
        }
        await writeAuditLog(
          db,
          wsId,
          auth.userId,
          'workflow.bulk_duplicated',
          'workflow',
          createdIds[0],
          { count: createdIds.length }
        );
      } else if (action === 'delete') {
        // F08 — default is a SOFT delete (trash, restorable for 30 days);
        // `permanent: true` keeps the hard-delete behavior.
        const permanent = parsed.data.permanent === true;
        if (permanent) {
          await db.run(
            `DELETE FROM workflows WHERE workspace_id = ? AND id IN (${matchPlaceholders})`,
            wsId,
            ...matchedIds
          );
        } else {
          await db.run(
            `UPDATE workflows SET deleted_at = ?, updated_at = ? WHERE workspace_id = ? AND id IN (${matchPlaceholders})`,
            now,
            now,
            wsId,
            ...matchedIds
          );
          await db.run(
            `UPDATE schedules SET enabled = FALSE WHERE workspace_id = ? AND workflow_id IN (${matchPlaceholders})`,
            wsId,
            ...matchedIds
          );
          await db.run(
            `UPDATE webhook_endpoints SET enabled = FALSE WHERE workspace_id = ? AND workflow_id IN (${matchPlaceholders})`,
            wsId,
            ...matchedIds
          );
        }
        await writeAuditLog(db, wsId, auth.userId, 'workflow.bulk_deleted', 'workflow', matchedIds[0], {
          count: matchedIds.length,
          permanent,
        });
      }

      return json({
        ok: true,
        action,
        affectedCount: matchedIds.length,
        createdIds,
      });
    });
  });
}
