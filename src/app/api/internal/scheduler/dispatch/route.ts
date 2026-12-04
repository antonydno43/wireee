import type { NextRequest } from 'next/server';
import crypto from 'node:crypto';
import { fail, json, rateLimit } from '@/server/http';
import { runSchedulerPass } from '@/server/scheduler/dispatcher';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * External cron dispatcher entry point — cronjob.org (or any external cron
 * service / Vercel Cron) calls this every minute:
 *
 *   POST https://<APP_URL>/api/internal/scheduler/dispatch
 *   Authorization: Bearer <CRON_SECRET>
 *
 * The pass is idempotent (atomic schedule_dispatch_claims) so overlapping
 * ticks never double-fire a schedule slot.
 */
async function handle(request: NextRequest) {
  const limited = rateLimit(request, 'cron', 30, 60_000);
  if (limited) return limited;

  const expectedSecret = process.env.CRON_SECRET?.trim();
  if (!expectedSecret) {
    return fail(
      503,
      'CRON_SECRET is not configured. Set CRON_SECRET in server environment variables to authorize cronjob.org.'
    );
  }
  const authHeader = request.headers.get('authorization') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const querySecret = new URL(request.url).searchParams.get('secret') || '';

  const provided = bearer || querySecret;
  const a = Buffer.from(expectedSecret, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return fail(401, 'Unauthorized scheduler dispatch request.');
  }

  const result = await runSchedulerPass();
  return json({ ok: true, ...result });
}

export async function POST(request: NextRequest) {
  return handle(request);
}

export async function GET(request: NextRequest) {
  return handle(request);
}
