import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * F02 — list workspace members + pending invitations (owner/admin view).
 * Member emails/full names are joined from users (users_members SELECT policy
 * in Postgres exposes exactly the workspace's members).
 */
export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;

      const members = await db.all<{
        id: string;
        user_id: string;
        email: string | null;
        full_name: string | null;
        role: string;
        created_at: string;
      }>(
        `SELECT m.id, m.user_id, u.email, u.full_name, m.role, m.created_at
         FROM workspace_members m
         LEFT JOIN users u ON u.id = m.user_id
         WHERE m.workspace_id = ?
         ORDER BY m.created_at ASC`,
        wsId
      );

      const invitations = await db.all<{
        id: string;
        email: string;
        role: string;
        status: string;
        expires_at: string | null;
        created_at: string;
      }>(
        `SELECT id, email, role, status, expires_at, created_at
         FROM workspace_invitations
         WHERE workspace_id = ?
         ORDER BY created_at DESC`,
        wsId
      );

      return json({
        members: members.map((m) => ({
          id: m.id,
          user_id: m.user_id,
          email: m.email || '',
          full_name: m.full_name || '',
          role: m.role,
          created_at: m.created_at,
        })),
        invitations,
      });
    })
  );
}
