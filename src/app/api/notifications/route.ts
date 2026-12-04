import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser, dbBool } from '@/server/db';
import type { DbRow } from '@/server/db/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const preferences = await db.all<DbRow>(
        'SELECT notification_type, enabled FROM notification_preferences WHERE workspace_id = ?',
        auth.workspaceId
      );
      const deliveries = await db.all<DbRow>(
        'SELECT * FROM notification_deliveries WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 30',
        auth.workspaceId
      );
      return json({
        preferences: preferences.map((p) => ({
          notification_type: p.notification_type,
          enabled: dbBool(p.enabled),
        })),
        deliveries,
      });
    })
  );
}
