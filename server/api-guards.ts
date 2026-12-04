import type { NextResponse } from 'next/server';
import type { AuthContext } from '@/server/middleware/auth';
import type { DbClient } from '@/server/db/types';
import { fail } from '@/server/http';

/**
 * F02 — app-level workspace role enforcement.
 *
 * The OWNER of a workspace is implicitly 'admin' (never stored in
 * workspace_members); everyone else resolves their role from the
 * workspace_members row. Under Postgres RLS the owner sees the workspaces row
 * (owner-scoped policy) while a member cannot — the fall-through membership
 * lookup then resolves via workspace_members_own (self-read SELECT policy).
 *
 * Returns a 403 NextResponse when the caller's role is below `minRole`, or
 * null when the caller may proceed.
 */
const ROLE_RANK: Record<'viewer' | 'editor' | 'admin', number> = {
  viewer: 1,
  editor: 2,
  admin: 3,
};

export async function requireWorkspaceRole(
  auth: AuthContext,
  db: DbClient,
  minRole: 'viewer' | 'editor' | 'admin'
): Promise<NextResponse | null> {
  let role: 'viewer' | 'editor' | 'admin' = 'viewer';

  const owned = await db.get<{ id: string }>(
    'SELECT id FROM workspaces WHERE id = ? AND owner_user_id = ?',
    auth.workspaceId,
    auth.userId
  );
  if (owned) {
    role = 'admin';
  } else {
    const membership = await db.get<{ role: string }>(
      'SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?',
      auth.workspaceId,
      auth.userId
    );
    if (membership && (membership.role === 'admin' || membership.role === 'editor' || membership.role === 'viewer')) {
      role = membership.role;
    }
  }

  if (ROLE_RANK[role] >= ROLE_RANK[minRole]) {
    return null;
  }
  if (role === 'viewer') {
    return fail(403, 'Viewer role is read-only.');
  }
  return fail(403, 'This action requires the admin role.');
}
