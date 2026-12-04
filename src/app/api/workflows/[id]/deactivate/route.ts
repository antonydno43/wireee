import type { NextRequest } from 'next/server';
import { withAuth, json } from '@/server/http';
import { withUser } from '@/server/db';
import { nowIso } from '@/server/db/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      await db.run(
        "UPDATE workflows SET status = 'inactive', updated_at = ? WHERE id = ? AND workspace_id = ?",
        nowIso(),
        id,
        wsId
      );
      await db.run('UPDATE schedules SET enabled = FALSE WHERE workflow_id = ? AND workspace_id = ?', id, wsId);
      await db.run('UPDATE webhook_endpoints SET enabled = FALSE WHERE workflow_id = ? AND workspace_id = ?', id, wsId);
      return json({ ok: true, status: 'inactive' });
    })
  );
}
