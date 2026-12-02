import type { NextFunction, Request, Response } from 'express';
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { hashApiKey } from '../security/crypto';

export interface AuthContext {
  userId: string;
  email: string;
  fullName: string;
  workspaceId: string;
  workspaceName: string;
  workspaceTimezone: string;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export const SESSION_COOKIE_NAME = 'flowstudio_session';

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function isHttpsRequest(req?: Request): boolean {
  if (!req) return process.env.NODE_ENV === 'production';
  const xfProto = req.headers['x-forwarded-proto'];
  if (typeof xfProto === 'string' && xfProto.split(',')[0].trim() === 'https') {
    return true;
  }
  return Boolean(req.secure);
}

export function setSessionCookie(res: Response, rawToken: string, req?: Request): void {
  const isHttps = isHttpsRequest(req);
  res.cookie(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    secure: isHttps,
    sameSite: isHttps ? 'none' : 'lax',
    ...(isHttps ? { partitioned: true } : {}),
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

export function clearSessionCookie(res: Response, req?: Request): void {
  const isHttps = isHttpsRequest(req);
  res.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: isHttps,
    sameSite: isHttps ? 'none' : 'lax',
    ...(isHttps ? { partitioned: true } : {}),
    path: '/',
  });
}

export function resolveAuthFromRequest(
  db: DatabaseSync,
  req: Request
): AuthContext | null {
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const authHeader = req.headers.authorization;
  const bearerToken = authHeader?.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : undefined;

  const rawToken = bearerToken || cookieToken;
  if (!rawToken) return null;

  // Check API key first if prefixed with fs_live_
  if (rawToken.startsWith('fs_live_')) {
    const keyHash = hashApiKey(rawToken);
    const keyRow = db
      .prepare(
        `SELECT w.id AS workspace_id, w.name AS workspace_name, w.timezone, u.id AS user_id, u.email, u.full_name, k.id AS key_id
         FROM api_keys k
         JOIN workspaces w ON w.id = k.workspace_id
         JOIN users u ON u.id = w.owner_user_id
         WHERE k.key_hash = ? AND k.revoked_at IS NULL`
      )
      .get(keyHash) as Record<string, string> | undefined;

    if (!keyRow) return null;
    db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(
      new Date().toISOString(),
      keyRow.key_id
    );
    return {
      userId: keyRow.user_id,
      email: keyRow.email,
      fullName: keyRow.full_name,
      workspaceId: keyRow.workspace_id,
      workspaceName: keyRow.workspace_name,
      workspaceTimezone: keyRow.timezone,
    };
  }

  const tokenHash = hashSessionToken(rawToken);
  const row = db
    .prepare(
      `SELECT s.expires_at, u.id AS user_id, u.email, u.full_name, w.id AS workspace_id, w.name AS workspace_name, w.timezone
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN workspaces w ON w.owner_user_id = u.id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as Record<string, string> | undefined;

  if (!row) return null;
  if (Date.parse(row.expires_at) < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }

  return {
    userId: row.user_id,
    email: row.email,
    fullName: row.full_name,
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name,
    workspaceTimezone: row.timezone,
  };
}

export function requireAuth(db: DatabaseSync) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ctx = resolveAuthFromRequest(db, req);
    if (!ctx) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    req.auth = ctx;
    next();
  };
}

const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(keyPrefix: string, maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();
    const bucket = rateBuckets.get(key);
    if (!bucket || bucket.resetAt < now) {
      rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    bucket.count++;
    if (bucket.count > maxRequests) {
      return res.status(429).json({ error: 'Rate limit exceeded. Please retry shortly.' });
    }
    next();
  };
}
