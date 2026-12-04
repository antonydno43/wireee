import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';
import { nowIso } from '@/server/db/store';
import { claimDueSchedules, MAX_RESUMES_PER_PASS } from '@/server/scheduler/dispatcher';
import { resumeOrRetryExecution, runWorkflowExecution } from '@/server/engine/executor';
import type { WorkflowGraph } from '@/core/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Run one dispatcher pass for the caller's workspace: claim due schedules,
 * dispatch their executions, then resume due `wait_delay` executions (capped
 * at MAX_RESUMES_PER_PASS per pass).
 */
export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const claimed = (await claimDueSchedules(db)).filter(
        (c) => !auth.workspaceId || c.workspaceId === auth.workspaceId
      );
      const dispatchedIds: string[] = [];

      for (const item of claimed) {
        const ver = await db.get<{ graph_definition: WorkflowGraph | string | null }>(
          'SELECT graph_definition FROM workflow_versions WHERE id = ?',
          item.workflowVersionId
        );
        if (!ver) continue;
        const exec = await runWorkflowExecution(db, {
          workspaceId: item.workspaceId,
          workflowId: item.workflowId,
          workflowVersionId: item.workflowVersionId,
          graph: parseJsonCol<WorkflowGraph>(ver.graph_definition, { nodes: [], edges: [] }),
          triggerType: 'schedule',
          triggerData: {
            scheduledFor: item.scheduledSlotIso,
            cronExpression: item.cronExpression,
            timezone: item.timezone,
          },
          timezone: item.timezone,
        });
        dispatchedIds.push(exec.id);
      }

      // Also resume due waiting executions (wait_delay durable suspension).
      // Capped at MAX_RESUMES_PER_PASS so a dispatch pass always returns
      // quickly; the remainder are picked up by the next pass.
      const waitingDue = await db.all<{ id: string; workspace_id: string }>(
        "SELECT id, workspace_id FROM executions WHERE status = 'waiting' AND resume_at IS NOT NULL AND resume_at <= ? ORDER BY resume_at ASC LIMIT ?",
        nowIso(),
        MAX_RESUMES_PER_PASS
      );

      const resumedIds: string[] = [];
      for (const w of waitingDue) {
        if (auth.workspaceId && w.workspace_id !== auth.workspaceId) continue;
        await resumeOrRetryExecution(db, w.workspace_id, w.id);
        resumedIds.push(w.id);
      }

      return json({ dispatchedCount: dispatchedIds.length, dispatchedIds, resumedIds });
    })
  );
}
