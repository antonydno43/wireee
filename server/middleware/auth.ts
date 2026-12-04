import type { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { withSystem, withUser } from '../db';
import { newId as genId, nowIso as nowIsoFn } from '../db/store';
import { authenticateApiKey, authenticateSession } from '../db/rpc';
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
  const existing = await withSystem((db) =>
    db.get<{
      user_id: string;
      email: string;
      full_name: string;
      workspace_id: string;
      workspace_name: string;
      workspace_timezone: string;
    }>(
      `SELECT u.id AS user_id, u.email, u.full_name, w.id AS workspace_id, w.name AS workspace_name, w.timezone AS workspace_timezone
       FROM users u
       JOIN workspaces w ON w.owner_user_id = u.id
       WHERE u.supabase_user_id = ?`,
      identity.sub
    )
  );
  if (existing) {
    return {
      userId: existing.user_id,
      email: existing.email,
      fullName: existing.full_name,
      workspaceId: existing.workspace_id,
      workspaceName: existing.workspace_name,
      workspaceTimezone: existing.workspace_timezone,
      authVia: 'supabase',
    };
  }

  // Fall back to email linkage (keeps local accounts when Supabase is enabled later)
  const byEmail = await withSystem((db) =>
    db.get<{ id: string; full_name: string }>(
      'SELECT id, full_name FROM users WHERE email = ?',
      identity.email.toLowerCase()
    )
  );
  if (byEmail) {
    await withUser(byEmail.id, (db) =>
      db.run('UPDATE users SET supabase_user_id = ? WHERE id = ?', identity.sub, byEmail.id)
    );
  } else {
    // Provision a brand-new app user + personal workspace (the RLS signup
    // contract: SET LOCAL app.user_id = <new id>, then insert both rows).
    const newUserId = genId();
    const now = nowIsoFn();
    await withUser(newUserId, async (db) => {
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
        genId(),
        newUserId,
        now,
        now
      );
    });
  }

  const resolved = await withSystem((db) =>
    db.get<{
      user_id: string;
      email: string;
      full_name: string;
      workspace_id: string;
      workspace_name: string;
      workspace_timezone: string;
    }>(
      `SELECT u.id AS user_id, u.email, u.full_name, w.id AS workspace_id, w.name AS workspace_name, w.timezone AS workspace_timezone
       FROM users u
       JOIN workspaces w ON w.owner_user_id = u.id
       WHERE u.supabase_user_id = ?`,
      identity.sub
    )
  );
  if (!resolved) return null;
  return {
    userId: resolved.user_id,
    email: resolved.email,
    fullName: resolved.full_name,
    workspaceId: resolved.workspace_id,
    workspaceName: resolved.workspace_name,
    workspaceTimezone: resolved.workspace_timezone,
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
