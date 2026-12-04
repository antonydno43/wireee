import type { NextRequest } from 'next/server';
import crypto from 'node:crypto';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { newId, nowIso, writeAuditLog } from '@/server/db/store';
import { requireWorkspaceRole } from '@/server/api-guards';
import { hashApiKey } from '@/server/security/crypto';
import { sendMemberInvitationEmail } from '@/server/notifications/resend-notifier';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Max pending invitations per workspace (spec F02). */
const MAX_PENDING_INVITATIONS = 20;
const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function appUrl(): string {
  return process.env.APP_URL?.trim() || 'http://localhost:3000';
}

/** POST /api/members/invite — create an invitation + email the raw token link. */
export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const guard = await requireWorkspaceRole(auth, db, 'admin');
      if (guard) return guard;

      const wsId = auth.workspaceId;
      const body = await parseJsonBody<unknown>(request);
      const parsed = z
        .object({
          email: z.string().email(),
          role: z.enum(['admin', 'editor', 'viewer']),
        })
        .safeParse(body ?? {});
      if (!parsed.success) {
        return fail(400, 'A valid email and role (admin/editor/viewer) are required.');
      }

      const email = parsed.data.email.trim().toLowerCase();
      const workspace = await db.get<{ name: string; owner_email: string }>(
        `SELECT w.name, u.email AS owner_email
         FROM workspaces w JOIN users u ON u.id = w.owner_user_id
         WHERE w.id = ?`,
        wsId
      );
      if (!workspace) return fail(404, 'Workspace not found.');

      if (workspace.owner_email.toLowerCase() === email) {
        return fail(409, 'The workspace owner is already an admin.');
      }

      const existingMember = await db.get<{ id: string }>(
        `SELECT m.id FROM workspace_members m JOIN users u ON u.id = m.user_id
         WHERE m.workspace_id = ? AND u.email = ?`,
        wsId,
        email
      );
      if (existingMember) {
        return fail(409, 'This user is already a member of the workspace.');
      }

      const pendingCount = await db.get<{ cnt: number | string }>(
        `SELECT COUNT(*) AS cnt FROM workspace_invitations WHERE workspace_id = ? AND status = 'pending'`,
        wsId
      );
      if (Number(pendingCount?.cnt || 0) >= MAX_PENDING_INVITATIONS) {
        return fail(403, `Invitation limit reached (${MAX_PENDING_INVITATIONS} pending).`);
      }

      // Re-inviting an email with a pending invitation replaces the old link.
      await db.run(
        `UPDATE workspace_invitations SET status = 'revoked' WHERE workspace_id = ? AND email = ? AND status = 'pending'`,
        wsId,
        email
      );

      // Raw token is emailed once and only its SHA-256 hash is stored.
      const rawToken = `inv_${crypto.randomBytes(16).toString('hex')}`;
      const now = nowIso();
      const invitationId = newId();
      await db.run(
        `INSERT INTO workspace_invitations (id, workspace_id, email, role, token_hash, status, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`,
        invitationId,
        wsId,
        email,
        parsed.data.role,
        hashApiKey(rawToken),
        new Date(Date.now() + INVITATION_TTL_MS).toISOString(),
        now
      );

      const inviteUrl = `${appUrl()}/#/login?invite=${rawToken}`;
      await sendMemberInvitationEmail({
        db,
        workspaceId: wsId,
        to: email,
        workspaceName: workspace.name,
        inviteUrl,
      });

      await writeAuditLog(db, wsId, auth.userId, 'member.invited', 'workspace_invitation', invitationId, {
        email,
        role: parsed.data.role,
      });

      const invitation = {
        id: invitationId,
        email,
        role: parsed.data.role,
        status: 'pending',
        expires_at: new Date(Date.now() + INVITATION_TTL_MS).toISOString(),
        created_at: now,
      };

      // Without a configured Resend key no email can go out — surface the raw
      // invite URL once so the owner can deliver it manually.
      if (!process.env.RESEND_API_KEY?.trim()) {
        return json({ invitation, invite_url: inviteUrl }, 201);
      }
      return json({ invitation }, 201);
    })
  );
}
