import type { NextRequest } from 'next/server';
import { withAuth, fail, json } from '@/server/http';
import { withUser } from '@/server/db';
import { nowIso } from '@/server/db/store';
import { executionEventBus } from '@/server/engine/event-bus';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const row = await db.get<{ id: string; workflow_id: string; status: string; trigger_type: string }>(
        'SELECT id, workflow_id, status, trigger_type FROM executions WHERE id = ? AND workspace_id = ?',
        id,
        wsId
      );
      if (!row) return fail(404, 'Execution not found.');
      if (!['queued', 'running', 'waiting'].includes(row.status)) {
        return fail(400, 'Only active or waiting executions can be cancelled.');
      }
      const finishedAt = nowIso();
      await db.run("UPDATE executions SET status = 'cancelled', finished_at = ? WHERE id = ?", finishedAt, row.id);
      executionEventBus.emitStatus({
        workspaceId: wsId,
        workflowId: row.workflow_id,
        executionId: row.id,
        status: 'cancelled',
        triggerType: row.trigger_type,
        finishedAt,
      });
      return json({ ok: true });
    })
  );
}
