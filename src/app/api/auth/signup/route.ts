import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, rateLimit } from '@/server/http';
import { withUser } from '@/server/db';
import { getLoginUser } from '@/server/db/rpc';
import { getCurrentBillingPeriod, newId, nowIso, writeAuditLog } from '@/server/db/store';
import { setSessionCookie } from '@/server/middleware/auth';
import { generateRandomToken, hashApiKey, hashPassword } from '@/server/security/crypto';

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
  const limited = rateLimit(request, 'auth', 20, 60_000);
  if (limited) return limited;

  const schema = z.object({
    email: z.string().email(),
    password: z.string().min(8),
    fullName: z.string().min(1).max(100),
    timezone: z.string().optional(),
  });
  const rawBody = await readJsonBody<unknown>(request);
  if (rawBody === null) return fail(400, 'Invalid request body.');
  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    return fail(400, parsed.error.issues[0]?.message || 'Invalid signup input.');
  }

  const email = parsed.data.email.trim().toLowerCase();
  const existing = await getLoginUser(email);
  if (existing) {
    return fail(409, 'An account with this email already exists.');
  }

  const userId = newId();
  const workspaceId = newId();
  const now = nowIso();
  const tz = parsed.data.timezone || 'Asia/Kolkata';
  const rawToken = generateRandomToken(32);
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  try {
    await withUser(userId, async (db) => {
      await db.run(
        'INSERT INTO users (id, email, full_name, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        userId,
        email,
        parsed.data.fullName.trim(),
        hashPassword(parsed.data.password),
        now,
        now
      );

      await db.run(
        'INSERT INTO workspaces (id, owner_user_id, name, timezone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        workspaceId,
        userId,
        `${parsed.data.fullName.trim()}'s Workspace`,
        tz,
        now,
        now
      );

      const { start, end } = getCurrentBillingPeriod();
      await db.run(
        'INSERT INTO billing_subscriptions (id, workspace_id, plan_id, status, current_period_start, current_period_end, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        newId(),
        workspaceId,
        'free',
        'active',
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
          'INSERT INTO notification_preferences (id, workspace_id, notification_type, enabled, created_at) VALUES (?, ?, ?, ?, ?)',
          newId(),
          workspaceId,
          ntype,
          enabled,
          now
        );
      }

      await db.run(
        'INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
        newId(),
        userId,
        hashApiKey(rawToken),
        expiresAt,
        now
      );

      await writeAuditLog(db, workspaceId, userId, 'user.signup', 'workspace', workspaceId);
    });

    const response = json(
      {
        token: rawToken,
        user: {
          id: userId,
          email,
          full_name: parsed.data.fullName.trim(),
          avatar_url: null,
          workspace: {
            id: workspaceId,
            name: `${parsed.data.fullName.trim()}'s Workspace`,
            timezone: tz,
            guided_tour_completed: false,
          },
        },
      },
      201
    );
    setSessionCookie(response, rawToken, request);
    return response;
  } catch (err) {
    return fail(500, err instanceof Error ? err.message : 'Signup failed.');
  }
}
