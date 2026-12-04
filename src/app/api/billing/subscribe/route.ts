import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { requireWorkspaceRole } from '@/server/api-guards';
import { createRazorpaySubscription, isRazorpayConfigured } from '@/server/billing/razorpay';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const subscribeSchema = z.object({ planId: z.enum(['starter', 'pro']) });

export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      // F02 — billing changes are owner/admin-only.
      const guard = await requireWorkspaceRole(auth, db, 'admin');
      if (guard) return guard;

      const body = await parseJsonBody<unknown>(request);
      const parsed = subscribeSchema.safeParse(body);
      if (!parsed.success) return fail(400, 'Invalid plan selected.');

      if (!isRazorpayConfigured()) {
        return NextResponse.json(
          {
            error:
              'Razorpay credentials are not configured on this server. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET to enable live checkout.',
            configurationRequired: true,
          },
          { status: 400 }
        );
      }

      try {
        const session = await createRazorpaySubscription(parsed.data.planId, auth.workspaceId);
        return json(session);
      } catch (err) {
        return fail(400, err instanceof Error ? err.message : 'Subscription initiation failed.');
      }
    })
  );
}
