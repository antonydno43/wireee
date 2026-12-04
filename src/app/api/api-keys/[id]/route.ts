import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { nowIso } from '@/server/db/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const { id } = await params;
      await db.run('UPDATE api_keys SET revoked_at = ? WHERE id = ? AND workspace_id = ?', nowIso(), id, auth.workspaceId);
      return json({ ok: true });
    })
  );
}
