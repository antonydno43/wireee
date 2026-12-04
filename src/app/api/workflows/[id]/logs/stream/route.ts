import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { withAuth, fail } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';
import type { DbClient } from '@/server/db';
import { executionEventBus } from '@/server/engine/event-bus';
import type { ExecutionStatus, WorkflowLogEntry } from '@/core/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type WorkflowLogRow = {
  id: string;
  execution_id: string;
  node_id: string | null;
  severity: 'info' | 'warn' | 'error' | string;
  event_type: string;
  message: string;
  metadata: Record<string, unknown> | string | null;
  created_at: string;
  workflow_id: string;
  execution_status: ExecutionStatus | string;
  trigger_type: string | null;
};

async function queryWorkflowLogs(
  db: DbClient,
  workspaceId: string,
  workflowId: string,
  limit = 150
): Promise<WorkflowLogEntry[]> {
  const safeLimit = Math.max(1, Math.min(500, limit));
  const rows = await db.all<WorkflowLogRow>(
    `SELECT ev.id, ev.execution_id, ev.node_id, ev.severity, ev.event_type, ev.message, ev.metadata, ev.created_at,
              e.workflow_id, e.status AS execution_status, e.trigger_type
     FROM execution_events ev
     JOIN executions e ON e.id = ev.execution_id
     WHERE e.workflow_id = ? AND e.workspace_id = ?
     ORDER BY ev.created_at DESC
     LIMIT ?`,
    workflowId,
    workspaceId,
    safeLimit
  );

  return rows.reverse().map((r) => ({
    id: String(r.id),
    execution_id: String(r.execution_id),
    workflow_id: String(r.workflow_id),
    node_id: r.node_id ? String(r.node_id) : null,
    severity: (r.severity as 'info' | 'warn' | 'error') || 'info',
    event_type: String(r.event_type),
    message: String(r.message),
    metadata: parseJsonCol<Record<string, unknown>>(r.metadata, {}),
    created_at: String(r.created_at),
    execution_status: (r.execution_status as ExecutionStatus) || 'running',
    trigger_type: r.trigger_type ? String(r.trigger_type) : undefined,
  }));
}

async function queryLatestWorkflowExecution(
  db: DbClient,
  workspaceId: string,
  workflowId: string
) {
  const row = await db.get<{
    id: string;
    status: ExecutionStatus;
    trigger_type: string;
    duration_ms: number | null;
    started_at: string | null;
    finished_at: string | null;
  }>(
    `SELECT id, status, trigger_type, duration_ms, started_at, finished_at
     FROM executions
     WHERE workflow_id = ? AND workspace_id = ?
     ORDER BY created_at DESC
     LIMIT 1`,
    workflowId,
    workspaceId
  );
  return row || null;
}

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

      // All database reads happen BEFORE the stream is constructed — the
      // Postgres transaction must be closed before streaming starts.
      const initialLogs = await queryWorkflowLogs(db, wsId, wfId, 150);
      const latestExecution = await queryLatestWorkflowExecution(db, wsId, wfId);

      const encoder = new TextEncoder();
      let unsubscribe: (() => void) | null = null;
      let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
      let closed = false;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (keepaliveTimer !== null) {
          clearInterval(keepaliveTimer);
          keepaliveTimer = null;
        }
        unsubscribe?.();
        unsubscribe = null;
      };

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const writeEvent = (eventName: string, payload: unknown) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`));
            } catch {
              cleanup();
            }
          };

          writeEvent('snapshot', {
            workflowId: wfId,
            logs: initialLogs,
            latestExecution,
          });

          unsubscribe = executionEventBus.subscribe(wsId, wfId, {
            onLog: (entry) => {
              writeEvent('log', entry);
            },
            onStatus: (statusPayload) => {
              writeEvent('status', statusPayload);
            },
          });

          keepaliveTimer = setInterval(() => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(': ping\n\n'));
            } catch {
              cleanup();
            }
          }, 20_000);
        },
        cancel() {
          cleanup();
        },
      });

      return new NextResponse(stream, {
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        },
      });
    })
  );
}
