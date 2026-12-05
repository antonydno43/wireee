import postgres from 'postgres';
import { isDatabasePostgres } from './supabase-client';
import { getSqliteClient } from './sqlite';
import type { DbClient, DbRow, DbRunResult } from './types';

export { dbBool, dbNum, parseJsonCol } from './types';
export type { DbClient, DbRow, DbRunResult } from './types';

/**
 * Dual-database entry point (see supabase/migrations/0001 "CONNECTION
 * CONTRACT"):
 *
 *  - SQLite (local dev / self-host, no DATABASE_URL or `file:` URL): every
 *    scope resolves to the shared `getSqliteClient()` handle; identity is
 *    enforced at the application layer (queries scoped by workspace_id).
 *
 *  - Postgres (Supabase production, `postgres://` DATABASE_URL):
 *      - `withUser(userId, fn)` opens a transaction and sets
 *        `SET LOCAL app.user_id = <uuid>` so every RLS policy scopes rows to
 *        that user's workspaces (the GUC pattern from migration 0001; unset
 *        values fail CLOSED).
 *      - `withSystem(fn)` runs on the raw pool — the privileged scope used
 *        for pre-auth lookups (via SECURITY DEFINER functions), the
 *        scheduler pass, and signup provisioning.
 *      - `callPgFunction(fn, args)` invokes the SECURITY DEFINER RPCs
 *        created by migrations 0001/0002.
 *
 * The statements themselves are written once in a shared dialect (`?`
 * placeholders, `TRUE`/`FALSE`, ISO-8601 timestamps) and translated here for
 * Postgres ($1..$N protocol placeholders).
 */

export function isPostgresMode(): boolean {
  return isDatabasePostgres();
}

/**
 * Classify an error thrown by the Postgres pool as a CONNECTION-level
 * failure (bad or misconfigured DATABASE_URL: unknown pooler tenant,
 * refused/timeout, failed authentication, connection dropped...) as opposed
 * to a statement-level error. Callers use this to answer an actionable
 * `503 Database connection failed` instead of a bare 500, so a mis-set
 * environment variable is diagnosable from the browser console alone
 * (see docs/DEPLOYMENT.md §1.3 + §7).
 */
export function isDbConnectionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as {
    code?: string;
    errno?: string;
    message?: string;
    error?: unknown;
    query?: { error?: unknown };
  };
  // postgres.js can nest the driver error under .error / .query.error
  if (e.error && isDbConnectionError(e.error)) return true;
  if (e.query?.error && isDbConnectionError(e.query.error)) return true;
  const code = e.code ?? e.errno ?? '';
  if (
    [
      'ENOTFOUND',
      'ECONNREFUSED',
      'ETIMEDOUT',
      'EAI_AGAIN',
      'ECONNRESET',
      'EPIPE',
      'CONNECTION_ENDED',
      'CONNECTION_DESTROYED',
      'CONNECTION_CLOSED',
      'CONNECTION_TIMEOUT',
      '28P01', // password authentication failed
      '28000', // invalid authorization specification
    ].includes(code)
  ) {
    return true;
  }
  const msg = String(e.message ?? '').toLowerCase();
  return (
    msg.includes('tenant/user') || // Supabase pooler: unknown tenant/role
    // Supabase pooler: the LOGIN ROLE from the `<ROLE>.<PROJECT-REF>` username
    // does not exist (docs/DEPLOYMENT.md §1.3 CREATE ROLE was skipped/failed).
    // Reported as XX000 + "(EAUTHQUERY) user not found in the database" — NOT
    // a standard auth code, so it must be matched by message.
    msg.includes('user not found in the database') ||
    msg.includes('eauthquery') ||
    msg.includes('password authentication failed') ||
    msg.includes('connection terminated unexpectedly') ||
    msg.includes('connection refused') ||
    msg.includes('getaddrinfo') || // DNS resolution failure
    msg.includes('connection ended') ||
    msg.includes('connection closed') ||
    msg.includes('connect timeout') || // postgres.js: "Connect Timeout Error"
    msg.includes('connection timeout')
  );
}

