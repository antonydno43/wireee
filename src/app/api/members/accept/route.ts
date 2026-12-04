import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { newId, nowIso, writeAuditLog } from '@/server/db/store';
import { hashApiKey } from '@/server/security/crypto';
import { resolveWorkspaceInvitation } from '@/server/db/rpc';
import { createInAppNotification } from '@/server/notifications/resend-notifier';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * F02 — POST /api/members/accept { token } (auth required).
 *
 * The invitee cannot see the owner's invitation rows under RLS, so the token
 * resolves through the SECURITY DEFINER resolve_workspace_invitation
 * (token_hash = SHA-256 of the raw `inv_` token) in Postgres mode / a direct
 * read in SQLite. The membership INSERT and the invitation status update run
 * UNDER THE OWNER IDENTITY (the invitee has no write access to the owner's
 * workspace_members rows).
 */
export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) => {
    const body = await parseJsonBody<unknown>(request);
    const parsed = z.object({ token: z.string().min(10) }).safeParse(body ?? {});
    if (!parsed.success) return fail(400, 'A valid invitation token is required.');

    const invitation = await resolveWorkspaceInvitation(hashApiKey(parsed.data.token));
    if (!invitation) return fail(404, 'Invitation not found.');
    if (invitation.status !== 'pending') {
      return fail(410, `This invitation is no longer pending (status: ${invitation.status}).`);
    }
    if (invitation.expires_at && Date.parse(invitation.expires_at) < Date.now()) {
      return fail(410, 'This invitation has expired.');
    }
    if (invitation.email.trim().toLowerCase() !== auth.email.trim().toLowerCase()) {
      return fail(403, 'This invitation was issued to a different email address.');
    }

    const ownerUserId = String(invitation.owner_user_id);
    const role = invitation.role === 'admin' || invitation.role === 'editor' ? invitation.role : 'viewer';

    const result = await withUser(ownerUserId, async (db) => {
      const existing = await db.get<{ id: string }>(
        'SELECT id FROM workspace_members WHERE workspace_id = ? AND user_id = ?',
        invitation.workspace_id,
        auth.userId
      );
      if (!existing) {
        await db.run(
          `INSERT INTO workspace_members (id, workspace_id, user_id, role, created_at)
           VALUES (?, ?, ?, ?, ?)`,
          newId(),
          invitation.workspace_id,
          auth.userId,
          role,
          nowIso()
        );
        await createInAppNotification(
          db,
          invitation.workspace_id,
          'member_joined',
          'New member joined',
          `${auth.email} joined the workspace as ${role}.`,
          '#/members'
        );
      }
      await db.run("UPDATE workspace_invitations SET status = 'accepted' WHERE id = ?", invitation.id);
      await writeAuditLog(db, invitation.workspace_id, auth.userId, 'member.joined', 'workspace_member', auth.userId, {
        email: auth.email,
        role,
      });
      return { workspace_id: invitation.workspace_id, role };
    });

    return json({ ok: true, ...result });
  });
}
