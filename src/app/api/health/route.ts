import type { NextRequest } from 'next/server';
import { json } from '@/server/http';
import { checkDatabaseHealth, isPostgresMode } from '@/server/db';
import { getProviderConfigurationStatus } from '@/server/db/supabase-client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_request: NextRequest) {
  return json({
    ok: true,
    service: 'flow-studio',
    // E7 — database mode + process uptime.
    db: isPostgresMode() ? 'postgres' : 'sqlite',
    // Live connectivity + migration/grant sanity (never throws — a broken
    // database IS the diagnostic result). Operators verify a deployment by
    // opening this URL: database.connected + database.problems tell exactly
    // what is missing, no server logs needed (docs/DEPLOYMENT.md §1.3/§7).
    database: await checkDatabaseHealth(),
    uptime_seconds: Math.round(process.uptime()),
    providers: getProviderConfigurationStatus(),
  });
}
