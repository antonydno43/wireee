import type { NextRequest } from 'next/server';
import { fail, json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { writeAuditLog } from '@/server/db/store';
import { hashApiKey } from '@/server/security/crypto';
import { isSupabaseAuthConfigured, SESSION_COOKIE_NAME } from '@/server/middleware/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** SHA-256 of the presented raw token (Bearer or session cookie), if any. */
function resolveCurrentTokenHash(request: NextRequest): string | null {
  const authHeader = request.headers.get('authorization');
  const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const cookie = request.cookies.get(SESSION_COOKIE_NAME)?.value || '';
  const raw = bearer || cookie;
  return raw ? hashApiKey(raw) : null;
}

/**
 * F19 — DELETE /api/sessions/[id] — revoke one other session. Deleting the
 * CURRENT session is rejected (use logout instead).
 */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) => {
    if (isSupabaseAuthConfigured()) {
      return json({ ok: true, mode: 'supabase' });
    }

    const currentHash = resolveCurrentTokenHash(request);

    return withUser(auth.userId, async (db) => {
      const session = await db.get<{ id: string; token_hash: string }>(
        'SELECT id, token_hash FROM sessions WHERE id = ? AND user_id = ?',
        id,
        auth.userId
      );
      if (!session) return fail(404, 'Session not found.');
      if (currentHash && session.token_hash === currentHash) {
        return fail(400, 'Cannot revoke the current session. Use logout instead.');
      }

      await db.run('DELETE FROM sessions WHERE id = ? AND user_id = ?', session.id, auth.userId);
      await writeAuditLog(db, auth.workspaceId, auth.userId, 'session.revoked', 'session', session.id, {});

      return json({ ok: true });
    });
  });
}
