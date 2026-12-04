import type { NextRequest } from 'next/server';
import { fail, json } from '@/server/http';
import { withUser } from '@/server/db';
import { resolveAuthFromRequest } from '@/server/middleware/auth';
import { getProviderConfigurationStatus } from '@/server/db/supabase-client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const auth = await resolveAuthFromRequest(request);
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
    console.error('[api] auth/me error:', err);
    return fail(500, 'Internal server error.');
  }
}
