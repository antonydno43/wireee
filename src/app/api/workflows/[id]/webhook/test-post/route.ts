import type { NextRequest } from 'next/server';
import { withAuth, fail, json } from '@/server/http';
import { withUser, parseJsonCol, dbBool } from '@/server/db';
import type { DbRow } from '@/server/db';
import { newId, nowIso } from '@/server/db/store';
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
      const wf = await db.get<DbRow>('SELECT * FROM workflows WHERE id = ? AND workspace_id = ?', id, wsId);
      if (!wf) return fail(404, 'Workflow not found.');

      const verId = String(wf.current_draft_version_id || wf.published_version_id || '');
      const ver = await db.get<DbRow & { graph_definition: WorkflowGraph | string | null }>(
        'SELECT * FROM workflow_versions WHERE id = ? AND workspace_id = ?',
        verId,
        wsId
      );
      if (!ver) return fail(400, 'Workflow version missing.');

      const graph = parseJsonCol<WorkflowGraph>(ver.graph_definition, { nodes: [], edges: [] });
      const body = await readJsonBody<Record<string, unknown>>(request);
      if (body === null) return fail(400, 'Invalid request body.');
      const rawBody = body.body !== undefined ? body.body : body;
      const triggerData =
        rawBody && typeof rawBody === 'object' && 'method' in (rawBody as object) && 'body' in (rawBody as object)
          ? rawBody
          : {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'x-flow-test': 'true' },
              query: {},
              body: rawBody ?? { event: 'test.webhook', sentAt: nowIso() },
            };

      const exec = await runWorkflowExecution(db, {
        workspaceId: wsId,
        workflowId: String(wf.id),
        workflowVersionId: verId,
        graph,
        triggerType: 'webhook',
        triggerData,
        timezone: auth.workspaceTimezone,
      });

      const hook = await db.get<{ id: string; public_identifier: string; enabled: number | boolean }>(
        'SELECT id, public_identifier, enabled FROM webhook_endpoints WHERE workflow_id = ? AND workspace_id = ?',
        String(wf.id),
        wsId
      );

      if (hook) {
        await db.run(
          `INSERT INTO webhook_deliveries (id, webhook_endpoint_id, workspace_id, execution_id, method, status_code, request_headers, received_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          newId(),
          hook.id,
          wsId,
          exec.id,
          'POST',
          202,
          JSON.stringify({ 'content-type': 'application/json', 'x-flow-test': 'true' }),
          nowIso()
        );
      }

      return json({
        execution: exec,
        webhook: hook
          ? {
              public_identifier: hook.public_identifier,
              enabled: dbBool(hook.enabled),
              path: `/api/webhooks/${hook.public_identifier}`,
            }
          : null,
      });
    })
  );
}
