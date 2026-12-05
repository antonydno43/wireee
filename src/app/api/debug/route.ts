import type { NextRequest } from 'next/server';
import postgres from 'postgres';
import { fail, json } from '@/server/http';
import { isPostgresMode } from '@/server/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * TEMPORARY diagnostic endpoint (removed in the next commit) — used to read
 * the real database error from the deployed Vercel function. Gated by a
 * one-time secret header; returns no user data (only error messages, role
 * names and catalog metadata).
 */
const DEBUG_TOKEN = 'dbg_d32469cc25aa106fc832d0dd';

function maskUrl(url: string): Record<string, unknown> | null {
  try {
    const u = new URL(url);
    return {
      protocol: u.protocol,
      username: u.username,
      host: u.hostname,
      port: u.port,
      database: u.pathname.replace(/^\//, ''),
      passwordProvided: u.password.length > 0,
    };
  } catch (err) {
    return { parseError: err instanceof Error ? err.message : String(err) };
  }
}

async function step<T>(name: string, fn: () => Promise<T>): Promise<unknown> {
  try {
    return { ok: true, result: await fn() };
  } catch (err) {
    const e = err as { code?: string; message?: string; errno?: string };
    return {
      ok: false,
      code: e.code ?? e.errno ?? null,
      message: e.message ?? String(err),
    };
  }
}

export async function GET(request: NextRequest) {
  if (request.headers.get('x-debug-token') !== DEBUG_TOKEN) {
    return fail(404, 'Not found.');
  }

  const url = process.env.DATABASE_URL?.trim() ?? '';
  if (!url) {
    return json({ error: 'DATABASE_URL not set', postgresMode: isPostgresMode() });
  }

  const sql = postgres(url, {
    max: 1,
    idle_timeout: 5,
    connect_timeout: 10,
    prepare: false,
    onnotice: () => undefined,
  });

  try {
    const report: Record<string, unknown> = {
      postgresMode: isPostgresMode(),
      urlShape: maskUrl(url),
      steps: {} as Record<string, unknown>,
    };

    const steps = report.steps as Record<string, unknown>;

    steps.identity = await step('identity', async () => {
      const rows = await sql`SELECT current_user, session_user, version() AS version`;
      return rows[0];
    });

    steps.memberships = await step('memberships', async () => {
      const rows = await sql`
        SELECT rolname FROM pg_catalog.pg_roles
        WHERE pg_has_role(current_user, oid, 'member')
          AND rolname NOT LIKE 'pg\\_%'
        ORDER BY rolname`;
      return rows.map((r) => r.rolname);
    });

    steps.hasAppBackend = await step('hasAppBackend', async () => {
      const rows = await sql`SELECT pg_has_role(current_user, 'app_backend', 'member') AS member`;
      return rows[0];
    });

    steps.functions = await step('functions', async () => {
      const rows = await sql`
        SELECT p.proname
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN ('app_user_id', 'authenticate_session', 'authenticate_api_key',
                            'get_login_user', 'get_password_reset', 'resolve_supabase_identity')
        ORDER BY p.proname`;
      return rows.map((r) => r.proname);
    });

    steps.tables = await step('tables', async () => {
      const rows = await sql`
        SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls,
               pg_get_userbyid(c.relowner) AS owner
        FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname IN ('users', 'workspaces')`;
      return rows;
    });

    steps.callGetLoginUser = await step('callGetLoginUser', async () => {
      const rows = await sql`SELECT * FROM public.get_login_user('diagnostic@probe.invalid')`;
      return { rowCount: rows.length };
    });

    steps.callAuthenticateSession = await step('callAuthenticateSession', async () => {
      const rows = await sql`SELECT * FROM public.authenticate_session('diagnostic-probe')`;
      return { rowCount: rows.length };
    });

    steps.callResolveSupabaseIdentity = await step('callResolveSupabaseIdentity', async () => {
      const rows =
        await sql`SELECT * FROM public.resolve_supabase_identity('00000000-0000-0000-0000-000000000000')`;
      return { rowCount: rows.length };
    });

    steps.rawUsersRead = await step('rawUsersRead', async () => {
      const rows = await sql`SELECT count(*)::int AS n FROM public.users`;
      return rows[0];
    });

    return json(report);
  } finally {
    await sql.end({ timeout: 5 }).catch(() => undefined);
  }
}
