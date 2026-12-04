import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * F07 — GET /api/in-app-notifications?limit=30&unread_only=0
 * Rows are created by the engine / notifier; this endpoint only reads.
 */
export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const searchParams = new URL(request.url).searchParams;
      const limit = Math.min(Math.max(Number(searchParams.get('limit') || 30) || 30, 1), 100);
      const unreadOnly = ['1', 'true'].includes((searchParams.get('unread_only') || '0').toLowerCase());

      const notifications = unreadOnly
        ? await db.all<Record<string, unknown>>(
            'SELECT id, type, title, body, link, read_at, created_at FROM in_app_notifications WHERE workspace_id = ? AND read_at IS NULL ORDER BY created_at DESC LIMIT ?',
            wsId,
            limit
          )
        : await db.all<Record<string, unknown>>(
            'SELECT id, type, title, body, link, read_at, created_at FROM in_app_notifications WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?',
            wsId,
            limit
          );

      const unreadRow = await db.get<{ cnt: number | string | bigint }>(
        'SELECT COUNT(*) AS cnt FROM in_app_notifications WHERE workspace_id = ? AND read_at IS NULL',
        wsId
      );

      return json({
        notifications: notifications.map((n) => ({
          id: String(n.id),
          type: String(n.type),
          title: String(n.title),
          body: String(n.body || ''),
          link: String(n.link || ''),
          read_at: n.read_at ? String(n.read_at) : null,
          read: Boolean(n.read_at),
          created_at: String(n.created_at),
        })),
        unread_count: Number(unreadRow?.cnt || 0),
      });
    })
  );
}
