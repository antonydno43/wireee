import type { NextRequest } from 'next/server';
import { fail, json, withAuth } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';
import { newId, nowIso, writeAuditLog } from '@/server/db/store';
import { getWorkspacePlan, syncWorkflowTriggers } from '@/server/api-helpers';
import { validateWorkflowGraph } from '@/core/graph-validator';
import type { WorkflowGraph } from '@/core/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * F13 — POST /api/user-templates/[id]/instantiate
 *
 * Creates a new draft workflow (v1) from the template graph, mirroring
 * POST /api/workflows (plan limit check, workflow + first version rows,
 * trigger sync, audit log) — the response shape matches workflow creation.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const template = await db.get<{ id: string; name: string; graph_definition: unknown }>(
        'SELECT id, name, graph_definition FROM user_templates WHERE id = ? AND workspace_id = ?',
        id,
        wsId
      );
      if (!template) return fail(404, 'Template not found.');

      const { plan } = await getWorkspacePlan(db, wsId);
      const countRow = await db.get<{ cnt: number | string }>(
        'SELECT COUNT(*) AS cnt FROM workflows WHERE workspace_id = ? AND status != ?',
        wsId,
        'archived'
      );
      if (Number(countRow?.cnt || 0) >= plan.limits.maxWorkflows) {
        return fail(
          403,
          `Plan limit reached (${plan.limits.maxWorkflows} workflows on ${plan.name} plan). Upgrade in Billing.`
        );
      }

      const graph = parseJsonCol<WorkflowGraph>(template.graph_definition, { nodes: [], edges: [] });
      const validation = validateWorkflowGraph(graph);

      const wfId = newId();
      const verId = newId();
      const now = nowIso();

      await db.run(
        `INSERT INTO workflows (id, workspace_id, folder_id, name, description, status, is_favorite, tags, current_draft_version_id, created_at, updated_at)
         VALUES (?, ?, NULL, ?, ?, 'draft', FALSE, '[]', ?, ?, ?)`,
        wfId,
        wsId,
        `${template.name} (from template)`.slice(0, 120),
        '',
        verId,
        now,
        now
      );
      await db.run(
        `INSERT INTO workflow_versions (id, workflow_id, workspace_id, version_number, graph_definition, validation_result, snapshot_label, created_at)
         VALUES (?, ?, ?, 1, ?, ?, '', ?)`,
        verId,
        wfId,
        wsId,
        JSON.stringify(graph),
        JSON.stringify(validation),
        now
      );

      await syncWorkflowTriggers(db, wsId, wfId, verId, graph, false);
      await writeAuditLog(db, wsId, auth.userId, 'workflow.created_from_template', 'workflow', wfId, {
        name: template.name,
        template_id: template.id,
      });

      return json({ id: wfId }, 201);
    })
  );
}
