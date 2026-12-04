import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * F16 — GET /api/audit-logs?page=1&pageSize=50&action=&resource_type=&since=
 * Filterable, paginated audit trail with the actor email joined from users.
 */
export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const searchParams = new URL(request.url).searchParams;
      const page = Math.max(Number(searchParams.get('page') || 1) || 1, 1);
      const pageSize = Math.min(Math.max(Number(searchParams.get('pageSize') || 50) || 50, 1), 200);
      const action = (searchParams.get('action') || '').trim();
      const resourceType = (searchParams.get('resource_type') || '').trim();
      const since = (searchParams.get('since') || '').trim();

      const conditions: string[] = ['l.workspace_id = ?'];
      const params: unknown[] = [wsId];

      if (action) {
        conditions.push('l.action = ?');
        params.push(action);
      }
      if (resourceType) {
        conditions.push('l.resource_type = ?');
        params.push(resourceType);
      }
      if (since) {
        conditions.push('l.created_at >= ?');
        params.push(since);
      }
      const whereSql = conditions.join(' AND ');

      const totalRow = await db.get<{ cnt: number | string | bigint }>(
        `SELECT COUNT(*) AS cnt FROM audit_logs l WHERE ${whereSql}`,
        ...params
      );

      const rows = await db.all<{
        id: string;
        action: string;
        resource_type: string;
        resource_id: string | null;
        metadata: unknown;
        actor_email: string | null;
        created_at: string;
      }>(
        `SELECT l.id, l.action, l.resource_type, l.resource_id, l.metadata, u.email AS actor_email, l.created_at
         FROM audit_logs l
         LEFT JOIN users u ON u.id = l.actor_user_id
         WHERE ${whereSql}
         ORDER BY l.created_at DESC
         LIMIT ? OFFSET ?`,
        ...params,
        pageSize,
        (page - 1) * pageSize
      );

      return json({
        logs: rows.map((r) => ({
          id: r.id,
          action: r.action,
          resource_type: r.resource_type,
          resource_id: r.resource_id,
          metadata: parseJsonCol<Record<string, unknown>>(r.metadata, {}),
          actor_email: r.actor_email,
          created_at: r.created_at,
        })),
        page,
        page_size: pageSize,
        total: Number(totalRow?.cnt || 0),
      });
    })
  );
}
