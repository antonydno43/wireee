import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { nowIso } from '@/server/db/store';
import { clearSessionCookie } from '@/server/middleware/auth';
import { hashPassword, verifyPassword } from '@/server/security/crypto';
import { requireWorkspaceRole } from '@/server/api-guards';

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

export async function PATCH(request: NextRequest) {
  return withAuth(request, async (auth) => {
    const schema = z.object({
      full_name: z.string().min(1).max(100).optional(),
      workspace_name: z.string().min(1).max(100).optional(),
      timezone: z.string().min(1).optional(),
      default_retention_days: z.number().int().min(1).max(365).optional(),
      // F20 — execution retention window (1..3650 days); alias of
      // default_retention_days for the new Settings retention input.
      retentionDays: z.number().int().min(1).max(3650).optional(),
      guided_tour_completed: z.boolean().optional(),
      current_password: z.string().optional(),
      new_password: z.string().min(8).optional(),
    });
    const rawBody = await readJsonBody<unknown>(request);
    if (rawBody === null) return fail(400, 'Invalid request body.');
    const parsed = schema.safeParse(rawBody);
    if (!parsed.success) {
      return fail(400, parsed.error.issues[0]?.message || 'Invalid account update.');
    }

    return withUser(auth.userId, async (db) => {
      const { userId, workspaceId } = auth;
      const now = nowIso();

      if (parsed.data.full_name) {
        await db.run('UPDATE users SET full_name = ?, updated_at = ? WHERE id = ?', parsed.data.full_name.trim(), now, userId);
      }
      if (
        parsed.data.workspace_name ||
        parsed.data.timezone ||
        parsed.data.default_retention_days !== undefined ||
        parsed.data.retentionDays !== undefined ||
        parsed.data.guided_tour_completed !== undefined
      ) {
        const ws = await db.get<{
          name: string;
          timezone: string;
          default_retention_days: number;
          guided_tour_completed: number | boolean;
          guided_tour_completed_at: string | null;
        }>(
          'SELECT name, timezone, default_retention_days, guided_tour_completed, guided_tour_completed_at FROM workspaces WHERE id = ?',
          workspaceId
        );
        if (!ws) {
          return fail(500, 'Personal workspace missing for account.');
        }
        const nextTourCompleted =
          parsed.data.guided_tour_completed !== undefined
            ? parsed.data.guided_tour_completed
            : ws.guided_tour_completed;
        const nextTourCompletedAt =
          parsed.data.guided_tour_completed !== undefined
            ? parsed.data.guided_tour_completed
              ? now
              : null
            : ws.guided_tour_completed_at;
        await db.run(
          'UPDATE workspaces SET name = ?, timezone = ?, default_retention_days = ?, guided_tour_completed = ?, guided_tour_completed_at = ?, updated_at = ? WHERE id = ?',
          parsed.data.workspace_name?.trim() || ws.name,
          parsed.data.timezone || ws.timezone,
          parsed.data.retentionDays ?? parsed.data.default_retention_days ?? ws.default_retention_days,
          nextTourCompleted,
          nextTourCompletedAt,
          now,
          workspaceId
        );
      }
      if (parsed.data.new_password) {
        const u = await db.get<{ password_hash: string }>(
          'SELECT password_hash FROM users WHERE id = ?',
          userId
        );
        if (!u || !parsed.data.current_password || !verifyPassword(parsed.data.current_password, u.password_hash)) {
          return fail(400, 'Current password is incorrect.');
        }
        await db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hashPassword(parsed.data.new_password), now, userId);
      }
      return json({ ok: true });
    });
  });
}

export async function DELETE(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      // F02 — account (workspace) deletion is an admin/owner-only action.
      const guard = await requireWorkspaceRole(auth, db, 'admin');
      if (guard) return guard;

      await db.run('DELETE FROM users WHERE id = ?', auth.userId);
      const response = json({ ok: true });
      clearSessionCookie(response, request);
      return response;
    })
  );
}
