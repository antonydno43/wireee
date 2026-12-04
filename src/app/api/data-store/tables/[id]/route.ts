import type { NextRequest } from 'next/server';
import { fail, json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { writeAuditLog } from '@/server/db/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** DELETE /api/data-store/tables/[id] — drop a table and all of its rows. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const table = await db.get<{ id: string; name: string }>(
        'SELECT id, name FROM data_store_tables WHERE id = ? AND workspace_id = ?',
        id,
        auth.workspaceId
      );
      if (!table) return fail(404, 'Table not found.');

      await db.run('DELETE FROM data_store_tables WHERE id = ? AND workspace_id = ?', table.id, auth.workspaceId);
      await writeAuditLog(db, auth.workspaceId, auth.userId, 'data_store.table_deleted', 'data_store_table', table.id, {
        name: table.name,
      });

      return json({ ok: true });
    })
  );
}
