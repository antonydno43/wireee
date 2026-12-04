import type { NextRequest } from 'next/server';
import { fail, json } from '@/server/http';
import { verifyRazorpayWebhookSignature } from '@/server/billing/razorpay';
import { applyBillingEvent } from '@/server/billing/webhook-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface RazorpayWebhookPayload {
  event?: string;
  payload?: {
    subscription?: {
      entity?: {
        id?: string;
      };
    };
  };
}

/**
 * Public Razorpay webhook. The signature is verified over the RAW request
 * body (exactly the bytes Razorpay signed), then the referenced subscription
 * is updated through the anonymous billing writer (SECURITY DEFINER
 * `apply_billing_event` in Postgres mode).
 */
export async function POST(request: NextRequest) {
  const rawBody = Buffer.from(await request.arrayBuffer()).toString('utf8');
  const sig = request.headers.get('x-razorpay-signature') || '';
  if (!verifyRazorpayWebhookSignature(rawBody, sig)) {
    return fail(401, 'Invalid Razorpay webhook signature.');
  }

  let payload: RazorpayWebhookPayload | null = null;
  if (rawBody) {
    try {
      payload = JSON.parse(rawBody) as RazorpayWebhookPayload;
    } catch {
      payload = null;
    }
  }

  const event = String(payload?.event || '');
  const subId = payload?.payload?.subscription?.entity?.id;
  if (subId) {
    if (event === 'subscription.activated' || event === 'subscription.charged') {
      await applyBillingEvent(subId, null, 'active', null);
    } else if (event === 'subscription.cancelled' || event === 'subscription.halted') {
      await applyBillingEvent(subId, 'free', 'cancelled', null);
    }
  }

  return json({ received: true });
}
