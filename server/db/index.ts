import postgres from 'postgres';
import { isDatabasePostgres } from './supabase-client';
import { getSqliteClient } from './sqlite';
import type { DbClient, DbRow, DbRunResult } from './types';

export { dbBool, dbNum, parseJsonCol } from './types';
export type { DbClient, DbRow, DbRunResult } from './types';

/**
 * Dual-database entry point (see supabase/migrations/0001 "CONNECTION
 * CONTRACT").
 *
 *  - SQLite (local dev / self-host, no DATABASE_URL or `file:` URL): every
 *    scope resolves to the shared `getSqliteClient()` handle; identity is
 *    enforced at the application layer (queries scoped by workspace_id).
 *
 *  - Postgres (Supabase production): either an explicit `postgres://`
 *    DATABASE_URL, or the ZERO-CONFIG connection derived from the Supabase
 *    env (username `wireee_app.<PROJECT-REF>`, host discovered at runtime,
 *    password from SUPABASE_SECRET_KEY / SUPABASE_DB_PASSWORD — requires
 *    migration 0004; a broken DATABASE_URL is bypassed automatically). See
 *    resolvePgPool() + docs/DEPLOYMENT.md §1.3.
 *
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
  const role = getDatabaseLoginRole() ?? AUTO_DB_ROLE;
  if (msg.includes('user not found in the database') || msg.includes('eauthquery')) {
    return (
      'Database connection failed: the Supabase pooler reports "user not found in the database" — ' +
      `the login role "${role}" does not exist. Run migration 0004 ` +
      '(supabase/migrations/0004_supabase_zero_config_login.sql — docs/DEPLOYMENT.md §1.3) in the ' +
      `Supabase SQL editor with your SUPABASE_SECRET_KEY as the password, or manually: CREATE ROLE ${role} ` +
      "LOGIN PASSWORD '<your SUPABASE_SECRET_KEY>'; GRANT app_backend TO ${role};"
    );
  }
  if (msg.includes('tenant/user')) {
    return (
      'Database connection failed: the pooler username is malformed — the format is ' +
      '<ROLE>.<PROJECT-REF> (e.g. wireee_app.abcdefghijk). See docs/DEPLOYMENT.md §1.3.'
    );
  }
  if (msg.includes('password authentication failed')) {
    return (
      'Database connection failed: password authentication failed for the login role ' +
      `"${role}". The database password must match the app's connection: in zero-config mode ` +
      '(no DATABASE_URL) that is SUPABASE_SECRET_KEY (or SUPABASE_DB_PASSWORD) — re-run migration ' +
      '0004 with EXACTLY that value in the quotes; if you set DATABASE_URL, its password must match ' +
      "the role's password (docs/DEPLOYMENT.md §1.3)."
    );
  }
  return (
    'Database connection failed: the database is unreachable with the configured credentials ' +
    '(see docs/DEPLOYMENT.md §1.3 + §7).'
  );
}

// ---------------------------------------------------------------------------
// Postgres pool — explicit DATABASE_URL, or the zero-config Supabase
// connection derived from the Supabase env (docs/DEPLOYMENT.md §1.3)
// ---------------------------------------------------------------------------

type PgSql = ReturnType<typeof postgres>;
type PgRowList = DbRow[] & { count: number };

/** Login role of the zero-config connection (created by migration 0004). */
const AUTO_DB_ROLE = 'wireee_app';

/**
 * Known Supabase session-pooler hosts. Pooler tenants are REGION-scoped —
 * connecting to the wrong region answers `(ENOTFOUND) tenant/user ... not
 * found`, so the zero-config connection probes these in PARALLEL, once per
 * process; the project's region answers at the auth stage.
 */
