import type { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';
import type { DbClient } from '@/server/db/types';
import { nowIso, writeAuditLog } from '@/server/db/store';
import { resolvePublicGate } from '@/server/db/rpc';
import { resumeOrRetryExecution } from '@/server/engine/executor';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * F03 — POST /api/gates/[gateRef]/decide { decision: 'approve'|'reject', note? }
 *
 * One route for both decide paths (Next.js allows only one dynamic segment
 * name per level, so [id] and [token] share the folder and are distinguished
 * by the `gt_` prefix):
 *   - gateRef starts with `gt_` → PUBLIC decide via the raw gate token from
 *     the email link (resolve_public_gate SECURITY DEFINER in Postgres mode);
 *     the decision runs under the workspace OWNER's identity.
 *   - anything else → authenticated decide by gate id (caller's workspace).
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ gateRef: string }> }) {
  const { gateRef } = await params;

  if (gateRef.startsWith('gt_')) {
    return handlePublicDecide(request, gateRef);
  }
  return handleAuthenticatedDecide(request, gateRef);
}

const decideSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  note: z.string().max(500).optional(),
});

async function handlePublicDecide(request: NextRequest, rawToken: string): Promise<NextResponse> {
  const body = await parseJsonBody<unknown>(request);
  const parsed = decideSchema.safeParse(body ?? {});
  if (!parsed.success) {
    return fail(400, "Decision must be 'approve' or 'reject'.");
  }

  // Only PENDING gates resolve through the public token path.
  const gate = await resolvePublicGate(rawToken);
  if (!gate) {
    return fail(404, 'Approval gate not found or already decided.');
  }

  // The decider arrives with no session — run under the workspace owner's
  // identity (RLS gives the anonymous caller zero rows by design).
  return withUser(String(gate.owner_user_id), async (db) =>
    applyGateDecision(db, {
      workspaceId: gate.workspace_id,
      gateId: gate.id,
      gateNodeId: gate.node_id,
      executionId: gate.execution_id,
      decision: parsed.data.decision,
      note: parsed.data.note,
      actorUserId: null,
      actorEmail: 'public token link',
    })
  );
}

async function handleAuthenticatedDecide(
  request: NextRequest,
  gateId: string
): Promise<NextResponse> {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const body = await parseJsonBody<unknown>(request);
      const parsed = decideSchema.safeParse(body ?? {});
      if (!parsed.success) {
        return fail(400, "Decision must be 'approve' or 'reject'.");
      }

      const gate = await db.get<{ id: string; execution_id: string; node_id: string; status: string }>(
        'SELECT id, execution_id, node_id, status FROM execution_gates WHERE id = ? AND workspace_id = ?',
        gateId,
        auth.workspaceId
      );
      if (!gate) return fail(404, 'Approval gate not found.');
      if (gate.status !== 'pending') {
        return fail(409, 'This approval gate has already been decided.');
      }

      return applyGateDecision(db, {
        workspaceId: auth.workspaceId,
        gateId: gate.id,
        gateNodeId: gate.node_id,
        executionId: gate.execution_id,
        decision: parsed.data.decision,
        note: parsed.data.note,
        actorUserId: auth.userId,
        actorEmail: auth.email,
      });
    })
  );
}

/**
 * Shared decide flow: mark the gate row, then either resume the parked
 * execution (approve — resumeOrRetryExecution with the approval_gate resume
 * payload {gateNodeId, decision}) or cancel it with the
 * 'Rejected at approval gate "<node label>"' error (reject — handled by
 * resumeOrRetryExecution's reject path).
 */
async function applyGateDecision(
  db: DbClient,
  params: {
    workspaceId: string;
    gateId: string;
    gateNodeId: string;
    executionId: string;
    decision: 'approve' | 'reject';
    note?: string;
    actorUserId: string | null;
    actorEmail: string;
  }
): Promise<NextResponse> {
  const now = nowIso();
  const newStatus = params.decision === 'approve' ? 'approved' : 'rejected';
  const note = params.note !== undefined && params.note.trim() !== '' ? params.note.trim() : null;

  if (note !== null) {
    await db.run(
      'UPDATE execution_gates SET status = ?, decided_at = ?, note = ? WHERE id = ? AND workspace_id = ?',
      newStatus,
      now,
      note,
      params.gateId,
      params.workspaceId
    );
  } else {
    await db.run(
      'UPDATE execution_gates SET status = ?, decided_at = ? WHERE id = ? AND workspace_id = ?',
      newStatus,
      now,
      params.gateId,
      params.workspaceId
    );
  }

  const execution = await db.get<{ id: string; status: string; checkpoint_state: string | null }>(
    'SELECT id, status, checkpoint_state FROM executions WHERE id = ? AND workspace_id = ?',
    params.executionId,
    params.workspaceId
  );

  let executionStatus = execution ? String(execution.status) : 'unknown';

  if (execution && String(execution.status) === 'waiting') {
    const checkpoint = execution.checkpoint_state
      ? parseJsonCol<{ type?: string; gateId?: string; gateNodeId?: string }>(execution.checkpoint_state, {})
      : {};
    const parkedAtThisGate =
      checkpoint.type === 'approval_gate' &&
      (checkpoint.gateId === params.gateId || checkpoint.gateNodeId === params.gateNodeId);

    if (parkedAtThisGate) {
      const record = await resumeOrRetryExecution(db, params.workspaceId, params.executionId, {
        gateNodeId: params.gateNodeId,
        decision: params.decision,
      });
      executionStatus = record.status;
    }
  }

  await writeAuditLog(db, params.workspaceId, params.actorUserId, `gate.${newStatus}`, 'execution_gate', params.gateId, {
    execution_id: params.executionId,
    gate_node_id: params.gateNodeId,
    decided_via: params.actorEmail,
  });

  return json({ ok: true, gate_status: newStatus, execution_status: executionStatus });
}
