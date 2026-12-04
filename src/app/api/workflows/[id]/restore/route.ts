import type { NextRequest } from 'next/server';
import { fail, json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { nowIso, writeAuditLog } from '@/server/db/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * F08 — POST /api/workflows/[id]/restore — undo a soft delete (clears
 * deleted_at). Only trashed workflows can be restored.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wf = await db.get<{ id: string; name: string; deleted_at: string | null }>(
        'SELECT id, name, deleted_at FROM workflows WHERE id = ? AND workspace_id = ?',
        id,
        auth.workspaceId
      );
      if (!wf) return fail(404, 'Workflow not found.');
      if (!wf.deleted_at) return fail(400, 'Workflow is not in the trash.');

      await db.run(
        'UPDATE workflows SET deleted_at = NULL, updated_at = ? WHERE id = ? AND workspace_id = ?',
        nowIso(),
        wf.id,
        auth.workspaceId
      );
      await writeAuditLog(db, auth.workspaceId, auth.userId, 'workflow.restored', 'workflow', wf.id, {
        name: wf.name,
      });

      return json({ ok: true });
    })
  );
}
