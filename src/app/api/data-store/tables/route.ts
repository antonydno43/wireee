import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { newId, nowIso, writeAuditLog } from '@/server/db/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/data-store/tables — tables with live row counts. */
export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const tables = await db.all<{
        id: string;
        name: string;
        description: string;
        row_count: number | string | bigint;
        created_at: string;
      }>(
        `SELECT t.id, t.name, t.description, t.created_at,
                (SELECT COUNT(*) FROM data_store_rows r WHERE r.table_id = t.id) AS row_count
         FROM data_store_tables t
         WHERE t.workspace_id = ?
         ORDER BY t.created_at DESC`,
        auth.workspaceId
      );

      return json({
        tables: tables.map((t) => ({
          id: t.id,
          name: t.name,
          description: t.description,
          row_count: Number(t.row_count || 0),
          created_at: t.created_at,
        })),
      });
    })
  );
}

/** POST /api/data-store/tables — create a table. */
export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const body = await parseJsonBody<unknown>(request);
      const parsed = z
        .object({
          name: z.string().trim().min(1).max(120),
          description: z.string().max(500).optional(),
        })
        .safeParse(body ?? {});
      if (!parsed.success) return fail(400, 'A table name is required.');

      const existing = await db.get<{ id: string }>(
        'SELECT id FROM data_store_tables WHERE workspace_id = ? AND name = ?',
        auth.workspaceId,
        parsed.data.name
      );
      if (existing) return fail(409, 'A table with this name already exists.');

      const id = newId();
      await db.run(
        `INSERT INTO data_store_tables (id, workspace_id, name, description, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        id,
        auth.workspaceId,
        parsed.data.name,
        parsed.data.description || '',
        nowIso()
      );

      await writeAuditLog(db, auth.workspaceId, auth.userId, 'data_store.table_created', 'data_store_table', id, {
        name: parsed.data.name,
      });

      return json(
        { id, name: parsed.data.name, description: parsed.data.description || '', row_count: 0 },
        201
      );
    })
  );
}
