import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, rateLimit } from '@/server/http';
import { withUser } from '@/server/db';
import { getLoginUser } from '@/server/db/rpc';
import { newId, nowIso } from '@/server/db/store';
import { generateRandomToken, hashApiKey } from '@/server/security/crypto';
import { sendWorkspaceNotification } from '@/server/notifications/resend-notifier';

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
  const limited = rateLimit(request, 'auth', 10, 60_000);
  if (limited) return limited;

  const schema = z.object({ email: z.string().email() });
  const rawBody = await readJsonBody<unknown>(request);
  if (rawBody === null) return fail(400, 'Invalid request body.');
  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) return fail(400, 'Valid email is required.');

  const user = await getLoginUser(parsed.data.email.trim().toLowerCase());

  if (user) {
    const token = generateRandomToken(24);
    const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();

    try {
      await withUser(user.id, async (db) => {
        await db.run(
          'INSERT INTO password_resets (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
          newId(),
          user.id,
          hashApiKey(token),
          expiresAt,
          nowIso()
        );

        const ws = await db.get<{ id: string }>(
          'SELECT id FROM workspaces WHERE owner_user_id = ?',
          user.id
        );

        if (ws && process.env.RESEND_API_KEY?.trim()) {
          const appUrl = process.env.APP_URL || 'http://localhost:3000';
          await sendWorkspaceNotification(db, {
            workspaceId: ws.id,
            // Transactional security email: 'password_reset' has no preference row,
            // so it is never suppressed by notification preferences.
            notificationType: 'password_reset',
            subject: 'Flow Studio — Reset your password',
            htmlBody: `<p>Use this link to reset your password: <a href="${appUrl}/reset-password?token=${token}">Reset Password</a></p>`,
            textBody: `Reset your password at ${appUrl}/reset-password?token=${token}`,
          });
        }
      });
    } catch (err) {
      console.error('[api] forgot-password error:', err);
      return fail(500, 'Internal server error.');
    }
  }

  return json({
    ok: true,
    message: 'If an account matches that email, a password reset instruction has been issued.',
  });
}
