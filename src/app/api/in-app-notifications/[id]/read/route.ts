import type { NextRequest } from 'next/server';
import { fail, json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { nowIso } from '@/server/db/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** POST /api/in-app-notifications/[id]/read — mark one notification read. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const notification = await db.get<{ id: string }>(
        'SELECT id FROM in_app_notifications WHERE id = ? AND workspace_id = ?',
        id,
        auth.workspaceId
      );
      if (!notification) return fail(404, 'Notification not found.');

      await db.run('UPDATE in_app_notifications SET read_at = ? WHERE id = ?', nowIso(), notification.id);
      return json({ ok: true });
    })
  );
}
