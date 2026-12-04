import { callPgFunction, isPostgresMode, withSystem } from '@/server/db';
import { nowIso } from '@/server/db/store';

/**
 * Public billing-state writer for the Razorpay webhook
 * (POST /api/billing/webhook/razorpay — no user identity).
 *
 * The legacy handler updated `billing_subscriptions` directly by
 * `subscription_reference`; under the Postgres RLS model anonymous writes must
 * go through the SECURITY DEFINER function `public.apply_billing_event`
 * (supabase/migrations/0002). Locally (SQLite, no RLS) the same update runs
 * directly with the identical effect.
 *
 * Contract (matching apply_billing_event):
 *  - `reference` identifies the billing_subscriptions row.
 *  - `plan` = null keeps the existing plan_id.
 *  - `periodEndIso` = null keeps the existing current_period_end.
 */

export async function applyBillingEvent(
  reference: string,
  plan: string | null,
  status: string,
  periodEndIso: string | null
): Promise<void> {
  if (isPostgresMode()) {
    await callPgFunction('public.apply_billing_event', [reference, plan, status, periodEndIso]);
    return;
  }

  await withSystem(async (db) => {
    await db.run(
      `UPDATE billing_subscriptions
       SET plan_id = COALESCE(?, plan_id),
           status = ?,
           current_period_end = COALESCE(?, current_period_end),
           updated_at = ?
       WHERE subscription_reference = ?`,
      plan,
      status,
      periodEndIso,
      nowIso(),
      reference
    );
  });
}
