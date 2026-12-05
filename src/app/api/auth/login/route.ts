import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { apiErrorResponse, fail, json, rateLimit } from '@/server/http';
import { withUser } from '@/server/db';
import { consumeRecoveryCode, getLoginUser, getTotpState } from '@/server/db/rpc';
import { newId, nowIso, writeAuditLog } from '@/server/db/store';
import { setSessionCookie } from '@/server/middleware/auth';
import {
  decryptCredentialPayload,
  generateRandomToken,
  hashApiKey,
  verifyPassword,
} from '@/server/security/crypto';
import { verifyTotpCode } from '@/server/security/totp';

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
  const limited = rateLimit(request, 'auth', 25, 60_000);
  if (limited) return limited;

  const schema = z.object({
    email: z.string().email(),
    password: z.string().min(1),
    // F18 — optional two-factor challenge (required when totp_enabled).
    totpCode: z.string().optional(),
    recoveryCode: z.string().optional(),
  });
  const rawBody = await readJsonBody<unknown>(request);
  if (rawBody === null) return fail(400, 'Invalid request body.');
  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(400, 'Valid email and password are required.');
  }

  const email = parsed.data.email.trim().toLowerCase();
  let user: Awaited<ReturnType<typeof getLoginUser>>;
  try {
    user = await getLoginUser(email);
  } catch (err) {
    // DB connection failures (bad DATABASE_URL) must surface as an
    // actionable 503, not an opaque unhandled crash with an empty body.
    return apiErrorResponse(err, '[api] login lookup error:');
  }

  if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
    return fail(401, 'Invalid email or password.');
  }

  // F18 — two-factor challenge: when the user has TOTP enabled, a valid code
  // or an unused recovery code is REQUIRED before any session is issued.
  let totpState: Awaited<ReturnType<typeof getTotpState>>;
  try {
    totpState = await getTotpState(email);
  } catch (err) {
    return apiErrorResponse(err, '[api] login totp lookup error:');
  }
  if (totpState) {
    const needsTotp = () =>
      NextResponse.json(
        { error: 'Two-factor code required.', needs_totp: true },
        { status: 401 }
      );

    let verified = false;

    if (parsed.data.totpCode) {
      try {
        const decrypted = decryptCredentialPayload(String(totpState.totp_secret));
        const secret = typeof decrypted.secret === 'string' ? decrypted.secret : '';
        if (secret && verifyTotpCode(secret, parsed.data.totpCode)) {
          verified = true;
        }
      } catch {
        verified = false;
      }
    }

    if (!verified && parsed.data.recoveryCode) {
      // Recovery codes are entered as `xxxx-xxxx`; hashed canonically
      // (uppercase, separators stripped) — same form /2fa/enable stores.
      const canonical = parsed.data.recoveryCode.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (canonical.length > 0) {
        verified = await consumeRecoveryCode(totpState.user_id, hashApiKey(canonical));
      }
    }

    if (!verified) {
      return needsTotp();
    }
  }

  const rawToken = generateRandomToken(32);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const userAgent = request.headers.get('user-agent') ?? '';

  try {
    const session = await withUser(user.id, async (db) => {
      const account = await db.get<{
        id: string;
        email: string;
        full_name: string;
        avatar_url: string | null;
      }>('SELECT id, email, full_name, avatar_url FROM users WHERE id = ?', user.id);

      const workspace = await db.get<{
        id: string;
        name: string;
        timezone: string;
        default_retention_days: number;
        guided_tour_completed: number | boolean;
      }>(
        'SELECT id, name, timezone, default_retention_days, guided_tour_completed FROM workspaces WHERE owner_user_id = ?',
        user.id
      );

      if (!workspace) {
        return { account, workspace: null };
      }

      const sessionId = newId();
      try {
        await db.run(
          'INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)',
          sessionId,
          user.id,
          hashApiKey(rawToken),
          expiresAt,
          nowIso(),
          userAgent
        );
      } catch {
        // Older local SQLite schema without sessions.user_agent (0004).
        await db.run(
          'INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
          sessionId,
          user.id,
          hashApiKey(rawToken),
          expiresAt,
          nowIso()
        );
      }

      await writeAuditLog(db, workspace.id, user.id, 'user.login', 'session', null);
      return { account, workspace };
    });

    if (!session.workspace) {
      return fail(500, 'Personal workspace missing for account.');
    }

    const response = json({
      token: rawToken,
      user: {
        id: session.account?.id ?? user.id,
        email: session.account?.email ?? user.email,
        full_name: session.account?.full_name ?? user.full_name,
        avatar_url: session.account?.avatar_url ?? null,
        workspace: {
          ...session.workspace,
          guided_tour_completed: Boolean(session.workspace.guided_tour_completed),
        },
      },
    });
    setSessionCookie(response, rawToken, request);
    return response;
  } catch (err) {
    return apiErrorResponse(err, '[api] login error:');
  }
}
