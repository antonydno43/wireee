import type { NextRequest } from 'next/server';
import { fail, json, withAuth } from '@/server/http';
import { withUser, dbBool } from '@/server/db';
import { isSupabaseAuthConfigured } from '@/server/middleware/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * F18 — POST /api/auth/2fa/status (auth required) → { enabled: boolean }.
 */
export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) => {
    if (isSupabaseAuthConfigured()) {
      return fail(400, 'Two-factor authentication is managed by Supabase Auth in this deployment.');
    }

    return withUser(auth.userId, async (db) => {
      const user = await db.get<{ totp_enabled: number | boolean }>(
        'SELECT totp_enabled FROM users WHERE id = ?',
        auth.userId
      );
      return json({ enabled: dbBool(user?.totp_enabled) });
    });
  });
}
