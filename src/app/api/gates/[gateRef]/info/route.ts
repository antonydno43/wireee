import type { NextRequest, NextResponse } from 'next/server';
import { fail, json } from '@/server/http';
import { withUser, withSystem, isPostgresMode, parseJsonCol } from '@/server/db';
import { hashApiKey } from '@/server/security/crypto';
import { resolvePublicGate } from '@/server/db/rpc';
import type { PublicGateRow } from '@/server/db/rpc';
import type { WorkflowGraph } from '@/core/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * F03 — PUBLIC approval gate info (GET /api/gates/[gateRef]/info).
 *
 * Called by the standalone decision page from the gate email link, so the
 * gateRef is always the RAW `gt_` token (no auth — the token IS the
 * authorization). Pending gates resolve through the resolve_public_gate
 * SECURITY DEFINER (Postgres) / direct read (SQLite); the workflow name,
 * execution status and node label are then enriched under the workspace
 * OWNER's identity. In Postgres mode an already-decided gate cannot be
 * resolved pre-identity (the definer is pending-only) and answers 404; in
 * SQLite mode the direct any-status read powers the "already decided" view.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ gateRef: string }> }) {
  const { gateRef } = await params;
  if (!gateRef.startsWith('gt_')) {
    return fail(404, 'Approval gate not found.');
  }

  let gate: PublicGateRow | null = await resolvePublicGate(gateRef);
  if (!gate && !isPostgresMode()) {
    // SQLite (no RLS): resolve already-decided gates too.
    gate =
      (await withSystem((db) =>
        db.get<PublicGateRow>(
          `SELECT g.id, g.workspace_id, g.execution_id, g.node_id, g.status, g.approver_email,
                  g.note, g.decided_at, g.created_at, ws.owner_user_id
           FROM execution_gates g
           JOIN executions e ON e.id = g.execution_id
           JOIN workspaces ws ON ws.id = e.workspace_id
           WHERE g.token_hash = ?`,
          hashApiKey(gateRef)
        )
      )) ?? null;
  }
  if (!gate) {
    return fail(404, 'Approval gate not found or already decided.');
  }
  const resolved: PublicGateRow = gate;

  const detail = await withUser(String(resolved.owner_user_id), async (db) => {
    const row = await db.get<{
      workflow_name: string | null;
      execution_status: string | null;
      graph_definition: unknown;
    }>(
      `SELECT w.name AS workflow_name, e.status AS execution_status, v.graph_definition
       FROM executions e
       JOIN workflows w ON w.id = e.workflow_id
       LEFT JOIN workflow_versions v ON v.id = e.workflow_version_id
       WHERE e.id = ? AND e.workspace_id = ?`,
      resolved.execution_id,
      resolved.workspace_id
    );

    let node_label = String(resolved.node_id);
    if (row?.graph_definition) {
      const graph = parseJsonCol<WorkflowGraph>(row.graph_definition, { nodes: [], edges: [] });
      const node = (graph.nodes || []).find((n) => n.id === String(resolved.node_id));
      if (node?.data?.label) node_label = String(node.data.label);
    }

    return {
      workflow_name: String(row?.workflow_name || 'Workflow'),
      execution_status: String(row?.execution_status || 'unknown'),
      node_label,
    };
  });

  const response: NextResponse = json({
    gate: {
      gateId: resolved.id,
      workflow_name: detail.workflow_name,
      node_label: detail.node_label,
      approver_email: resolved.approver_email,
      note: resolved.note,
      status: resolved.status,
      execution_status: detail.execution_status,
    },
  });
  return response;
}
