import type { NextRequest } from 'next/server';
import { fail, json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { writeAuditLog } from '@/server/db/store';
import { requireWorkspaceRole } from '@/server/api-guards';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** DELETE /api/members/invitations/[id] — revoke a pending invitation. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const guard = await requireWorkspaceRole(auth, db, 'admin');
      if (guard) return guard;

      const invitation = await db.get<{ id: string; email: string }>(
        'SELECT id, email FROM workspace_invitations WHERE id = ? AND workspace_id = ?',
        id,
        auth.workspaceId
      );
      if (!invitation) return fail(404, 'Invitation not found.');

      await db.run(
        "UPDATE workspace_invitations SET status = 'revoked' WHERE id = ? AND workspace_id = ?",
        invitation.id,
        auth.workspaceId
      );
      await writeAuditLog(db, auth.workspaceId, auth.userId, 'member.invitation_revoked', 'workspace_invitation', invitation.id, {
        email: invitation.email,
      });

      return json({ ok: true });
    })
  );
}
