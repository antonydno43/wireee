import type { NextRequest } from 'next/server';
import crypto from 'node:crypto';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { newId, nowIso, writeAuditLog } from '@/server/db/store';
import { createInAppNotification } from '@/server/notifications/resend-notifier';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function appUrl(): string {
  return process.env.APP_URL?.trim() || 'http://localhost:3000';
}

/** POST /api/workflows/[id]/share — create (or replace) the public share link. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const wf = await db.get<{
        id: string;
        name: string;
        published_version_id: string | null;
        current_draft_version_id: string | null;
      }>(
        'SELECT id, name, published_version_id, current_draft_version_id FROM workflows WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL',
        id,
        wsId
      );
      if (!wf) return fail(404, 'Workflow not found.');

      const body = await parseJsonBody<{ allow_execution_stats?: boolean }>(request);
      const parsed = z
        .object({ allow_execution_stats: z.boolean().optional() })
        .safeParse(body ?? {});
      if (!parsed.success) return fail(400, 'Invalid request body.');

      const versionId = wf.published_version_id || wf.current_draft_version_id;
      if (!versionId) return fail(400, 'Workflow has no version to share.');

      const token = `sh_${crypto.randomBytes(16).toString('hex')}`;
      const now = nowIso();

      // One active share per workflow — revoke the previous link on re-create.
      await db.run(
        'UPDATE workflow_shares SET revoked_at = ? WHERE workflow_id = ? AND workspace_id = ? AND revoked_at IS NULL',
        now,
        wf.id,
        wsId
      );
      await db.run(
        `INSERT INTO workflow_shares (id, workspace_id, workflow_id, version_id, share_token, allow_execution_stats, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        newId(),
        wsId,
        wf.id,
        versionId,
        token,
        parsed.data.allow_execution_stats === true,
        now
      );

      await writeAuditLog(db, wsId, auth.userId, 'share.created', 'workflow_share', wf.id, {
        workflow_id: wf.id,
        token,
      });
      await createInAppNotification(
        db,
        wsId,
        'share_created',
        'Share link created',
        `Public share link created for workflow "${wf.name}".`,
        `#/share/${token}`
      );

      return json({ share: { token, url: `${appUrl()}/#/share/${token}` } }, 201);
    })
  );
}

/** DELETE /api/workflows/[id]/share — revoke the active share link. */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const wf = await db.get<{ id: string }>(
        'SELECT id FROM workflows WHERE id = ? AND workspace_id = ?',
        id,
        wsId
      );
      if (!wf) return fail(404, 'Workflow not found.');

      const result = await db.run(
        'UPDATE workflow_shares SET revoked_at = ? WHERE workflow_id = ? AND workspace_id = ? AND revoked_at IS NULL',
        nowIso(),
        wf.id,
        wsId
      );

      await writeAuditLog(db, wsId, auth.userId, 'share.revoked', 'workflow_share', wf.id, {
        workflow_id: wf.id,
        revoked: result.changes,
      });
      return json({ ok: true });
    })
  );
}