/** Safely parse DATABASE_URL — null when unset/malformed. */
function parseDatabaseUrl(): URL | null {
  try {
    return new URL(process.env.DATABASE_URL?.trim() ?? '');
  } catch {
    return null;
  }
}

/** The LOGIN ROLE from the pooler username (`wireee_app.<PROJECT-REF>` → `wireee_app`). */
function getDatabaseLoginRole(): string | null {
  const url = parseDatabaseUrl();
  if (!url) return null;
  let role = '';
  try {
    role = decodeURIComponent(url.username || '').split('.')[0] ?? '';
  } catch {
    role = (url.username || '').split('.')[0] ?? '';
  }
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(role) ? role : null;
}

/**
 * A short, actionable, non-sensitive reason for a CLASSIFIED connection
 * failure — safe to put in a 503 response body so the operator sees the
 * exact fix in the browser console without reading server logs. Returns
 * null when `err` is not a connection-level failure.
 */
export function describeDbConnectionError(err: unknown): string | null {
  if (!isDbConnectionError(err)) return null;
  const msg = String((err as { message?: string })?.message ?? '').toLowerCase();
  const role = getDatabaseLoginRole() ?? 'wireee_app';
  if (msg.includes('user not found in the database') || msg.includes('eauthquery')) {
    return (
      'Database connection failed: the Supabase pooler reports "user not found in the database" ' +
      `— the login role for the DATABASE_URL username ("${role}") does not exist. ` +
      `Run this in the Supabase SQL editor (docs/DEPLOYMENT.md §1.3): ` +
      `CREATE ROLE ${role} LOGIN PASSWORD '<password>'; GRANT app_backend TO ${role}; ` +
      `— with the SAME password as in DATABASE_URL. No redeploy needed once the role exists.`
    );
  }
  if (msg.includes('tenant/user')) {
    return (
      'Database connection failed: the DATABASE_URL pooler username is malformed — ' +
      'the format is <ROLE>.<PROJECT-REF> (e.g. wireee_app.abcdefghijk). ' +
      'See docs/DEPLOYMENT.md §1.3.'
    );
  }
  if (msg.includes('password authentication failed')) {
    return (
      `Database connection failed: the password in DATABASE_URL does not match the ` +
      `login role's password. Reset it in the Supabase SQL editor ` +
      `(ALTER ROLE ${role} WITH LOGIN PASSWORD '<password>';) and update the value on ` +
      'Vercel (docs/DEPLOYMENT.md §1.3).'
    );
  }
  return (
    'Database connection failed: DATABASE_URL is missing or misconfigured on the server ' +
    '(see docs/DEPLOYMENT.md §1.3).'
  );
}

// ---------------------------------------------------------------------------
// Postgres pool
// ---------------------------------------------------------------------------

type PgSql = ReturnType<typeof postgres>;
type PgRowList = DbRow[] & { count: number };

let pgPool: PgSql | null = null;

function getPgPool(): PgSql {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error('DATABASE_URL must be set to a postgres:// URL in Postgres mode.');
  }
  if (!pgPool) {
    pgPool = postgres(url, {
      max: 10,
      idle_timeout: 20,
      connect_timeout: 10,
      // Supabase session poolers (pgbouncer transaction mode) do not support
      // session-level prepared statements — keep them off for portability.
      prepare: false,
      onnotice: () => undefined,
    });
  }
  return pgPool;
}

/**
 * Convert a shared-dialect `?`-placeholder statement to Postgres `$1..$N`
 * protocol placeholders. `?` characters inside single-quoted string literals
 * ('' escaped) and double-quoted identifiers are left untouched.
 */
function toPgPlaceholders(sql: string): string {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let paramIndex = 0;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (inSingle) {
      out += ch;
      if (ch === "'") {
        if (sql[i + 1] === "'") {
          out += "'";
          i += 1;
        } else {
          inSingle = false;
        }
      }
      continue;
    }
    if (inDouble) {
      out += ch;
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      out += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      out += ch;
      continue;
    }
    if (ch === '?') {
      paramIndex += 1;
      out += `$${paramIndex}`;
      continue;
    }
    out += ch;
  }
  return out;
}

/** postgres-js client bound to a scope (pool or transaction). */
class PgDbClient implements DbClient {
  constructor(private readonly pg: PgSql | postgres.TransactionSql) {}

