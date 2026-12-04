import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { nowIso, writeAuditLog } from '@/server/db/store';
import { decryptCredentialPayload, hashApiKey } from '@/server/security/crypto';
import { isSupabaseAuthConfigured } from '@/server/middleware/auth';
import { verifyTotpCode } from '@/server/security/totp';
import { consumeRecoveryCode } from '@/server/db/rpc';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function normalizeRecoveryCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * F18 — POST /api/auth/2fa/disable { code | recoveryCode } (auth required).
 *
 * Verifies either a TOTP code or consumes a one-time recovery code, then
 * clears the secret + enablement flag and deletes all recovery codes.
 */
export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) => {
    if (isSupabaseAuthConfigured()) {
      return fail(400, 'Two-factor authentication is managed by Supabase Auth in this deployment.');
    }

    const body = await parseJsonBody<unknown>(request);
    const parsed = z
      .object({
        code: z.string().optional(),
        recoveryCode: z.string().optional(),
      })
      .safeParse(body ?? {});
    if (!parsed.success) return fail(400, 'A verification code or recovery code is required.');
    if (!parsed.data.code && !parsed.data.recoveryCode) {
      return fail(400, 'A verification code or recovery code is required.');
    }

    return withUser(auth.userId, async (db) => {
      const user = await db.get<{ totp_secret: string | null; totp_enabled: number | boolean }>(
        'SELECT totp_secret, totp_enabled FROM users WHERE id = ?',
        auth.userId
      );
      if (!user || user.totp_enabled !== 1 && user.totp_enabled !== true) {
        return fail(400, 'Two-factor authentication is not enabled.');
      }

      let verified = false;

      if (parsed.data.code) {
        if (user.totp_secret) {
          try {
            const decrypted = decryptCredentialPayload(String(user.totp_secret));
            const secret = typeof decrypted.secret === 'string' ? decrypted.secret : '';
            if (secret && verifyTotpCode(secret, parsed.data.code)) {
              verified = true;
            }
          } catch {
            verified = false;
          }
        }
      }

      if (!verified && parsed.data.recoveryCode) {
        const canonical = normalizeRecoveryCode(parsed.data.recoveryCode);
        if (canonical.length > 0) {
          // Consume one-time recovery code (SECURITY DEFINER in Postgres).
          verified = await consumeRecoveryCode(auth.userId, hashApiKey(canonical));
        }
      }

      if (!verified) {
        return fail(400, 'Invalid verification code.');
      }

      await db.run(
        'UPDATE users SET totp_secret = NULL, totp_enabled = FALSE, updated_at = ? WHERE id = ?',
        nowIso(),
        auth.userId
      );
      await db.run('DELETE FROM user_recovery_codes WHERE user_id = ?', auth.userId);

      await writeAuditLog(db, auth.workspaceId, auth.userId, '2fa.disabled', 'user', auth.userId, {});

      return json({ ok: true });
    });
  });
}
