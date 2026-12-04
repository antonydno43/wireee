import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json } from '@/server/http';
import { withUser } from '@/server/db';
import { getPasswordReset } from '@/server/db/rpc';
import { nowIso } from '@/server/db/store';
import { hashApiKey, hashPassword } from '@/server/security/crypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Read the JSON request body; an empty body parses as `{}` (Express parity). */
async function readJsonBody<T>(request: NextRequest): Promise<T | null> {
  try {
    const raw = await request.text();
    if (!raw.trim()) return {} as T;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function POST(request: NextRequest) {
  const schema = z.object({
    token: z.string().min(10),
    password: z.string().min(8),
  });
  const rawBody = await readJsonBody<unknown>(request);
  if (rawBody === null) return fail(400, 'Invalid request body.');
  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) return fail(400, 'Valid token and password (8+ chars) required.');

  const row = await getPasswordReset(hashApiKey(parsed.data.token));

  if (!row || row.used_at || Date.parse(row.expires_at) < Date.now()) {
    return fail(400, 'Reset token is invalid or expired.');
  }

  const now = nowIso();
  try {
    await withUser(row.user_id, async (db) => {
      await db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hashPassword(parsed.data.password), now, row.user_id);
      await db.run('UPDATE password_resets SET used_at = ? WHERE id = ?', now, row.id);
      await db.run('DELETE FROM sessions WHERE user_id = ?', row.user_id);
    });
    return json({ ok: true });
  } catch (err) {
    console.error('[api] reset-password error:', err);
    return fail(500, 'Internal server error.');
  }
}
