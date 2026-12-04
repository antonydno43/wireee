import type { NextRequest } from 'next/server';
import { json } from '@/server/http';
import { withUser } from '@/server/db';
import {
  clearSessionCookie,
  resolveAuthFromRequest,
  SESSION_COOKIE_NAME,
} from '@/server/middleware/auth';
import { hashApiKey } from '@/server/security/crypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Read the JSON body leniently; a missing body parses as {} (logout parity). */
async function readJsonBodyLenient(request: NextRequest): Promise<Record<string, unknown>> {
  try {
    const raw = await request.text();
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function POST(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  const cookieToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const rawToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : cookieToken;
  if (rawToken) {
    try {
      // Pre-auth table access is blocked by RLS in Postgres mode, so resolve
      // the caller first (this also prunes an expired session row, matching
      // the legacy unconditional DELETE of the token's session).
      const auth = await resolveAuthFromRequest(request);
      if (auth) {
        // E8 — { allDevices: true } deletes EVERY session of the user
        // (API keys are not sessions and stay untouched).
        const body = await readJsonBodyLenient(request);
        const allDevices = body.allDevices === true;
        await withUser(auth.userId, (db) => {
          if (allDevices) {
            return db.run('DELETE FROM sessions WHERE user_id = ?', auth.userId);
          }
          return db.run('DELETE FROM sessions WHERE token_hash = ?', hashApiKey(rawToken));
        });
      }
    } catch (err) {
      console.error('[api] logout error:', err);
      return json({ ok: false, error: 'Internal server error.' }, 500);
    }
  }
  const response = json({ ok: true });
  clearSessionCookie(response, request);
  return response;
}
