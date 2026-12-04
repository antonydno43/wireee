import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { newId, nowIso } from '@/server/db/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const preferenceSchema = z.object({
  notification_type: z.string().min(1),
  enabled: z.boolean(),
});

export async function PATCH(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const body = await parseJsonBody<unknown>(request);
      if (body === null) return fail(400, 'Invalid preference.');
      const parsed = preferenceSchema.safeParse(body);
      if (!parsed.success) return fail(400, 'Invalid preference.');

      await db.run(
        `INSERT INTO notification_preferences (id, workspace_id, notification_type, enabled, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(workspace_id, notification_type) DO UPDATE SET enabled = excluded.enabled`,
        newId(),
        auth.workspaceId,
        parsed.data.notification_type,
        parsed.data.enabled,
        nowIso()
      );
      return json({ ok: true });
    })
  );
}
