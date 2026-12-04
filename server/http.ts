import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { resolveAuthFromRequest, type AuthContext } from './middleware/auth';

/**
 * Shared helpers for the Next.js App Router API route handlers
 * (src/app/api/**). Every handler is:
 *
 *   export const runtime = 'nodejs';
 *   export const dynamic = 'force-dynamic';
 *
 *   export async function GET(request: NextRequest) {
 *     return withAuth(request, async (auth) => { ... });
 *   }
 */

export function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data as object, { status });
}

export function fail(status: number, message: string): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

/** Auth-guard wrapper: resolves the caller and forwards to the handler. */
export async function withAuth(
  request: NextRequest,
  handler: (auth: AuthContext) => Promise<NextResponse>
): Promise<NextResponse> {
  let auth: AuthContext | null;
  try {
    auth = await resolveAuthFromRequest(request);
  } catch (err) {
    // Auth resolution itself can fail (DB unreachable, RLS/permission
    // errors...). Surface a logged, clean 500 instead of letting the
    // exception escape the handler as an opaque crash.
    console.error('[api] authentication error:', err);
    return fail(500, 'Internal server error.');
  }
  if (!auth) {
    return fail(401, 'Authentication required.');
  }
  try {
    return await handler(auth);
  } catch (err) {
    console.error('[api] handler error:', err);
    return fail(500, 'Internal server error.');
  }
}

/** Auth + API-key aware guard (same as withAuth; fs_live_ keys are resolved too). */
export async function withAuthOrKey(
  request: NextRequest,
  handler: (auth: AuthContext) => Promise<NextResponse>
): Promise<NextResponse> {
  return withAuth(request, handler);
}

/** Parse a JSON body, returning null on malformed payloads. */
export async function parseJsonBody<T>(request: NextRequest): Promise<T | null> {
  try {
    return (await request.json()) as T;
  } catch {
    return null;
  }
}

export function clientIp(request: NextRequest): string {
  const xff = request.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return request.headers.get('x-real-ip') || 'unknown';
}

// ---------------------------------------------------------------------------
// In-memory rate limiting (per serverless instance — good for auth abuse
// control; durable limits come from plan quotas).
// ---------------------------------------------------------------------------
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(
  request: NextRequest,
  keyPrefix: string,
  maxRequests: number,
  windowMs: number
): NextResponse | null {
  const key = `${keyPrefix}:${clientIp(request)}`;
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.resetAt < now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return null;
  }
  bucket.count += 1;
  if (bucket.count > maxRequests) {
    return fail(429, 'Rate limit exceeded. Please retry shortly.');
  }
  return null;
}

export type { AuthContext };
