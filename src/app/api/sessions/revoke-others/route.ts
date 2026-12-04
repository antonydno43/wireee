import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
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
 * F19 — POST /api/sessions/revoke-others — revoke every session of the user
 * EXCEPT the presented one. (Static `revoke-others` wins over [id].)
 */
export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) => {
    if (isSupabaseAuthConfigured()) {
      return json({ ok: true, mode: 'supabase' });
    }

    const currentHash = resolveCurrentTokenHash(request);

    return withUser(auth.userId, async (db) => {
      const result = await db.run(
        'DELETE FROM sessions WHERE user_id = ? AND (? IS NULL OR token_hash != ?)',
        auth.userId,
        currentHash,
        currentHash
      );
      await writeAuditLog(db, auth.workspaceId, auth.userId, 'session.revoked_others', 'session', null, {
        revoked: result.changes,
      });

      return json({ ok: true, revoked: result.changes });
    });
  });
}
