import type { NextRequest } from 'next/server';
import { json } from '@/server/http';
import { isPostgresMode } from '@/server/db';
import { getProviderConfigurationStatus } from '@/server/db/supabase-client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(_request: NextRequest) {
  return json({
    ok: true,
    service: 'flow-studio',
    // E7 — database mode + process uptime.
    db: isPostgresMode() ? 'postgres' : 'sqlite',
    uptime_seconds: Math.round(process.uptime()),
    providers: getProviderConfigurationStatus(),
  });
}
