import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      await db.run('DELETE FROM workflow_folders WHERE id = ? AND workspace_id = ?', id, auth.workspaceId);
      return json({ ok: true });
    })
  );
}
