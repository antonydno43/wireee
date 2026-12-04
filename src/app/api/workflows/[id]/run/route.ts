import type { NextRequest } from 'next/server';
import { withAuth, fail, json } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';
import type { DbRow } from '@/server/db';
import { getWorkspacePlan, getWorkspaceUsage } from '@/server/api-helpers';
import { runWorkflowExecution } from '@/server/engine/executor';
import type { WorkflowGraph } from '@/core/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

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
      const { plan } = await getWorkspacePlan(db, wsId);
      const usage = await getWorkspaceUsage(db, wsId);

      if (usage.execution_count >= plan.limits.maxMonthlyExecutions) {
        return fail(
          403,
          `Monthly execution quota (${plan.limits.maxMonthlyExecutions}) reached on ${plan.name} plan.`
        );
      }

      const runningRow = await db.get<{ cnt: number | string | bigint }>(
        "SELECT COUNT(*) AS cnt FROM executions WHERE workspace_id = ? AND status IN ('running', 'queued')",
        wsId
      );
      if (Number(runningRow?.cnt || 0) >= plan.limits.maxConcurrentRuns) {
        return fail(429, `Concurrent execution limit (${plan.limits.maxConcurrentRuns}) reached.`);
      }

      const wf = await db.get<DbRow>('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?', id, wsId);
      if (!wf) return fail(404, 'Workflow not found.');

      const body = await readJsonBody<{ mode?: string; triggerData?: unknown }>(request);
      if (body === null) return fail(400, 'Invalid request body.');
      const usePublished = body.mode === 'published' && wf.published_version_id;
      const verId = String(usePublished ? wf.published_version_id : wf.current_draft_version_id);
      const ver = await db.get<DbRow & { graph_definition: WorkflowGraph | string | null }>(
        'SELECT * FROM workflow_versions WHERE id = ? AND workspace_id = ?',
        verId,
        wsId
      );
      if (!ver) return fail(400, 'Workflow version missing.');

      const graph = parseJsonCol<WorkflowGraph>(ver.graph_definition, { nodes: [], edges: [] });
      const triggerNode = graph.nodes.find(
        (n) => n.type === 'trigger' || (n.data?.nodeType || '').endsWith('_trigger')
      );
      let triggerPayload = body.triggerData;
      if (triggerPayload === undefined) {
        const rawTest = triggerNode?.data?.config?.testPayload;
        if (typeof rawTest === 'string') {
          try {
            triggerPayload = JSON.parse(rawTest);
          } catch {
            triggerPayload = { raw: rawTest };
          }
        } else {
          triggerPayload = rawTest ?? {};
        }
      }

      const exec = await runWorkflowExecution(db, {
        workspaceId: wsId,
        workflowId: String(wf.id),
        workflowVersionId: verId,
        graph,
        triggerType: 'manual',
        triggerData: triggerPayload,
        timezone: auth.workspaceTimezone,
      });

      return json({ execution: exec });
    })
  );
}
