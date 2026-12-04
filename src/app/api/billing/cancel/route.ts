import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { nowIso, writeAuditLog } from '@/server/db/store';
import { requireWorkspaceRole } from '@/server/api-guards';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      // F02 — billing changes are owner/admin-only.
      const guard = await requireWorkspaceRole(auth, db, 'admin');
      if (guard) return guard;

      await db.run(
        "UPDATE billing_subscriptions SET plan_id = 'free', status = 'active', subscription_reference = NULL, updated_at = ? WHERE workspace_id = ?",
        nowIso(),
        auth.workspaceId
      );
      await writeAuditLog(db, auth.workspaceId, auth.userId, 'billing.cancelled', 'billing_subscription', auth.workspaceId, {});
      return json({ ok: true, planId: 'free' });
    })
  );
}
