import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { nowIso, writeAuditLog } from '@/server/db/store';
import { requireWorkspaceRole } from '@/server/api-guards';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * F15 — POST /api/workspace/pause { paused: boolean } (admin only).
 * Dispatcher skips schedules of paused workspaces; webhook ingress answers
 * 503; manual runs stay allowed.
 */
export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const guard = await requireWorkspaceRole(auth, db, 'admin');
      if (guard) return guard;

      const body = await parseJsonBody<unknown>(request);
      const parsed = z.object({ paused: z.boolean() }).safeParse(body ?? {});
      if (!parsed.success) return fail(400, 'A boolean `paused` flag is required.');

      await db.run(
        'UPDATE workspaces SET paused = ?, updated_at = ? WHERE id = ?',
        parsed.data.paused,
        nowIso(),
        auth.workspaceId
      );
      await writeAuditLog(db, auth.workspaceId, auth.userId, 'workspace.pause_toggled', 'workspace', auth.workspaceId, {
        paused: parsed.data.paused,
      });

      return json({ workspace: { paused: parsed.data.paused } });
    })
  );
}
