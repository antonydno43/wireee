import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { nowIso } from '@/server/db/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/in-app-notifications/read-all — mark every unread notification of
 * the workspace as read. (Static `read-all` wins over the sibling [id] route,
 * so this is never captured as an id.)
 */
export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const result = await db.run(
        'UPDATE in_app_notifications SET read_at = ? WHERE workspace_id = ? AND read_at IS NULL',
        nowIso(),
        auth.workspaceId
      );
      return json({ ok: true, updated: result.changes });
    })
  );
}
