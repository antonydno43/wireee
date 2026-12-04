import { isPostgresMode, callPgFunction, withSystem } from './index';
import type { DbRow } from './types';
import { hashApiKey } from '../security/crypto';

/**
 * Pre-identity (and public) lookups — server/db/rpc.ts.
 *
 * These lookups run BEFORE the caller's identity is known (or with no
 * identity at all — public share/gate/webhook/invitation links), so they
 * cannot be RLS-scoped. On Postgres every one of them goes through a
 * SECURITY DEFINER function created by migrations 0001/0002 (REVOKEd from
 * PUBLIC/anon/authenticated, EXECUTE granted only to the app role); on
 * SQLite the identical SQL runs directly (no RLS to bypass locally).
 *
 * Every function returns `null` / `false` when nothing resolves — callers
 * treat that as "not found", never as an error.
 */

/** First result row helper. */
async function pgOne<T extends DbRow>(fn: string, args: unknown[]): Promise<T | null> {
  const rows = await callPgFunction<T>(fn, args);
  return rows.length > 0 ? rows[0] : null;
}

// ---------------------------------------------------------------------------
// Session & API-key authentication (middleware/auth.ts)
// ---------------------------------------------------------------------------

export type AuthSessionRow = {
  user_id: string;
  email: string;
  full_name: string;
  workspace_id: string;
  workspace_name: string;
  workspace_timezone: string;
  expires_at: string;
}

/** Resolve a SHA-256-hashed session token to its user + workspace. */
export async function authenticateSession(tokenHash: string): Promise<AuthSessionRow | null> {
  if (isPostgresMode()) {
    return pgOne<AuthSessionRow>('public.authenticate_session', [tokenHash]);
  }
  return withSystem(async (db) => {
    const row = await db.get<AuthSessionRow>(
      `SELECT u.id AS user_id, u.email, u.full_name, w.id AS workspace_id,
              w.name AS workspace_name, w.timezone AS workspace_timezone, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN workspaces w ON w.owner_user_id = u.id
       WHERE s.token_hash = ?`,
      tokenHash
    );
    return row ?? null;
  });
}

export type SupabaseIdentityRow = {
  user_id: string;
  email: string;
  full_name: string;
  workspace_id: string;
  workspace_name: string;
  workspace_timezone: string;
}

/**
 * Resolve a verified Supabase Auth subject (auth.users id — the JWT was already
 * validated server-side) to its application user + personal workspace.
 * Pre-identity lookup: on Postgres it goes through the SECURITY DEFINER
 * function from migration 0003 (RLS cannot scope it — the app identity is what
 * we are determining); on SQLite the identical SQL runs directly (no RLS
 * locally). Returns null when the subject is not linked yet (first login).
 */
export async function resolveSupabaseIdentityBySub(
  sub: string
): Promise<SupabaseIdentityRow | null> {
  if (isPostgresMode()) {
    return pgOne<SupabaseIdentityRow>('public.resolve_supabase_identity', [sub]);
  }
  return withSystem(async (db) => {
    const row = await db.get<SupabaseIdentityRow>(
      `SELECT u.id AS user_id, u.email, u.full_name, w.id AS workspace_id,
              w.name AS workspace_name, w.timezone AS workspace_timezone
       FROM users u
       JOIN workspaces w ON w.owner_user_id = u.id
       WHERE u.supabase_user_id = ?`,
      sub
    );
    return row ?? null;
  });
}

export type AuthApiKeyRow = {
  key_id: string;
  user_id: string;
  email: string;
  full_name: string;
  workspace_id: string;
  workspace_name: string;
  workspace_timezone: string;
}

/** Resolve a SHA-256-hashed `fs_live_` API key to its user + workspace. */
export async function authenticateApiKey(keyHash: string): Promise<AuthApiKeyRow | null> {
  if (isPostgresMode()) {
    return pgOne<AuthApiKeyRow>('public.authenticate_api_key', [keyHash]);
  }
  return withSystem(async (db) => {
    const row = await db.get<AuthApiKeyRow>(
      `SELECT k.id AS key_id, u.id AS user_id, u.email, u.full_name,
              w.id AS workspace_id, w.name AS workspace_name, w.timezone AS workspace_timezone
       FROM api_keys k
       JOIN workspaces w ON w.id = k.workspace_id
       JOIN users u ON u.id = w.owner_user_id
       WHERE k.key_hash = ? AND k.revoked_at IS NULL`,
      keyHash
    );
    return row ?? null;
  });
}

