import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';
import type { DbClient } from '@/server/db/types';
import { newId, nowIso, writeAuditLog } from '@/server/db/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** F06 — hard row cap per table, mirroring the executor's data_store_append. */
const DATA_STORE_ROW_CAP = 10000;

async function loadTable(db: DbClient, tableId: string, workspaceId: string) {
  return db.get<{ id: string; name: string }>(
    'SELECT id, name FROM data_store_tables WHERE id = ? AND workspace_id = ?',
    tableId,
    workspaceId
  );
}

/** GET /api/data-store/tables/[id]/rows?limit=50&before=<iso> — newest rows first. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const table = await loadTable(db, id, auth.workspaceId);
      if (!table) return fail(404, 'Table not found.');

      const searchParams = new URL(request.url).searchParams;
      const limit = Math.min(Math.max(Number(searchParams.get('limit') || 50) || 50, 1), 200);
      const before = searchParams.get('before') || '';

      const rows = before
        ? await db.all<{ id: string; data: unknown; created_at: string }>(
            'SELECT id, data, created_at FROM data_store_rows WHERE table_id = ? AND workspace_id = ? AND created_at < ? ORDER BY created_at DESC LIMIT ?',
            table.id,
            auth.workspaceId,
            before,
            limit
          )
        : await db.all<{ id: string; data: unknown; created_at: string }>(
            'SELECT id, data, created_at FROM data_store_rows WHERE table_id = ? AND workspace_id = ? ORDER BY created_at DESC LIMIT ?',
            table.id,
            auth.workspaceId,
            limit
          );

      return json({
        rows: rows.map((r) => ({
          id: r.id,
          data: parseJsonCol<Record<string, unknown>>(r.data, {}),
          created_at: r.created_at,
        })),
        has_more: rows.length === limit,
      });
    })
  );
}

/** POST /api/data-store/tables/[id]/rows { data } — append one row. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const table = await loadTable(db, id, auth.workspaceId);
      if (!table) return fail(404, 'Table not found.');

      const body = await parseJsonBody<unknown>(request);
      const parsed = z
        .object({ data: z.record(z.string(), z.unknown()) })
        .safeParse(body ?? {});
      if (!parsed.success) {
        return fail(400, 'Row data must be a JSON object.');
      }

      const rowId = newId();
      await db.run(
        'INSERT INTO data_store_rows (id, table_id, workspace_id, data, created_at) VALUES (?, ?, ?, ?, ?)',
        rowId,
        table.id,
        auth.workspaceId,
        JSON.stringify(parsed.data.data),
        nowIso()
      );

      // Enforce the per-table cap: prune the oldest rows beyond the cap.
      await db.run(
        `DELETE FROM data_store_rows WHERE table_id = ? AND id NOT IN (
           SELECT id FROM data_store_rows WHERE table_id = ? ORDER BY created_at DESC, id DESC LIMIT ?
         )`,
        table.id,
        table.id,
        DATA_STORE_ROW_CAP
      );

      await writeAuditLog(db, auth.workspaceId, auth.userId, 'data_store.row_appended', 'data_store_row', rowId, {
        table: table.name,
      });

      return json({ id: rowId, data: parsed.data.data, created_at: nowIso() }, 201);
    })
  );
}

/** DELETE /api/data-store/tables/[id]/rows — clear all rows of the table. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const table = await loadTable(db, id, auth.workspaceId);
      if (!table) return fail(404, 'Table not found.');

      const result = await db.run(
        'DELETE FROM data_store_rows WHERE table_id = ? AND workspace_id = ?',
        table.id,
        auth.workspaceId
      );
      await writeAuditLog(db, auth.workspaceId, auth.userId, 'data_store.rows_cleared', 'data_store_table', table.id, {
        table: table.name,
        deleted: result.changes,
      });

      return json({ ok: true, deleted: result.changes });
    })
  );
}
