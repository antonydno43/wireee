import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser, dbBool } from '@/server/db';
import { nowIso, writeAuditLog } from '@/server/db/store';
import { encryptCredentialPayload, maskSecret } from '@/server/security/crypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const updateSchema = z.object({
  value: z.string().min(1).max(10000),
});

/** PATCH /api/variables/[id] — rotate the stored value. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const row = await db.get<{ id: string; name: string; is_secret: number | boolean }>(
        'SELECT id, name, is_secret FROM workspace_variables WHERE id = ? AND workspace_id = ?',
        id,
        auth.workspaceId
      );
      if (!row) return fail(404, 'Variable not found.');

      const body = await parseJsonBody<unknown>(request);
      const parsed = updateSchema.safeParse(body ?? {});
      if (!parsed.success) return fail(400, 'A non-empty value is required.');

      const now = nowIso();
      await db.run(
        'UPDATE workspace_variables SET encrypted_value = ?, masked_hint = ?, updated_at = ? WHERE id = ? AND workspace_id = ?',
        encryptCredentialPayload({ value: parsed.data.value }),
        maskSecret(parsed.data.value),
        now,
        row.id,
        auth.workspaceId
      );

      await writeAuditLog(db, auth.workspaceId, auth.userId, 'variable.updated', 'workspace_variable', row.id, {
        name: row.name,
      });

      return json({
        ok: true,
        variable: {
          id: row.id,
          name: row.name,
          masked_hint: maskSecret(parsed.data.value),
          is_secret: dbBool(row.is_secret),
          updated_at: now,
        },
      });
    })
  );
}

/** DELETE /api/variables/[id]. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const row = await db.get<{ id: string; name: string }>(
        'SELECT id, name FROM workspace_variables WHERE id = ? AND workspace_id = ?',
        id,
        auth.workspaceId
      );
      if (!row) return fail(404, 'Variable not found.');

      await db.run('DELETE FROM workspace_variables WHERE id = ? AND workspace_id = ?', row.id, auth.workspaceId);
      await writeAuditLog(db, auth.workspaceId, auth.userId, 'variable.deleted', 'workspace_variable', row.id, {
        name: row.name,
      });

      return json({ ok: true });
    })
  );
}
