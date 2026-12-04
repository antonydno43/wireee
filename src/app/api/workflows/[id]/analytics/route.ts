import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { withAuth, fail, json } from '@/server/http';
import { withUser } from '@/server/db';
import { buildLast30DaysWorkflowStats, getWindowStartUtcIso } from '@/core/workflow-analytics';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const querySchema = z.object({
  days: z.coerce.number().int().min(7).max(90).optional(),
});

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const wfId = id;
      const wf = await db.get<{ id: string }>(
        'SELECT id FROM workflows WHERE id = ? AND workspace_id = ?',
        wfId,
        wsId
      );
      if (!wf) return fail(404, 'Workflow not found.');

      const searchParams = new URL(request.url).searchParams;
      const parsed = querySchema.safeParse({
        days: searchParams.get('days') ?? undefined,
      });
      if (!parsed.success) {
        return fail(400, 'Invalid analytics query parameters.');
      }

      const days = parsed.data.days ?? 30;
      const sinceIso = getWindowStartUtcIso(days);

      const dailyRows = await db.all<{
        day: string;
        total: number | string | bigint;
        succeeded: number | string | bigint;
        failed: number | string | bigint;
        other: number | string | bigint;
      }>(
        `SELECT substr(created_at, 1, 10) AS day,
                COUNT(*) AS total,
                SUM(CASE WHEN status = 'succeeded' THEN 1 ELSE 0 END) AS succeeded,
                SUM(CASE WHEN status IN ('failed', 'timed_out') THEN 1 ELSE 0 END) AS failed,
                SUM(CASE WHEN status NOT IN ('succeeded', 'failed', 'timed_out') THEN 1 ELSE 0 END) AS other
         FROM executions
         WHERE workflow_id = ? AND workspace_id = ? AND created_at >= ?
         GROUP BY substr(created_at, 1, 10)
         ORDER BY day ASC`,
        wfId,
        wsId,
        sinceIso
      );

      const avgRow = await db.get<{ avg_duration_ms: number | string | bigint | null }>(
        `SELECT AVG(duration_ms) AS avg_duration_ms
         FROM executions
         WHERE workflow_id = ? AND workspace_id = ? AND created_at >= ? AND duration_ms IS NOT NULL`,
        wfId,
        wsId,
        sinceIso
      );

      const summary = buildLast30DaysWorkflowStats(
        dailyRows.map((r) => ({
          day: String(r.day),
          total: Number(r.total),
          succeeded: Number(r.succeeded),
          failed: Number(r.failed),
          other: Number(r.other),
        })),
        Number(avgRow?.avg_duration_ms || 0),
        new Date(),
        days
      );

      return json({
        workflowId: wfId,
        ...summary,
      });
    })
  );
}
