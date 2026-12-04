import type { NextRequest } from 'next/server';
import { fail, json, withAuth } from '@/server/http';
import { withUser, dbBool } from '@/server/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * F15 — GET /api/workspace — the caller's workspace settings (pause state,
 * retention, timezone, guided tour).
 */
export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const ws = await db.get<{
        id: string;
        name: string;
        timezone: string;
        default_retention_days: number;
        paused: number | boolean;
        guided_tour_completed: number | boolean;
        guided_tour_completed_at: string | null;
        created_at: string;
        updated_at: string;
      }>(
        'SELECT id, name, timezone, default_retention_days, paused, guided_tour_completed, guided_tour_completed_at, created_at, updated_at FROM workspaces WHERE id = ?',
        auth.workspaceId
      );
      if (!ws) return fail(404, 'Workspace not found.');

      return json({
        workspace: {
          id: ws.id,
          name: ws.name,
          timezone: ws.timezone,
          default_retention_days: ws.default_retention_days,
          paused: dbBool(ws.paused),
          guided_tour_completed: dbBool(ws.guided_tour_completed),
          guided_tour_completed_at: ws.guided_tour_completed_at,
          created_at: ws.created_at,
          updated_at: ws.updated_at,
        },
      });
    })
  );
}
