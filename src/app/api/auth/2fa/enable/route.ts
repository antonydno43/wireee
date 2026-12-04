import type { NextRequest } from 'next/server';
import crypto from 'node:crypto';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { newId, nowIso, writeAuditLog } from '@/server/db/store';
import { decryptCredentialPayload, hashApiKey } from '@/server/security/crypto';
import { isSupabaseAuthConfigured } from '@/server/middleware/auth';
import { verifyTotpCode } from '@/server/security/totp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Unambiguous recovery-code alphabet (no 0/O/1/I/L). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const RECOVERY_CODE_COUNT = 8;

/** 8 random chars rendered as `xxxx-xxxx`; hashed in canonical (no dash) form. */
function generateRecoveryCode(): { raw: string; code_hash: string } {
  let body = '';
  const bytes = crypto.randomBytes(RECOVERY_CODE_COUNT * 2);
  for (let i = 0; body.length < RECOVERY_CODE_COUNT; i++) {
    body += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  const raw = `${body.slice(0, 4)}-${body.slice(4)}`;
  return { raw, code_hash: hashApiKey(body) };
}

/**
 * F18 — POST /api/auth/2fa/enable { code } (auth required).
 *
 * Verifies the 6-digit code against the stored (encrypted) secret, flips
 * totp_enabled and returns 8 one-time recovery codes — shown exactly once.
 */
export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) => {
    if (isSupabaseAuthConfigured()) {
      return fail(400, 'Two-factor authentication is managed by Supabase Auth in this deployment.');
    }

    const body = await parseJsonBody<unknown>(request);
    const parsed = z.object({ code: z.string().min(6).max(10) }).safeParse(body ?? {});
    if (!parsed.success) return fail(400, 'A 6-digit verification code is required.');

    return withUser(auth.userId, async (db) => {
      const user = await db.get<{ totp_secret: string | null; totp_enabled: number | boolean }>(
        'SELECT totp_secret, totp_enabled FROM users WHERE id = ?',
        auth.userId
      );
      if (!user?.totp_secret) {
        return fail(400, 'Start two-factor setup first.');
      }

      let secret = '';
      try {
        const decrypted = decryptCredentialPayload(String(user.totp_secret));
        secret = typeof decrypted.secret === 'string' ? decrypted.secret : '';
      } catch {
        return fail(400, 'Stored two-factor secret could not be decrypted. Restart setup.');
      }
      if (!secret) {
        return fail(400, 'Stored two-factor secret is invalid. Restart setup.');
      }

      if (!verifyTotpCode(secret, parsed.data.code)) {
        return fail(400, 'Invalid verification code.');
      }

      await db.run(
        'UPDATE users SET totp_enabled = TRUE, updated_at = ? WHERE id = ?',
        nowIso(),
        auth.userId
      );

      // Fresh set of one-time recovery codes (re-enabling regenerates them).
      await db.run('DELETE FROM user_recovery_codes WHERE user_id = ?', auth.userId);
      const recoveryCodes: string[] = [];
      const now = nowIso();
      for (let i = 0; i < RECOVERY_CODE_COUNT; i++) {
        const code = generateRecoveryCode();
        recoveryCodes.push(code.raw);
        await db.run(
          'INSERT INTO user_recovery_codes (id, user_id, code_hash, created_at) VALUES (?, ?, ?, ?)',
          newId(),
          auth.userId,
          code.code_hash,
          now
        );
      }

      await writeAuditLog(db, auth.workspaceId, auth.userId, '2fa.enabled', 'user', auth.userId, {});

      return json({ recovery_codes: recoveryCodes });
    });
  });
}
