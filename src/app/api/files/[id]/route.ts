import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { deleteFile } from '@/server/files/storage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const { id } = await params;
      const file = await db.get<{ storage_path: string }>(
        'SELECT storage_path FROM workspace_files WHERE id = ? AND workspace_id = ?',
        id,
        auth.workspaceId
      );
      if (file) {
        await deleteFile(file.storage_path);
        await db.run('DELETE FROM workspace_files WHERE id = ? AND workspace_id = ?', id, auth.workspaceId);
      }
      return json({ ok: true });
    })
  );
}