  async get<T extends DbRow = DbRow>(sql: string, ...params: unknown[]): Promise<T | undefined> {
    const rows = (await this.pg.unsafe(toPgPlaceholders(sql), params as never[])) as PgRowList;
    return rows[0] as T | undefined;
  }

  async all<T extends DbRow = DbRow>(sql: string, ...params: unknown[]): Promise<T[]> {
    const rows = (await this.pg.unsafe(toPgPlaceholders(sql), params as never[])) as PgRowList;
    return rows as T[];
  }

  async run(sql: string, ...params: unknown[]): Promise<DbRunResult> {
    const rows = (await this.pg.unsafe(toPgPlaceholders(sql), params as never[])) as PgRowList;
    return { changes: Number(rows?.count ?? 0) };
  }
}

// ---------------------------------------------------------------------------
// Scopes
// ---------------------------------------------------------------------------

/**
 * Run `fn` under the caller's identity.
 *
 * Postgres: one transaction with `SET LOCAL app.user_id`, so every RLS policy
 * scopes reads AND writes to that user's workspaces (fail-closed when unset).
 * SQLite: app-level scoping (the shared handle; queries carry workspace_id).
 */
export async function withUser<T>(
  userId: string,
  fn: (db: DbClient) => T | Promise<T>
): Promise<T> {
  if (isPostgresMode()) {
    const pool = getPgPool();
    const result = await pool.begin(async (tx) => {
      await tx.unsafe(`SELECT set_config('app.user_id', $1, true)`, [userId]);
      return fn(new PgDbClient(tx as unknown as PgSql));
    });
    return result as unknown as T;
  }
  return fn(getSqliteClient());
}

/**
 * Run `fn` on the privileged system scope (pre-auth lookups, scheduler pass,
 * signup provisioning). On Postgres this is the pool's login role — connect
 * with the table owner / service role for it to see across tenants; on Supabase
 * RLS-locked-down deployments prefer the SECURITY DEFINER RPCs instead
 * (server/db/rpc.ts + migrations 0001/0002).
 */
export async function withSystem<T>(fn: (db: DbClient) => T | Promise<T>): Promise<T> {
  if (isPostgresMode()) {
    return fn(new PgDbClient(getPgPool()));
  }
  return fn(getSqliteClient());
}

/**
 * Invoke a SECURITY DEFINER PostgreSQL function (migrations 0001/0002) on the
 * system scope — the only privileged reads/writes in the RLS model. Returns
 * the result rows.
 */
export async function callPgFunction<T extends DbRow = DbRow>(
  functionName: string,
  args: unknown[]
): Promise<T[]> {
  const pool = getPgPool();
  const params = args.map((_, i) => `$${i + 1}`).join(', ');
  const rows = (await pool.unsafe(
    `SELECT * FROM ${functionName}(${params})`,
    args as never[]
  )) as PgRowList;
  return rows as T[];
}

// ---------------------------------------------------------------------------
// Operator diagnostics (/api/health) — never throws, never leaks data
// ---------------------------------------------------------------------------

export interface DatabaseHealthCheck {
  mode: 'postgres' | 'sqlite';
  connected: boolean;
  /** The LOGIN ROLE parsed from the pooler username (postgres mode only). */
  role: string | null;
  pooler_host: string | null;
  /** Actionable reason for a connection failure (docs/DEPLOYMENT.md §1.3). */
  error: string | null;
  /** Truncated connection-layer driver message (safe to expose). */
  raw_error: string | null;
  /** Migration/permission sanity checks (postgres mode, once connected). */
  checks: {
    users_table: boolean;
    authenticate_session_rpc: boolean;
    resolve_supabase_identity_rpc: boolean;
  } | null;
  /** Plain-English problems found by `checks` (empty array = healthy). */
  problems: string[];
}

