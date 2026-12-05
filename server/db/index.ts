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
    msg.includes('password authentication failed') ||
    msg.includes('connection terminated unexpectedly') ||
    msg.includes('connection refused') ||
    msg.includes('getaddrinfo') || // DNS resolution failure
    msg.includes('connection ended') ||
    msg.includes('connection closed') ||
    msg.includes('connection timeout')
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