const KNOWN_POOLER_HOSTS = [
  'aws-0-ap-northeast-2.pooler.supabase.com',
  'aws-0-ap-northeast-1.pooler.supabase.com',
  'aws-1-ap-northeast-1.pooler.supabase.com',
  'aws-0-ap-southeast-1.pooler.supabase.com',
  'aws-1-ap-southeast-1.pooler.supabase.com',
  'aws-0-ap-southeast-2.pooler.supabase.com',
  'aws-1-ap-southeast-2.pooler.supabase.com',
  'aws-0-ap-south-1.pooler.supabase.com',
  'aws-0-us-east-1.pooler.supabase.com',
  'aws-1-us-east-1.pooler.supabase.com',
  'aws-0-us-east-2.pooler.supabase.com',
  'aws-0-us-west-1.pooler.supabase.com',
  'aws-1-us-west-1.pooler.supabase.com',
  'aws-0-us-west-2.pooler.supabase.com',
  'aws-0-ca-central-1.pooler.supabase.com',
  'aws-0-eu-central-1.pooler.supabase.com',
  'aws-1-eu-central-1.pooler.supabase.com',
  'aws-0-eu-central-2.pooler.supabase.com',
  'aws-0-eu-west-1.pooler.supabase.com',
  'aws-1-eu-west-1.pooler.supabase.com',
  'aws-0-eu-west-2.pooler.supabase.com',
  'aws-0-eu-west-3.pooler.supabase.com',
  'aws-0-eu-north-1.pooler.supabase.com',
  'aws-0-sa-east-1.pooler.supabase.com',
];

function makePgPool(url: string): PgSql {
  return postgres(url, {
    max: 10,
    idle_timeout: 20,
    connect_timeout: 10,
    // Supabase session poolers (pgbouncer transaction mode) do not support
    // session-level prepared statements — keep them off for portability.
    prepare: false,
    onnotice: () => undefined,
  });
}

