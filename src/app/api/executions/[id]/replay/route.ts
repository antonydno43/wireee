import type { NextRequest } from 'next/server';
import { withAuth, fail, json } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';
import type { DbRow } from '@/server/db';
import { runWorkflowExecution } from '@/server/engine/executor';
import type { WorkflowGraph } from '@/core/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const row = await db.get<
        DbRow & {
          workflow_id: string;
          workflow_version_id: string;
          trigger_data: Record<string, unknown> | string | null;
          graph_definition: WorkflowGraph | string | null;
        }
      >(
        `SELECT e.*, v.graph_definition
         FROM executions e
         JOIN workflow_versions v ON v.id = e.workflow_version_id
         WHERE e.id = ? AND e.workspace_id = ?`,
        id,
        wsId
      );
      if (!row) return fail(404, 'Execution not found.');

      const exec = await runWorkflowExecution(db, {
        workspaceId: wsId,
        workflowId: String(row.workflow_id),
        workflowVersionId: String(row.workflow_version_id),
        graph: parseJsonCol<WorkflowGraph>(row.graph_definition, { nodes: [], edges: [] }),
        triggerType: 'replay',
        triggerData: parseJsonCol<Record<string, unknown>>(row.trigger_data, {}),
        timezone: auth.workspaceTimezone,
      });
      return json({ execution: exec });
    })
  );
}
