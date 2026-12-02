import crypto from 'node:crypto';
import { verifyHmacSha256 } from '../security/crypto';

export interface BillingCheckoutSession {
  provider: 'razorpay';
  subscriptionId: string;
  keyId: string;
  planId: 'starter' | 'pro';
  status: string;
}

export function isRazorpayConfigured(): boolean {
  return Boolean(
    process.env.RAZORPAY_KEY_ID?.trim() && process.env.RAZORPAY_KEY_SECRET?.trim()
  );
}

export async function createRazorpaySubscription(
  planId: 'starter' | 'pro',
  workspaceId: string
): Promise<BillingCheckoutSession> {
  const keyId = process.env.RAZORPAY_KEY_ID?.trim();
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
  const razorpayPlanId =
    planId === 'pro'
      ? process.env.RAZORPAY_PRO_PLAN_ID?.trim()
      : process.env.RAZORPAY_STARTER_PLAN_ID?.trim();

  if (!keyId || !keySecret || !razorpayPlanId) {
    throw new Error(
      'Razorpay billing is not configured. Set RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, and plan IDs in environment secrets.'
    );
  }

  const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
  const resp = await fetch('https://api.razorpay.com/v1/subscriptions', {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      plan_id: razorpayPlanId,
      total_count: 12,
      customer_notify: 1,
      notes: { workspaceId, planId },
    }),
  });

  const data = (await resp.json()) as { id?: string; status?: string; error?: { description?: string } };
  if (!resp.ok || !data.id) {
    throw new Error(data.error?.description || 'Failed to create Razorpay subscription.');
  }

  return {
    provider: 'razorpay',
    subscriptionId: data.id,
    keyId,
    planId,
    status: data.status || 'created',
  };
}

export function verifyRazorpayPaymentSignature(params: {
  paymentId: string;
  subscriptionId: string;
  signature: string;
}): boolean {
  const secret = process.env.RAZORPAY_KEY_SECRET?.trim();
  if (!secret) return false;
  const payload = `${params.paymentId}|${params.subscriptionId}`;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(params.signature, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyRazorpayWebhookSignature(rawBody: string, signatureHeader: string): boolean {
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim();
  if (!webhookSecret || !signatureHeader) return false;
  return verifyHmacSha256(rawBody, webhookSecret, signatureHeader);
}
