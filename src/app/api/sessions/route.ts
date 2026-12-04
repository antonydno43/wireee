import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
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
 * F19 — GET /api/sessions — active devices of the current user. The row whose
 * token_hash matches the presented session is flagged `current`.
 * Supabase-Auth mode answers gracefully with an empty list.
 */
export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) => {
    if (isSupabaseAuthConfigured()) {
      return json({ sessions: [], mode: 'supabase' });
    }

    const currentHash = resolveCurrentTokenHash(request);

    return withUser(auth.userId, async (db) => {
      const rows = await db.all<{
        id: string;
        user_agent: string;
        created_at: string;
        expires_at: string;
        token_hash: string;
      }>(
        'SELECT id, user_agent, created_at, expires_at, token_hash FROM sessions WHERE user_id = ? ORDER BY created_at DESC',
        auth.userId
      );

      return json({
        sessions: rows.map((s) => ({
          id: s.id,
          user_agent: s.user_agent || '',
          created_at: s.created_at,
          expires_at: s.expires_at,
          current: Boolean(currentHash) && s.token_hash === currentHash,
        })),
      });
    });
  });
}
