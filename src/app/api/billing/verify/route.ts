import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { getCurrentBillingPeriod, nowIso } from '@/server/db/store';
import { verifyRazorpayPaymentSignature } from '@/server/billing/razorpay';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const verifySchema = z.object({
  planId: z.enum(['starter', 'pro']),
  razorpay_payment_id: z.string(),
  razorpay_subscription_id: z.string(),
  razorpay_signature: z.string(),
});

export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const body = await parseJsonBody<unknown>(request);
      if (body === null) return fail(400, 'Invalid payment verification payload.');
      const parsed = verifySchema.safeParse(body);
      if (!parsed.success) return fail(400, 'Invalid payment verification payload.');

      const valid = verifyRazorpayPaymentSignature({
        paymentId: parsed.data.razorpay_payment_id,
        subscriptionId: parsed.data.razorpay_subscription_id,
        signature: parsed.data.razorpay_signature,
      });
      if (!valid) return fail(400, 'Invalid Razorpay payment signature.');

      const { start, end } = getCurrentBillingPeriod();
      await db.run(
        `UPDATE billing_subscriptions
         SET plan_id = ?, status = 'active', subscription_reference = ?, current_period_start = ?, current_period_end = ?, updated_at = ?
         WHERE workspace_id = ?`,
        parsed.data.planId,
        parsed.data.razorpay_subscription_id,
        start,
        end,
        nowIso(),
        auth.workspaceId
      );
      return json({ ok: true, planId: parsed.data.planId });
    })
  );
}