// ---------------------------------------------------------------------------
// Login / password reset / 2FA (auth routes)
// ---------------------------------------------------------------------------

export type LoginUserRow = {
  id: string;
  email: string;
  full_name: string;
  password_hash: string;
}

/** Look up a login candidate by (already lowercased) email — pre-identity. */
export async function getLoginUser(email: string): Promise<LoginUserRow | null> {
  const normalized = email.trim().toLowerCase();
  if (isPostgresMode()) {
    return pgOne<LoginUserRow>('public.get_login_user', [normalized]);
  }
  return withSystem(async (db) => {
    const row = await db.get<LoginUserRow>(
      'SELECT id, email, full_name, password_hash FROM users WHERE lower(email) = ?',
      normalized
    );
    return row ?? null;
  });
}

export type PasswordResetRow = {
  id: string;
  user_id: string;
  expires_at: string;
  used_at: string | null;
}

/** Resolve a SHA-256-hashed password-reset token (caller checks expiry/used). */
export async function getPasswordReset(tokenHash: string): Promise<PasswordResetRow | null> {
  if (isPostgresMode()) {
    return pgOne<PasswordResetRow>('public.get_password_reset', [tokenHash]);
  }
  return withSystem(async (db) => {
    const row = await db.get<PasswordResetRow>(
      'SELECT id, user_id, expires_at, used_at FROM password_resets WHERE token_hash = ?',
      tokenHash
    );
    return row ?? null;
  });
}

export type TotpStateRow = {
  user_id: string;
  totp_secret: string;
  totp_enabled: boolean | number;
}

/** Resolve the TOTP challenge state for a login email (enabled users only). */
export async function getTotpState(email: string): Promise<TotpStateRow | null> {
  const normalized = email.trim().toLowerCase();
  if (isPostgresMode()) {
    return pgOne<TotpStateRow>('public.get_totp_state', [normalized]);
  }
  return withSystem(async (db) => {
    const row = await db.get<TotpStateRow>(
      `SELECT id AS user_id, totp_secret, totp_enabled FROM users
       WHERE lower(email) = ? AND totp_enabled = TRUE AND totp_secret IS NOT NULL`,
      normalized
    );
    return row ?? null;
  });
}

/**
 * Consume a one-time recovery code (SHA-256 hash of the canonical uppercase
 * form). Returns true when an unused matching code existed and was consumed.
 */
export async function consumeRecoveryCode(userId: string, codeHash: string): Promise<boolean> {
  if (isPostgresMode()) {
    const rows = await callPgFunction<{ consume_recovery_code: boolean }>(
      'public.consume_recovery_code',
      [userId, codeHash]
    );
    return Boolean(rows[0]?.consume_recovery_code);
  }
  return withSystem(async (db) => {
    const result = await db.run(
      'DELETE FROM user_recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL',
      userId,
      codeHash
    );
    return result.changes > 0;
  });
}

// ---------------------------------------------------------------------------
// Public links (no auth — the token IS the authorization)
// ---------------------------------------------------------------------------

export type PublicShareRow = {
  token: string;
  workflow_name: string;
  description: string;
  created_at: string;
  allow_execution_stats: boolean | number;
  version_id: string | null;
  workflow_id: string;
  graph_definition: string | DbRow | null;
  owner_user_id: string;
}

/** Resolve a public workflow share (revoked shares / deleted workflows never resolve). */
export async function getPublicShare(token: string): Promise<PublicShareRow | null> {
  if (isPostgresMode()) {
    return pgOne<PublicShareRow>('public.get_public_share', [token]);
  }
  return withSystem(async (db) => {
    const row = await db.get<PublicShareRow>(
      `SELECT sh.share_token AS token, w.name AS workflow_name, w.description,
              sh.created_at, sh.allow_execution_stats, sh.version_id, sh.workflow_id,
              v.graph_definition, ws.owner_user_id
       FROM workflow_shares sh
       JOIN workflows w ON w.id = sh.workflow_id AND w.deleted_at IS NULL
       JOIN workspaces ws ON ws.id = sh.workspace_id
       LEFT JOIN workflow_versions v ON v.id = sh.version_id
       WHERE sh.share_token = ? AND sh.revoked_at IS NULL`,
      token
    );
    return row ?? null;
  });
}

