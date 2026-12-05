import type { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { isPostgresMode, withSystem, withUser } from '../db';
import {
  authenticateApiKey,
  authenticateSession,
  getLoginUser,
  resolveSupabaseIdentityBySub,
  type SupabaseIdentityRow,
} from '../db/rpc';
import {
  getCurrentBillingPeriod,
  newId as genId,
  nowIso as nowIsoFn,
  writeAuditLog,
} from '../db/store';
import { hashApiKey } from '../security/crypto';

/**
 * Dual-mode authentication:
 *
 *  1. PRODUCTION (Supabase configured): signups and logins go through
 *     Supabase Auth — the user receives Supabase's built-in signup
 *     confirmation email, and the SPA calls the API with the Supabase
 *     access token (Bearer JWT). The token is verified server-side and the
 *     Supabase identity is linked (and auto-provisioned once) to the app's
 *     own `users` row, which drives the RLS `app.user_id` context.
 *
 *  2. LOCAL / SELF-HOST (no Supabase env): the app's own session auth
 *     (scrypt passwords, SHA-256 session tokens, `fs_live_` API keys).
 *
 * `fs_live_` API keys work in BOTH modes.
 */

export interface AuthContext {
  userId: string;
  email: string;
  fullName: string;
  workspaceId: string;
  workspaceName: string;
  workspaceTimezone: string;
  authVia: 'session' | 'api_key' | 'supabase';
}

export const SESSION_COOKIE_NAME = 'flowstudio_session';

export function isSupabaseAuthConfigured(): boolean {
  return Boolean(
    process.env.SUPABASE_AUTH_URL?.trim() ||
      (process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() && process.env.SUPABASE_SECRET_KEY?.trim())
  );
}

function looksLikeJwt(token: string): boolean {
  const parts = token.split('.');
  return parts.length === 3 && parts.every((p) => p.length > 0);
}

let serviceClient: ReturnType<typeof createClient> | null = null;

function getSupabaseServiceClient(): ReturnType<typeof createClient> | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SECRET_KEY?.trim();
  if (!url || !serviceKey) return null;
  if (!serviceClient) {
    serviceClient = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return serviceClient;
}

interface SupabaseIdentity {
  sub: string;
  email: string;
  fullName: string;
}

async function verifySupabaseToken(rawToken: string): Promise<SupabaseIdentity | null> {
  const client = getSupabaseServiceClient();
  if (!client) return null;
  try {
    const { data, error } = await client.auth.getUser(rawToken);
    if (error || !data.user?.email) return null;
    const meta = (data.user.user_metadata || {}) as Record<string, unknown>;
    const fullName =
      (typeof meta.full_name === 'string' && meta.full_name) ||
      (typeof meta.name === 'string' && meta.name) ||
      '';
    return { sub: data.user.id, email: data.user.email, fullName };
  } catch {
    return null;
  }
}

/** Link a verified Supabase identity to the app user (auto-provision on first login). */
async function resolveSupabaseIdentity(identity: SupabaseIdentity): Promise<AuthContext | null> {
  try {
    return await linkSupabaseIdentity(identity);
  } catch (err) {
    // Actionable misconfiguration report: Supabase Auth is configured but the
    // server fell back to the SQLite database, whose directory is READ-ONLY on
    // serverless hosts (Vercel) — every identity lookup would crash with an
    // opaque EROFS/EACCES. Production identity requires the Postgres
    // DATABASE_URL (see docs/DEPLOYMENT.md §1.3). A self-hosted box with a
    // writable SQLite directory is unaffected and never reaches this branch.
    const code = (err as NodeJS.ErrnoException | null)?.code;
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    if (
      !isPostgresMode() &&
      (code === 'EROFS' || code === 'EACCES' || msg.includes('read-only file system'))
    ) {
      throw new Error(
        'Supabase Auth is configured but the server fell back to the local SQLite database, ' +
          'whose directory is READ-ONLY on serverless hosts (Vercel) — every identity lookup ' +
          'would crash with an opaque EROFS/EACCES. Production identity requires the Supabase ' +
          'Postgres backend: set NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SECRET_KEY (zero-config ' +
          'connection — run migration 0004, docs/DEPLOYMENT.md §1.3) or a postgres:// ' +
          'DATABASE_URL as server environment variables.'
      );
    }
    throw err;
  }
}

async function linkSupabaseIdentity(identity: SupabaseIdentity): Promise<AuthContext | null> {
  // 1. Already linked (lookup by Supabase subject). This is a PRE-IDENTITY
  //    lookup (the caller's app identity is what we are determining), so it
  //    must go through the SECURITY DEFINER function from migration 0003 —
  //    a raw `withSystem` read is RLS-blocked (app.user_id unset → fail
  //    closed) and would ALWAYS return nothing, causing endless
  //    re-provisioning attempts that die on the users_email_key UNIQUE
  //    constraint (the /api/auth/me 500). If 0003 is not applied yet, fall
  //    through to the email path instead of crashing.
  let linked: SupabaseIdentityRow | null = null;
  try {
    linked = await resolveSupabaseIdentityBySub(identity.sub);
  } catch (err) {
    console.error('[auth] resolve_supabase_identity lookup failed:', err);
  }
  if (linked) {
    return {
      userId: linked.user_id,
      email: linked.email,
      fullName: linked.full_name,
      workspaceId: linked.workspace_id,
      workspaceName: linked.workspace_name,
      workspaceTimezone: linked.workspace_timezone,
      authVia: 'supabase',
    };
  }

  // 2. Email linkage (keeps local accounts when Supabase is enabled later).
  //    getLoginUser is itself a SECURITY DEFINER pre-identity lookup, so it
  //    sees the row regardless of RLS; the link UPDATE runs under
  //    withUser(userId) where `SET LOCAL app.user_id` makes it RLS-visible.
  const byEmail = await getLoginUser(identity.email.toLowerCase());
  if (byEmail) {
    const linkedByEmail = await withUser(byEmail.id, async (db) => {
      await db.run('UPDATE users SET supabase_user_id = ? WHERE id = ?', identity.sub, byEmail.id);
      return db.get<{
        id: string;
        name: string;
        timezone: string;
      }>('SELECT id, name, timezone FROM workspaces WHERE owner_user_id = ?', byEmail.id);
    });
    if (!linkedByEmail) return null;
    return {
      userId: byEmail.id,
      email: byEmail.email,
      fullName: byEmail.full_name,
      workspaceId: linkedByEmail.id,
      workspaceName: linkedByEmail.name,
      workspaceTimezone: linkedByEmail.timezone,
      authVia: 'supabase',
    };
  }

  // 3. Provision a brand-new app user + personal workspace. Everything runs
  //    inside ONE withUser(newUserId) transaction: `SET LOCAL
  //    app.user_id = <new id>` is the RLS signup contract from migration 0001
  //    (users.id / workspaces.owner_user_id WITH CHECK predicates pass), and
  //    the closing SELECT also runs inside that scope so RLS can actually see
  //    the rows just inserted (a withSystem re-select would fail closed and
  //    return null — the old bug).
  const newUserId = genId();
  const workspaceId = genId();
  const now = nowIsoFn();
  const workspace = await withUser(newUserId, async (db) => {
    await db.run(
      `INSERT INTO users (id, email, full_name, password_hash, email_verified, supabase_user_id, created_at, updated_at)
       VALUES (?, ?, ?, '', 1, ?, ?, ?)`,
      newUserId,
      identity.email.toLowerCase(),
      identity.fullName,
      identity.sub,
      now,
      now
    );
    await db.run(
      `INSERT INTO workspaces (id, owner_user_id, name, timezone, created_at, updated_at)
       VALUES (?, ?, 'Personal Workspace', 'Asia/Kolkata', ?, ?)`,
      workspaceId,
      newUserId,
      now,
      now
    );

    // Parity with the /api/auth/signup route: every new workspace starts with
    // an active free-plan billing subscription and the default notification
    // preferences (RLS passes — the workspace row exists in this transaction).
    const { start, end } = getCurrentBillingPeriod();
    await db.run(
      `INSERT INTO billing_subscriptions (id, workspace_id, plan_id, status, current_period_start, current_period_end, created_at, updated_at)
       VALUES (?, ?, 'free', 'active', ?, ?, ?, ?)`,
      genId(),
      workspaceId,
      start,
      end,
      now,
      now
    );
    const defaultPrefs: Array<[string, boolean]> = [
      ['execution_failed', true],
      ['execution_succeeded', false],
      ['integration_auth_expired', true],
      ['usage_limit_reached', true],
      ['billing_status_changed', true],
    ];
    for (const [ntype, enabled] of defaultPrefs) {
      await db.run(
        `INSERT INTO notification_preferences (id, workspace_id, notification_type, enabled, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        genId(),
        workspaceId,
        ntype,
        enabled,
        now
      );
    }
    await writeAuditLog(db, workspaceId, newUserId, 'user.signup', 'workspace', workspaceId);

    return db.get<{ id: string; name: string; timezone: string }>(
      'SELECT id, name, timezone FROM workspaces WHERE id = ?',
      workspaceId
    );
  });

  if (!workspace) return null;
  return {
    userId: newUserId,
    email: identity.email.toLowerCase(),
    fullName: identity.fullName,
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    workspaceTimezone: workspace.timezone,
    authVia: 'supabase',
  };
}

export async function resolveAuthFromRequest(request: NextRequest): Promise<AuthContext | null> {
  const authHeader = request.headers.get('authorization');
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
  const cookieToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const rawToken = bearerToken || cookieToken;
  if (!rawToken) return null;

  // 1. API keys (fs_live_*) — both modes
  if (rawToken.startsWith('fs_live_')) {
    const keyHash = hashApiKey(rawToken);
    const row = await authenticateApiKey(keyHash);
    if (!row) return null;
    await withUser(row.user_id, (db) =>
      db.run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', nowIsoFn(), row.key_id)
    );
    return {
      userId: row.user_id,
      email: row.email,
      fullName: row.full_name,
      workspaceId: row.workspace_id,
      workspaceName: row.workspace_name,
      workspaceTimezone: row.workspace_timezone,
      authVia: 'api_key',
    };
  }

  // 2. Supabase JWT (production identity)
  if (isSupabaseAuthConfigured() && looksLikeJwt(rawToken)) {
    const identity = await verifySupabaseToken(rawToken);
    if (identity) {
      const ctx = await resolveSupabaseIdentity(identity);
      if (ctx) return ctx;
    }
    // Not a valid Supabase token — fall through to the local session check
    // (a session token is opaque, so it never looks like a JWT anyway).
  }

  // 3. Local session token
  const tokenHash = hashApiKey(rawToken);
  const row = await authenticateSession(tokenHash);
  if (!row) return null;
  if (Date.parse(row.expires_at) < Date.now()) {
    await withSystem((db) => db.run('DELETE FROM sessions WHERE token_hash = ?', tokenHash));
    return null;
  }
  return {
    userId: row.user_id,
    email: row.email,
    fullName: row.full_name,
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name,
    workspaceTimezone: row.workspace_timezone,
    authVia: 'session',
  };
}

// ---------------------------------------------------------------------------
// Session cookies (local session mode)
// ---------------------------------------------------------------------------

function isHttpsRequest(request: NextRequest): boolean {
  if (process.env.NODE_ENV === 'production') return true;
  const xfProto = request.headers.get('x-forwarded-proto');
  return Boolean(xfProto && xfProto.split(',')[0].trim() === 'https');
}

export function setSessionCookie(
  response: NextResponse,
  rawToken: string,
  request: NextRequest
): void {
  const isHttps = isHttpsRequest(request);
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: rawToken,
    httpOnly: true,
    secure: isHttps,
    sameSite: isHttps ? 'none' : 'lax',
    ...(isHttps ? { partitioned: true } : {}),
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

export function clearSessionCookie(
  response: NextResponse,
  request: NextRequest
): void {
  const isHttps = isHttpsRequest(request);
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: '',
    httpOnly: true,
    secure: isHttps,
    sameSite: isHttps ? 'none' : 'lax',
    ...(isHttps ? { partitioned: true } : {}),
    maxAge: 0,
    path: '/',
  });
}

export type { NextRequest, NextResponse };
