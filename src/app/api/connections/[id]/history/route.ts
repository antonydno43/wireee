import type { NextRequest } from 'next/server';
import { fail, json, withAuth } from '@/server/http';
import { withUser, dbBool } from '@/server/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * F14 — GET /api/connections/[id]/history — last 50 auto/manual test results,
 * newest first.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const connection = await db.get<{ id: string }>(
        'SELECT id FROM connections WHERE id = ? AND workspace_id = ?',
        id,
        auth.workspaceId
      );
      if (!connection) return fail(404, 'Connection not found.');

      const rows = await db.all<{
        id: string;
        connection_id: string;
        success: number | boolean;
        error: string | null;
        latency_ms: number | null;
        tested_at: string;
      }>(
        'SELECT id, connection_id, success, error, latency_ms, tested_at FROM connection_test_history WHERE connection_id = ? AND workspace_id = ? ORDER BY tested_at DESC LIMIT 50',
        connection.id,
        auth.workspaceId
      );

      return json({
        history: rows.map((r) => ({
          id: r.id,
          connection_id: r.connection_id,
          success: dbBool(r.success),
          error: r.error,
          latency_ms: r.latency_ms,
          tested_at: r.tested_at,
        })),
      });
    })
  );
}