function missingRpcProblem(fnName: string, migrationFile: string, err: unknown): string {
  const msg = String((err as { message?: string })?.message ?? '').toLowerCase();
  const role = getDatabaseLoginRole() ?? 'the DATABASE_URL login role';
  if (msg.includes('does not exist')) {
    return (
      `Function public.${fnName} is missing — apply supabase/migrations/${migrationFile} ` +
      'in the Supabase SQL editor (docs/DEPLOYMENT.md §1.2).'
    );
  }
  if (msg.includes('permission denied')) {
    return (
      `No EXECUTE permission on public.${fnName} — the GRANT app_backend TO ${role} from ` +
      'docs/DEPLOYMENT.md §1.3 was not run (or failed) in the Supabase SQL editor.'
    );
  }
  return `Calling public.${fnName} failed: ${String((err as { message?: string })?.message ?? err).slice(0, 160)}`;
}

/**
 * Live database connectivity + migration sanity check for /api/health. Never
 * throws — a broken database is itself the diagnostic result. Purely read-only
 * (SELECT 1, catalog lookups, and two harmless SECURITY DEFINER lookups with
 * match-nothing dummy arguments).
 */
export async function checkDatabaseHealth(): Promise<DatabaseHealthCheck> {
  if (!isPostgresMode()) {
    try {
      await withSystem((db) => db.get('SELECT 1 AS ok'));
      return {
        mode: 'sqlite',
        connected: true,
        role: null,
        pooler_host: null,
        error: null,
        raw_error: null,
        checks: null,
        problems: [],
      };
    } catch (err) {
      return {
        mode: 'sqlite',
        connected: false,
        role: null,
        pooler_host: null,
        error: 'Local SQLite database is not reachable (see docs/DEPLOYMENT.md §8).',
        raw_error: String((err as { message?: string })?.message ?? err).slice(0, 200),
        checks: null,
        problems: [],
      };
    }
  }
  const url = parseDatabaseUrl();
  const role = getDatabaseLoginRole();
  try {
    const pool = getPgPool();
    // 1. Connectivity + login role + password (fails on a missing role with
    //    "(EAUTHQUERY) user not found in the database" — docs §1.3).
    await pool.unsafe('SELECT 1 AS ok');
    // 2. Migration + grant sanity (catalog + harmless RPC probes).
    const problems: string[] = [];
    let usersTable = true;
    let authenticateSessionRpc = true;
    let resolveIdentityRpc = true;
    try {
      const t = (await pool.unsafe(
        "SELECT to_regclass('public.users') IS NOT NULL AS ok"
      )) as DbRow[];
      usersTable = Boolean(t[0]?.ok);
      if (!usersTable) {
        problems.push(
          'Table public.users is missing — apply supabase/migrations/0001_initial_schema.sql ' +
            'in the Supabase SQL editor (docs/DEPLOYMENT.md §1.2).'
        );
      }
    } catch (err) {
      usersTable = false;
      problems.push(
        `Schema check failed: ${String((err as { message?: string })?.message ?? err).slice(0, 160)}`
      );
    }
    try {
      await pool.unsafe(
        "SELECT * FROM public.authenticate_session('0000000000000000000000000000000000000000000000000000000000000000')"
      );
    } catch (err) {
      authenticateSessionRpc = false;
      problems.push(missingRpcProblem('authenticate_session', '0001_initial_schema.sql', err));
    }
    try {
      await pool.unsafe(
        "SELECT * FROM public.resolve_supabase_identity('00000000-0000-0000-0000-000000000000')"
      );
    } catch (err) {
      resolveIdentityRpc = false;
      problems.push(
        missingRpcProblem('resolve_supabase_identity', '0003_supabase_identity_resolution.sql', err)
      );
    }
    return {
      mode: 'postgres',
      connected: true,
      role,
      pooler_host: url?.hostname ?? null,
      error: null,
      raw_error: null,
      checks: {
        users_table: usersTable,
        authenticate_session_rpc: authenticateSessionRpc,
        resolve_supabase_identity_rpc: resolveIdentityRpc,
      },
      problems,
    };
  } catch (err) {
    return {
      mode: 'postgres',
      connected: false,
      role,
      pooler_host: url?.hostname ?? null,
      error:
        describeDbConnectionError(err) ??
        'Database connection failed: DATABASE_URL is missing or misconfigured on the server (see docs/DEPLOYMENT.md §1.3).',
      raw_error: String((err as { message?: string })?.message ?? err).slice(0, 200),
      checks: null,
      problems: [],
    };
  }
}