/** PROJECT-REF from the Supabase project URL (`https://<ref>.supabase.co`). */
export function getSupabaseProjectRef(): string | null {
  const raw =
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || process.env.SUPABASE_URL?.trim() || '';
  if (!raw) return null;
  try {
    const host = new URL(raw).hostname;
    const m = /^([a-z0-9]+)\.supabase\./.exec(host);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/** The zero-config database password: SUPABASE_DB_PASSWORD, else SUPABASE_SECRET_KEY. */
function getAutoDbPassword(): {
  value: string;
  source: 'SUPABASE_DB_PASSWORD' | 'SUPABASE_SECRET_KEY';
} | null {
  const dbPw = process.env.SUPABASE_DB_PASSWORD?.trim();
  if (dbPw) return { value: dbPw, source: 'SUPABASE_DB_PASSWORD' };
  const secret = process.env.SUPABASE_SECRET_KEY?.trim();
  if (secret) return { value: secret, source: 'SUPABASE_SECRET_KEY' };
  return null;
}

/** Did the attempt reach the auth stage (right host, tenant found)? */
function isAuthStageError(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  const msg = String(e?.message ?? '').toLowerCase();
  return (
    e?.code === '28P01' ||
    msg.includes('password authentication failed') ||
    msg.includes('user not found in the database') ||
    msg.includes('eauthquery')
  );
}

let poolerHostDiscovery: Promise<string | null> | null = null;

/**
 * Probe the pooler hosts in parallel; return the one where this project's
 * tenant answers (auth stage reached). Wrong regions answer
 * `(ENOTFOUND) tenant/user ... not found`; the right region answers at the
 * auth stage (connected, password-auth-failed, or missing-role — all of
 * those mean the host is right, and any credential problem is reported
 * separately by the actual connection attempts).
 */
async function discoverPoolerHost(ref: string, password: string): Promise<string | null> {
  const candidates: string[] = [];
  const override = process.env.SUPABASE_POOLER_HOST?.trim();
  if (override) candidates.push(override);
  const explicitHost = parseDatabaseUrl()?.hostname ?? null;
  if (explicitHost) candidates.push(explicitHost);
  for (const h of KNOWN_POOLER_HOSTS) if (!candidates.includes(h)) candidates.push(h);

  const settled = await Promise.allSettled(
    candidates.map(async (host) => {
      const url = `postgresql://${AUTO_DB_ROLE}.${ref}:${encodeURIComponent(
        password
      )}@${host}:5432/postgres`;
      const probe = postgres(url, {
        max: 1,
        connect_timeout: 4,
        idle_timeout: 1,
        prepare: false,
        onnotice: () => undefined,
      });
      try {
        await probe`select 1 as ok`;
        return host;
      } catch (err) {
        if (isAuthStageError(err)) return host;
        throw err;
      } finally {
        await probe.end({ timeout: 1 }).catch(() => undefined);
      }
    })
  );
  const found = settled.find((r): r is PromiseFulfilledResult<string> => r.status === 'fulfilled');
  return found ? found.value : null;
}

export type PgPoolSource = 'database_url' | 'auto';

export interface ResolvedPgPool {
  pool: PgSql;
  source: PgPoolSource;
  poolerHost: string | null;
  /** Zero-config details (source === 'auto'). */
  auto: {
    ref: string;
    passwordSource: 'SUPABASE_DB_PASSWORD' | 'SUPABASE_SECRET_KEY';
  } | null;
  /** Set when a configured DATABASE_URL was bypassed: the classified reason. */
  bypassedDatabaseUrlError: string | null;
}

/** Why the zero-config connection is unavailable (for /api/health). */
let lastAutoFailure: string | null = null;

async function tryBuildAutoPool(): Promise<ResolvedPgPool | null> {
  const ref = getSupabaseProjectRef();
  if (!ref) {
    lastAutoFailure =
      'zero-config connection unavailable: no Supabase project URL ' +
      '(NEXT_PUBLIC_SUPABASE_URL) is configured';
    return null;
  }
  const pw = getAutoDbPassword();
  if (!pw) {
    lastAutoFailure =
      'zero-config connection unavailable: set SUPABASE_SECRET_KEY (or SUPABASE_DB_PASSWORD) ';
    return null;
  }
  let host = process.env.SUPABASE_POOLER_HOST?.trim() || null;
  if (!host) {
    if (!poolerHostDiscovery) {
      poolerHostDiscovery = discoverPoolerHost(ref, pw.value).catch(() => null);
    }
    host = await poolerHostDiscovery;
  }
  if (!host) {
    lastAutoFailure =
      'zero-config connection unavailable: none of the known Supabase pooler hosts answered ' +
      'for this project — set SUPABASE_POOLER_HOST to your session pooler hostname ' +
      '(docs/DEPLOYMENT.md §1.3), or set DATABASE_URL';
    return null;
  }
  const url = `postgresql://${AUTO_DB_ROLE}.${ref}:${encodeURIComponent(
    pw.value
  )}@${host}:5432/postgres`;
  lastAutoFailure = null;
  return {
    pool: makePgPool(url),
    source: 'auto',
    poolerHost: host,
    auto: { ref, passwordSource: pw.source },
    bypassedDatabaseUrlError: null,
  };
}

/** A quick connectivity check — returns null when the pool connects. */
async function tryConnect(pool: PgSql): Promise<unknown | null> {
  try {
    await pool.unsafe('SELECT 1 AS ok');
    return null;
  } catch (err) {
    return err ?? new Error('connection failed');
  }
}

let resolvedPoolPromise: Promise<ResolvedPgPool> | null = null;

/**
 * Resolve the Postgres pool once per process:
 *
 *  1. An explicit DATABASE_URL (postgres://) that CONNECTS is always used.
 *  2. A DATABASE_URL that fails at the connection level (missing role,
 *     password mismatch, unreachable…) is BYPASSED in favor of the zero-config
 *     Supabase connection when one is available (migration 0004, §1.3).
 *  3. Without a usable DATABASE_URL, the zero-config connection is built from
 *     NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SECRET_KEY (host discovered once).
 */
async function resolvePgPool(): Promise<ResolvedPgPool> {
  const explicitUrl = process.env.DATABASE_URL?.trim() || '';
  const explicitIsPg =
    explicitUrl.startsWith('postgres://') || explicitUrl.startsWith('postgresql://');
  if (explicitIsPg) {
    const explicitHost = parseDatabaseUrl()?.hostname ?? null;
    try {
      const pool = makePgPool(explicitUrl);
      const err = await tryConnect(pool);
      if (!err) {
        return {
          pool,
          source: 'database_url',
          poolerHost: explicitHost,
          auto: null,
          bypassedDatabaseUrlError: null,
        };
      }
      if (isDbConnectionError(err)) {
        const auto = await tryBuildAutoPool();
        if (auto) {
          auto.bypassedDatabaseUrlError =
            describeDbConnectionError(err) ??
            String((err as Error)?.message ?? err).slice(0, 200);
          return auto;
        }
      }
      // Not a connection-level failure, or no zero-config fallback available —
      // keep the explicit pool; the error surfaces per-request, classified.
      return {
        pool,
        source: 'database_url',
        poolerHost: explicitHost,
        auto: null,
        bypassedDatabaseUrlError: null,
      };
    } catch (err) {
      // Even a synchronously broken DATABASE_URL (unparseable) never takes the
      // app down when the zero-config connection is available.
      const auto = await tryBuildAutoPool();
      if (auto) {
        auto.bypassedDatabaseUrlError =
          describeDbConnectionError(err) ??
          String((err as Error)?.message ?? err).slice(0, 200);
        return auto;
      }
      throw err;
    }
  }

  const auto = await tryBuildAutoPool();
  if (auto) return auto;
  throw new Error(
    'DATABASE_URL is not set to a postgres:// URL and the zero-config Supabase connection is ' +
      'unavailable (set NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SECRET_KEY, or DATABASE_URL; ' +
      (lastAutoFailure ? `${lastAutoFailure}; ` : '') +
      'see docs/DEPLOYMENT.md §1.3).'
  );
}

async function resolvePgPoolInfo(): Promise<ResolvedPgPool> {
  if (!resolvedPoolPromise) {
    resolvedPoolPromise = resolvePgPool();
    // Never cache a failed resolution forever — a serverless instance may
    // outlive a transient failure at resolution time.
    resolvedPoolPromise.catch(() => {
      resolvedPoolPromise = null;
    });
  }
  return resolvedPoolPromise;
}

async function getPgPool(): Promise<PgSql> {
  return (await resolvePgPoolInfo()).pool;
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
    const pool = await getPgPool();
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
    return fn(new PgDbClient(await getPgPool()));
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
  const pool = await getPgPool();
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
  /** Which connection is in use: explicit DATABASE_URL, or the zero-config Supabase connection. */
  source: PgPoolSource | 'sqlite' | null;
  /** The LOGIN ROLE of the active connection. */
  role: string | null;
  pooler_host: string | null;
  /** Zero-config details (source === 'auto'). */
  auto: { ref: string; passwordSource: 'SUPABASE_DB_PASSWORD' | 'SUPABASE_SECRET_KEY' } | null;
  /** Set when a broken DATABASE_URL was bypassed in favor of the zero-config connection. */
  bypassed_database_url_error: string | null;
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
        source: 'sqlite',
        role: null,
        pooler_host: null,
        auto: null,
        bypassed_database_url_error: null,
        error: null,
        raw_error: null,
        checks: null,
        problems: [],
      };
    } catch (err) {
      return {
        mode: 'sqlite',
        connected: false,
        source: 'sqlite',
        role: null,
        pooler_host: null,
        auto: null,
        bypassed_database_url_error: null,
        error: 'Local SQLite database is not reachable (see docs/DEPLOYMENT.md §8).',
        raw_error: String((err as { message?: string })?.message ?? err).slice(0, 200),
        checks: null,
        problems: [],
      };
    }
  }
  const ref = getSupabaseProjectRef();
  // Best-effort fields for the failure path (before the pool resolves).
  const fallbackRole = getDatabaseLoginRole() ?? (ref ? AUTO_DB_ROLE : null);
  const fallbackHost = parseDatabaseUrl()?.hostname ?? null;
  try {
    const info = await resolvePgPoolInfo();
    const pool = info.pool;
    // 1. Connectivity + login role + password (fails on a missing role with
    //    "(EAUTHQUERY) user not found in the database", or on a password
    //    mismatch with 28P01 — docs §1.3).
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
      source: info.source,
      role: info.source === 'auto' ? AUTO_DB_ROLE : getDatabaseLoginRole(),
      pooler_host: info.poolerHost,
      auto: info.auto,
      bypassed_database_url_error: info.bypassedDatabaseUrlError,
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
    // The pool may still have RESOLVED (e.g. the zero-config auto pool with a
    // credential problem) — recover its details so the report says which
    // connection is being attempted and where.
    let source: PgPoolSource | null = null;
    let poolerHost = fallbackHost;
    let bypassed: string | null = null;
    try {
      const info = await resolvePgPoolInfo();
      source = info.source;
      poolerHost = info.poolerHost ?? poolerHost;
      bypassed = info.bypassedDatabaseUrlError;
    } catch {
      // Resolution itself failed — keep the best-effort fields above.
    }
    return {
      mode: 'postgres',
      connected: false,
      source,
      role: fallbackRole,
      pooler_host: poolerHost,
      auto: ref
        ? {
            ref,
            passwordSource: process.env.SUPABASE_DB_PASSWORD?.trim()
              ? 'SUPABASE_DB_PASSWORD'
              : 'SUPABASE_SECRET_KEY',
          }
        : null,
      bypassed_database_url_error: bypassed,
      error:
        describeDbConnectionError(err) ??
        lastAutoFailure ??
        String((err as { message?: string })?.message ?? err).slice(0, 300),
      raw_error: String((err as { message?: string })?.message ?? err).slice(0, 200),
      checks: null,
      problems: [],
    };
  }
}
