import type { NextRequest } from 'next/server';
import { withAuth, fail, json } from '@/server/http';
import { withUser, dbBool } from '@/server/db';
import type { DbRow } from '@/server/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const wf = await db.get<{ id: string }>(
        'SELECT id FROM workflows WHERE id = ? AND workspace_id = ?',
        id,
        wsId
      );
      if (!wf) return fail(404, 'Workflow not found.');

      const hook = await db.get<{
        id: string;
        public_identifier: string;
        enabled: number | boolean;
        created_at: string;
      }>(
        'SELECT id, public_identifier, enabled, created_at FROM webhook_endpoints WHERE workflow_id = ? AND workspace_id = ?',
        wf.id,
        wsId
      );

      const recentDeliveries = hook
        ? await db.all<DbRow>(
            `SELECT id, execution_id, method, status_code, received_at
             FROM webhook_deliveries
             WHERE webhook_endpoint_id = ? AND workspace_id = ?
             ORDER BY received_at DESC
             LIMIT 10`,
            hook.id,
            wsId
          )
        : [];

      return json({
        webhook: hook
          ? {
              public_identifier: hook.public_identifier,
              enabled: dbBool(hook.enabled),
              path: `/api/webhooks/${hook.public_identifier}`,
            }
          : null,
        recentDeliveries,
      });
    })
  );
}
