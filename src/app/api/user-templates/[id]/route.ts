import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';
import { nowIso, writeAuditLog } from '@/server/db/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const updateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(500).optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
});

/** PATCH /api/user-templates/[id]. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const template = await db.get<{
        id: string;
        name: string;
        description: string;
        tags: unknown;
      }>('SELECT id, name, description, tags FROM user_templates WHERE id = ? AND workspace_id = ?', id, auth.workspaceId);
      if (!template) return fail(404, 'Template not found.');

      const body = await parseJsonBody<unknown>(request);
      const parsed = updateSchema.safeParse(body ?? {});
      if (!parsed.success) {
        return fail(400, parsed.error.issues[0]?.message || 'Invalid template update.');
      }

      const nextTags =
        parsed.data.tags !== undefined ? parsed.data.tags : parseJsonCol<string[]>(template.tags, []);
      await db.run(
        'UPDATE user_templates SET name = ?, description = ?, tags = ?, updated_at = ? WHERE id = ? AND workspace_id = ?',
        parsed.data.name !== undefined ? parsed.data.name : template.name,
        parsed.data.description !== undefined ? parsed.data.description : template.description,
        JSON.stringify(nextTags),
        nowIso(),
        template.id,
        auth.workspaceId
      );
      await writeAuditLog(db, auth.workspaceId, auth.userId, 'template.updated', 'user_template', template.id, {
        name: parsed.data.name !== undefined ? parsed.data.name : template.name,
      });

      return json({ ok: true });
    })
  );
}

/** DELETE /api/user-templates/[id]. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const template = await db.get<{ id: string }>(
        'SELECT id FROM user_templates WHERE id = ? AND workspace_id = ?',
        id,
        auth.workspaceId
      );
      if (!template) return fail(404, 'Template not found.');

      await db.run('DELETE FROM user_templates WHERE id = ? AND workspace_id = ?', template.id, auth.workspaceId);
      await writeAuditLog(db, auth.workspaceId, auth.userId, 'template.deleted', 'user_template', template.id, {});

      return json({ ok: true });
    })
  );
}