/** Row shape of `resolve_public_gate` (migrations 0002) in both dialects. */
export type PublicGateRow = {
  id: string;
  workspace_id: string;
  execution_id: string;
  node_id: string;
  status: string;
  approver_email: string | null;
  note: string | null;
  decided_at: string | null;
  created_at: string;
  owner_user_id: string;
}

/**
 * Resolve a PENDING approval gate by its RAW `gt_` token (the token from the
 * email link is hashed with the app's SHA-256 hex convention). Only pending
 * gates resolve here — decided gates answer 404 pre-identity.
 */
export async function resolvePublicGate(rawToken: string): Promise<PublicGateRow | null> {
  if (isPostgresMode()) {
    return pgOne<PublicGateRow>('public.resolve_public_gate', [rawToken]);
  }
  return withSystem(async (db) => {
    const row = await db.get<PublicGateRow>(
      `SELECT g.id, g.workspace_id, g.execution_id, g.node_id, g.status, g.approver_email,
              g.note, g.decided_at, g.created_at, ws.owner_user_id
       FROM execution_gates g
       JOIN executions e ON e.id = g.execution_id
       JOIN workspaces ws ON ws.id = e.workspace_id
       WHERE g.token_hash = ? AND g.status = 'pending'`,
      hashApiKey(rawToken)
    );
    return row ?? null;
  });
}

export type WebhookEndpointRow = {
  id: string;
  workspace_id: string;
  workflow_id: string;
  public_identifier: string;
  encrypted_signing_secret: string;
  enabled: boolean | number;
  owner_user_id: string;
}

/**
 * Resolve a webhook endpoint by its public identifier (pre-auth ingress).
 * Returns the row regardless of `enabled` — the caller owns that decision.
 */
export async function getWebhookEndpointByIdentifier(
  identifier: string
): Promise<WebhookEndpointRow | null> {
  if (isPostgresMode()) {
    return pgOne<WebhookEndpointRow>('public.get_webhook_endpoint_by_identifier', [identifier]);
  }
  return withSystem(async (db) => {
    const row = await db.get<WebhookEndpointRow>(
      `SELECT we.id, we.workspace_id, we.workflow_id, we.public_identifier,
              we.encrypted_signing_secret, we.enabled, ws.owner_user_id
       FROM webhook_endpoints we
       JOIN workspaces ws ON ws.id = we.workspace_id
       WHERE we.public_identifier = ?`,
      identifier
    );
    return row ?? null;
  });
}

export type OauthStateRow = {
  id: string;
  workspace_id: string;
  provider: string;
  owner_user_id: string;
}

/** Resolve a one-time OAuth state token (unexpired only). */
export async function resolveOauthState(stateToken: string): Promise<OauthStateRow | null> {
  if (isPostgresMode()) {
    return pgOne<OauthStateRow>('public.resolve_oauth_state', [stateToken]);
  }
  return withSystem(async (db) => {
    const row = await db.get<OauthStateRow>(
      `SELECT os.id, os.workspace_id, os.provider, ws.owner_user_id
       FROM oauth_states os
       JOIN workspaces ws ON ws.id = os.workspace_id
       WHERE os.state_token = ? AND os.expires_at > ?`,
      stateToken,
      new Date().toISOString()
    );
    return row ?? null;
  });
}

export type WorkspaceInvitationRow = {
  id: string;
  workspace_id: string;
  email: string;
  role: string;
  status: string;
  expires_at: string | null;
  created_at: string;
  owner_user_id: string;
}

/**
 * Resolve a workspace invitation by the SHA-256 hash of its raw invite token
 * (hashed app-side before calling). Any status — the caller validates
 * pending / unexpired / email-match.
 */
export async function resolveWorkspaceInvitation(
  tokenHash: string
): Promise<WorkspaceInvitationRow | null> {
  if (isPostgresMode()) {
    return pgOne<WorkspaceInvitationRow>('public.resolve_workspace_invitation', [tokenHash]);
  }
  return withSystem(async (db) => {
    const row = await db.get<WorkspaceInvitationRow>(
      `SELECT i.id, i.workspace_id, i.email, i.role, i.status, i.expires_at, i.created_at,
              ws.owner_user_id
       FROM workspace_invitations i
       JOIN workspaces ws ON ws.id = i.workspace_id
       WHERE i.token_hash = ?`,
      tokenHash
    );
    return row ?? null;
  });
}
