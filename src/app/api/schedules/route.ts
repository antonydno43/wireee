import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser, dbBool } from '@/server/db';
import type { DbRow } from '@/server/db/types';
import { newId, nowIso } from '@/server/db/store';
import { validateCronAndComputeNext } from '@/server/scheduler/dispatcher';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const createScheduleSchema = z.object({
  workflow_id: z.string().min(1),
  cron_expression: z.string().min(5),
  timezone: z.string().default('Asia/Kolkata'),
  enabled: z.boolean().default(true),
});

export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const schedules = await db.all<DbRow>(
        `SELECT s.*, w.name AS workflow_name, w.status AS workflow_status
         FROM schedules s
         JOIN workflows w ON w.id = s.workflow_id
         WHERE s.workspace_id = ?
         ORDER BY s.created_at DESC`,
        auth.workspaceId
      );
      return json({
        schedules: schedules.map((s) => ({
          ...s,
          enabled: dbBool(s.enabled),
        })),
        cronEndpoint: '/api/internal/scheduler/dispatch',
        cronSecretConfigured: Boolean(process.env.CRON_SECRET?.trim()),
      });
    })
  );
}

export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const body = await parseJsonBody<unknown>(request);
      if (body === null) return fail(400, 'Invalid schedule payload.');
      const parsed = createScheduleSchema.safeParse(body);
      if (!parsed.success) return fail(400, 'Invalid schedule payload.');

      const wf = await db.get<{
        id: string;
        published_version_id: string | null;
        current_draft_version_id: string | null;
      }>(
        'SELECT id, published_version_id, current_draft_version_id FROM workflows WHERE id = ? AND workspace_id = ?',
        parsed.data.workflow_id,
        auth.workspaceId
      );
      if (!wf) return fail(404, 'Workflow not found.');

      const cronCheck = validateCronAndComputeNext(parsed.data.cron_expression, parsed.data.timezone);
      if (!cronCheck.valid) return fail(400, cronCheck.error || 'Invalid cron expression or timezone.');

      const id = newId();
      await db.run(
        `INSERT INTO schedules (id, workspace_id, workflow_id, workflow_version_id, cron_expression, timezone, next_run_at, enabled, origin, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?)`,
        id,
        auth.workspaceId,
        wf.id,
        wf.published_version_id || wf.current_draft_version_id,
        parsed.data.cron_expression.trim(),
        parsed.data.timezone,
        cronCheck.nextRunAt,
        parsed.data.enabled,
        nowIso()
      );

      return json({ id, next_run_at: cronCheck.nextRunAt }, 201);
    })
  );
}
