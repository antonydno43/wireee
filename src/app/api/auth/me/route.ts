import type { NextRequest } from 'next/server';
import { apiErrorResponse, fail, json } from '@/server/http';
import { withUser } from '@/server/db';
import { resolveAuthFromRequest } from '@/server/middleware/auth';
import { getProviderConfigurationStatus } from '@/server/db/supabase-client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  let auth;
  try {
    auth = await resolveAuthFromRequest(request);
  } catch (err) {
    // Auth resolution itself can fail (DB unreachable, RLS/permission
    // errors...). Surface a logged, clean response (actionable 503 when the
    // DATABASE_URL itself is broken) instead of letting the exception escape
    // the handler as an opaque crash.
    return apiErrorResponse(err, '[api] auth/me authentication error:');
  }
  if (!auth) {
    return fail(401, 'Not authenticated.');
  }
  try {
    const ws = await withUser(auth.userId, (db) =>
      db.get<{
        id: string;
        name: string;
        timezone: string;
        default_retention_days: number;
        guided_tour_completed: number | boolean;
      }>(
        'SELECT id, name, timezone, default_retention_days, guided_tour_completed FROM workspaces WHERE id = ?',
        auth.workspaceId
      )
    );
    return json({
      user: {
        id: auth.userId,
        email: auth.email,
        full_name: auth.fullName,
        avatar_url: null,
        workspace: ws
          ? {
              ...ws,
              guided_tour_completed: Boolean(ws.guided_tour_completed),
            }
          : null,
      },
      providers: getProviderConfigurationStatus(),
    });
  } catch (err) {
    return apiErrorResponse(err, '[api] auth/me error:');
  }
}
