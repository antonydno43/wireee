import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { writeAuditLog } from '@/server/db/store';
import { requireWorkspaceRole } from '@/server/api-guards';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** PATCH /api/members/[id] — change a member's role. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const guard = await requireWorkspaceRole(auth, db, 'admin');
      if (guard) return guard;

      const body = await parseJsonBody<unknown>(request);
      const parsed = z.object({ role: z.enum(['admin', 'editor', 'viewer']) }).safeParse(body ?? {});
      if (!parsed.success) return fail(400, 'Role must be admin, editor or viewer.');

      const member = await db.get<{ id: string; user_id: string }>(
        'SELECT id, user_id FROM workspace_members WHERE id = ? AND workspace_id = ?',
        id,
        auth.workspaceId
      );
      if (!member) return fail(404, 'Member not found.');

      await db.run('UPDATE workspace_members SET role = ? WHERE id = ? AND workspace_id = ?', parsed.data.role, member.id, auth.workspaceId);
      await writeAuditLog(db, auth.workspaceId, auth.userId, 'member.role_changed', 'workspace_member', member.id, {
        user_id: member.user_id,
        role: parsed.data.role,
      });

      return json({ ok: true, role: parsed.data.role });
    })
  );
}

/** DELETE /api/members/[id] — remove a member from the workspace. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const guard = await requireWorkspaceRole(auth, db, 'admin');
      if (guard) return guard;

      const member = await db.get<{ id: string; user_id: string }>(
        'SELECT id, user_id FROM workspace_members WHERE id = ? AND workspace_id = ?',
        id,
        auth.workspaceId
      );
      if (!member) return fail(404, 'Member not found.');

      await db.run('DELETE FROM workspace_members WHERE id = ? AND workspace_id = ?', member.id, auth.workspaceId);
      await writeAuditLog(db, auth.workspaceId, auth.userId, 'member.removed', 'workspace_member', member.id, {
        user_id: member.user_id,
      });

      return json({ ok: true });
    })
  );
}
