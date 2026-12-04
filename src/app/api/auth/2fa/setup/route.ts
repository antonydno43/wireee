import type { NextRequest } from 'next/server';
import { fail, json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { nowIso, writeAuditLog } from '@/server/db/store';
import { encryptCredentialPayload } from '@/server/security/crypto';
import { isSupabaseAuthConfigured } from '@/server/middleware/auth';
import { buildOtpauthUrl, generateTotpSecretBase32 } from '@/server/security/totp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * F18 — POST /api/auth/2fa/setup (auth required).
 *
 * Generates a fresh base32 secret, stores it ENCRYPTED (AES-GCM via
 * encryptCredentialPayload) on the user row and returns it with the
 * otpauth:// URL. totp_enabled stays false until POST /2fa/enable verifies a
 * code. In Supabase-Auth deployments 2FA is managed by Supabase.
 */
export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) => {
    if (isSupabaseAuthConfigured()) {
      return fail(400, 'Two-factor authentication is managed by Supabase Auth in this deployment.');
    }

    return withUser(auth.userId, async (db) => {
      const secret = generateTotpSecretBase32();
      await db.run(
        'UPDATE users SET totp_secret = ?, updated_at = ? WHERE id = ?',
        encryptCredentialPayload({ secret }),
        nowIso(),
        auth.userId
      );

      await writeAuditLog(db, auth.workspaceId, auth.userId, '2fa.setup_started', 'user', auth.userId, {});

      return json({ secret, otpauth_url: buildOtpauthUrl(secret, auth.email) });
    });
  });
}
