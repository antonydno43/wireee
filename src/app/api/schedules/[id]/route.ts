import type { NextRequest } from 'next/server';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser, dbBool } from '@/server/db';
import type { DbRow } from '@/server/db/types';
import { validateCronAndComputeNext } from '@/server/scheduler/dispatcher';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const { id } = await params;
      const row = await db.get<DbRow>(
        'SELECT * FROM schedules WHERE id = ? AND workspace_id = ?',
        id,
        auth.workspaceId
      );
      if (!row) return fail(404, 'Schedule not found.');

      const body = (await parseJsonBody<Record<string, unknown>>(request)) ?? {};
      const cron = body.cron_expression ? String(body.cron_expression) : String(row.cron_expression);
      const tz = body.timezone ? String(body.timezone) : String(row.timezone);
      const enabled = body.enabled !== undefined ? Boolean(body.enabled) : dbBool(row.enabled);
      const calc = validateCronAndComputeNext(cron, tz);
      if (!calc.valid) return fail(400, calc.error || 'Invalid cron expression or timezone.');

      await db.run(
        'UPDATE schedules SET cron_expression = ?, timezone = ?, next_run_at = ?, enabled = ? WHERE id = ? AND workspace_id = ?',
        cron,
        tz,
        calc.nextRunAt,
        enabled,
        String(row.id),
        auth.workspaceId
      );

      return json({ ok: true, next_run_at: calc.nextRunAt });
    })
  );
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const { id } = await params;
      await db.run('DELETE FROM schedules WHERE id = ? AND workspace_id = ?', id, auth.workspaceId);
      return json({ ok: true });
    })
  );
}
