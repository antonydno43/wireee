import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { getWorkspacePlan, getWorkspaceUsage } from '@/server/api-helpers';
import { PLAN_CATALOG } from '@/config/brand';
import { isRazorpayConfigured } from '@/server/billing/razorpay';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const { plan, subscription } = await getWorkspacePlan(db, auth.workspaceId);
      const usage = await getWorkspaceUsage(db, auth.workspaceId);
      return json({
        plans: Object.values(PLAN_CATALOG),
        currentPlan: plan,
        subscription,
        usage,
        razorpayConfigured: isRazorpayConfigured(),
      });
    })
  );
}
