import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser, isPostgresMode, parseJsonCol } from '@/server/db';
import { getWindowStartUtcIso } from '@/core/workflow-analytics';
import {
  buildMonthlyExecutionSeries,
  getMonthWindowStartUtcIso,
  summarizeActiveTriggers,
} from '@/core/workflows-stats';
import type { WorkflowGraph } from '@/core/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;

      const wfRows = await db.all<{
        id: string;
        status: string;
        active_graph: string | WorkflowGraph | null;
      }>(
        `SELECT w.id, w.status, w.published_version_id, w.current_draft_version_id,
                COALESCE(pub.graph_definition, draft.graph_definition) AS active_graph
         FROM workflows w
         LEFT JOIN workflow_versions pub ON pub.id = w.published_version_id
         LEFT JOIN workflow_versions draft ON draft.id = w.current_draft_version_id
         WHERE w.workspace_id = ? AND w.status != 'archived' AND w.deleted_at IS NULL`,
        wsId
      );

      const activeWorkflowGraphs: WorkflowGraph[] = [];
      let activeWorkflows = 0;
      let draftWorkflows = 0;
      let inactiveWorkflows = 0;

      for (const wf of wfRows) {
        if (wf.status === 'active') {
          activeWorkflows += 1;
          if (wf.active_graph) {
            // Skip malformed graph JSON (parseJsonCol falls back to null).
            const graph = parseJsonCol<WorkflowGraph | null>(wf.active_graph, null);
            if (graph) {
              activeWorkflowGraphs.push(graph);
            }
          }
        } else if (wf.status === 'draft') {
          draftWorkflows += 1;
        } else if (wf.status === 'inactive') {
          inactiveWorkflows += 1;
        }
      }

      const schedRow = await db.get<{ cnt: number | string }>(
        `SELECT COUNT(*) AS cnt
         FROM schedules s
         JOIN workflows w ON w.id = s.workflow_id
         WHERE s.workspace_id = ? AND s.enabled = TRUE AND w.status = 'active' AND w.deleted_at IS NULL`,
        wsId
      );

      const webhookRow = await db.get<{ cnt: number | string }>(
        `SELECT COUNT(*) AS cnt
         FROM webhook_endpoints we
         JOIN workflows w ON w.id = we.workflow_id
         WHERE we.workspace_id = ? AND we.enabled = TRUE AND w.status = 'active' AND w.deleted_at IS NULL`,
        wsId
      );

      const activeTriggers = summarizeActiveTriggers(
        activeWorkflowGraphs,
        Number(schedRow?.cnt || 0),
        Number(webhookRow?.cnt || 0)
      );

      const errorWindowDays = 30;
      const errorSinceIso = getWindowStartUtcIso(errorWindowDays);
      const errorCountRow = await db.get<{ cnt: number | string }>(
        `SELECT COUNT(*) AS cnt
         FROM executions
         WHERE workspace_id = ? AND status IN ('failed', 'timed_out') AND created_at >= ?`,
        wsId,
        errorSinceIso
      );

      const recentErrorRows = await db.all<{
        id: string;
        workflow_id: string;
        workflow_name: string;
        status: string;
        error: string | { message?: string } | null;
        created_at: string;
      }>(
        `SELECT e.id, e.workflow_id, COALESCE(w.name, 'Deleted Workflow') AS workflow_name,
                e.status, e.error, e.created_at
         FROM executions e
         LEFT JOIN workflows w ON w.id = e.workflow_id AND w.workspace_id = e.workspace_id
         WHERE e.workspace_id = ? AND e.status IN ('failed', 'timed_out') AND e.created_at >= ?
         ORDER BY e.created_at DESC${isPostgresMode() ? '' : ', e.rowid DESC'}
         LIMIT 5`,
        wsId,
        errorSinceIso
      );

      const recentErrorItems = recentErrorRows.map((row) => {
        let message = row.status === 'timed_out' ? 'Execution timed out' : 'Execution failed';
        if (row.error) {
          // Legacy semantics: JSON-parse the error column; a parsed object
          // without .message keeps the default, a non-JSON string is shown
          // verbatim. (Postgres jsonb already returns the parsed object.)
          let parsedErr: { message?: string } | null = null;
          let parsedOk = false;
          if (typeof row.error === 'string') {
            try {
              parsedErr = JSON.parse(row.error) as { message?: string };
              parsedOk = true;
            } catch {
              parsedErr = null;
            }
          } else {
            parsedErr = row.error;
            parsedOk = true;
          }
          if (parsedErr?.message) {
            message = String(parsedErr.message);
          } else if (!parsedOk && typeof row.error === 'string') {
            message = row.error;
          }
        }
        return {
          id: row.id,
          workflowId: row.workflow_id,
          workflowName: row.workflow_name,
          message,
          status: row.status,
          createdAt: row.created_at,
        };
      });

      const sixMonthsStartIso = getMonthWindowStartUtcIso(6);
      const monthlyRows = await db.all<{
        month: string;
        total: number;
        succeeded: number;
        failed: number;
        other: number;
      }>(
        `SELECT substr(CAST(created_at AS TEXT), 1, 7) AS month,
                COUNT(*) AS total,
                SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
                SUM(CASE WHEN status IN ('failed', 'timed_out') THEN 1 ELSE 0 END) AS failed,
                SUM(CASE WHEN status NOT IN ('succeeded', 'failed', 'timed_out') THEN 1 ELSE 0 END) AS other
         FROM executions
         WHERE workspace_id = ? AND created_at >= ?
         GROUP BY substr(CAST(created_at AS TEXT), 1, 7)
         ORDER BY month ASC`,
        wsId,
        sixMonthsStartIso
      );

      const monthlyExecutionVolume = buildMonthlyExecutionSeries(monthlyRows, new Date(), 6);

      return json({
        totalWorkflows: wfRows.length,
        activeWorkflows,
        draftWorkflows,
        inactiveWorkflows,
        activeTriggers,
        recentErrors: {
          count: Number(errorCountRow?.cnt || 0),
          windowDays: errorWindowDays,
          items: recentErrorItems,
        },
        monthlyExecutionVolume,
      });
    })
  );
}
