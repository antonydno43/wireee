import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser, dbBool } from '@/server/db';
import { getWorkspacePlan, getWorkspaceUsage } from '@/server/api-helpers';
import { getProviderConfigurationStatus } from '@/server/db/supabase-client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const workflows = await db.all<{
        id: string;
        name: string;
        status: string;
        is_favorite: number | boolean;
        updated_at: string;
      }>(
        'SELECT id, name, status, is_favorite, updated_at FROM workflows WHERE workspace_id = ? AND status != ? AND deleted_at IS NULL ORDER BY updated_at DESC',
        wsId,
        'archived'
      );

      const execStats = await db.get<{
        total: number | string | null;
        succeeded: number | string | null;
        failed: number | string | null;
        active: number | string | null;
      }>(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
           SUM(CASE WHEN status IN ('running', 'queued', 'waiting') THEN 1 ELSE 0 END) AS active
         FROM executions WHERE workspace_id = ?`,
        wsId
      );

      const recentExecutions = await db.all(
        `SELECT e.id, e.workflow_id, w.name AS workflow_name, e.trigger_type, e.status, e.started_at, e.duration_ms
         FROM executions e
         JOIN workflows w ON w.id = e.workflow_id
         WHERE e.workspace_id = ?
         ORDER BY e.created_at DESC LIMIT 8`,
        wsId
      );

      // Daily activity series from real executions
      const dailyRows = await db.all<{ day: string; total: number | string; succeeded: number | string; failed: number | string }>(
        `SELECT substr(CAST(created_at AS TEXT), 1, 10) AS day,
                COUNT(*) AS total,
                SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
                SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM executions
         WHERE workspace_id = ?
         GROUP BY substr(CAST(created_at AS TEXT), 1, 10)
         ORDER BY day DESC LIMIT 14`,
        wsId
      );

      const connections = await db.all(
        'SELECT id, provider, connection_name, connection_status, last_tested_at FROM connections WHERE workspace_id = ?',
        wsId
      );

      // E4 — failure breakdown by node type (failed execution_steps of the
      // last 7 days, workspace-scoped via the execution join).
      const sevenDaysAgoIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const failingNodeRows = await db.all<{ node_type: string; count: number | string | bigint }>(
        `SELECT s.node_type, COUNT(*) AS count
         FROM execution_steps s
         JOIN executions e ON e.id = s.execution_id
         WHERE e.workspace_id = ? AND s.status = 'failed' AND e.created_at >= ?
         GROUP BY s.node_type
         ORDER BY count DESC
         LIMIT 5`,
        wsId,
        sevenDaysAgoIso
      );
      const topFailingNodes = failingNodeRows.map((r) => ({
        node_type: String(r.node_type),
        count: Number(r.count || 0),
      }));

      const { plan } = await getWorkspacePlan(db, wsId);
      const usage = await getWorkspaceUsage(db, wsId);

      const total = Number(execStats?.total || 0);
      const succeeded = Number(execStats?.succeeded || 0);
      const successRate = total > 0 ? Math.round((succeeded / total) * 100) : 0;

      return json({
        metrics: {
          totalWorkflows: workflows.length,
          activeWorkflows: workflows.filter((w) => w.status === 'active').length,
          inactiveWorkflows: workflows.filter((w) => w.status === 'inactive' || w.status === 'draft').length,
          totalExecutions: total,
          successfulExecutions: succeeded,
          failedExecutions: Number(execStats?.failed || 0),
          runningExecutions: Number(execStats?.active || 0),
          successRate,
        },
        activityChart: dailyRows.reverse(),
        recentExecutions,
        recentWorkflows: workflows.slice(0, 6),
        favoriteWorkflows: workflows.filter((w) => dbBool(w.is_favorite)),
        connections,
        top_failing_nodes: topFailingNodes,
        usage,
        plan,
        providers: getProviderConfigurationStatus(),
      });
    })
  );
}
