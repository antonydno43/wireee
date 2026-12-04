/**
 * Shared database client contract for the dual-database runtime:
 *
 *  - SQLite (local dev / self-host, `node:sqlite`) — identity is enforced at
 *    the application layer; `server/db/sqlite.ts` wraps the sync handle.
 *  - PostgreSQL (Supabase production, `postgres` npm client) — identity is
 *    enforced by Row Level Security via `SET LOCAL app.user_id` per
 *    transaction (`server/db/index.ts`); see supabase/migrations/0001.
 *
 * Every SQL statement the application issues is written once, with `?`
 * placeholders, and works on both dialects (booleans are bound as 0/1 on
 * SQLite and as native booleans on Postgres; JSON columns come back as TEXT
 * on SQLite and as parsed jsonb on Postgres — `parseJsonCol` normalizes).
 */

/** Any row shape returned from `get` / `all`. */
export type DbRow = Record<string, unknown>;

/** Minimal write result (affected-row count) shared by both dialects. */
export interface DbRunResult {
  changes: number;
}

/**
 * The async database client contract used by every route handler and the
 * workflow engine. Implementations:
 *  - `SqliteAsyncClient` (server/db/sqlite.ts)
 *  - `PgDbClient` (server/db/index.ts)
 */
export interface DbClient {
  /** First matching row, or undefined when none. */
  get<T extends DbRow = DbRow>(sql: string, ...params: unknown[]): Promise<T | undefined>;
  /** All matching rows. */
  all<T extends DbRow = DbRow>(sql: string, ...params: unknown[]): Promise<T[]>;
  /** Execute a write; returns the affected-row count. */
  run(sql: string, ...params: unknown[]): Promise<DbRunResult>;
}

/**
 * Coerce a boolean-ish column value to a real boolean.
 *
 * SQLite stores booleans as INTEGER 0/1 (and legacy rows may carry 'true' /
 * 'false' / 't' / 'f' text), while Postgres returns native booleans. This
 * normalizes every variant (including 0/1 numbers and strings) so route
 * handlers can branch on one stable type.
 */
export function dbBool(value: unknown): boolean {
  if (value === true) return true;
  if (value === false || value === null || value === undefined) return false;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'bigint') return value !== 0n;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    return v === '1' || v === 'true' || v === 't' || v === 'yes' || v === 'on';
  }
  return Boolean(value);
}

/**
 * Coerce a numeric column value to a finite number.
 *
 * COUNT(*) comes back as number on SQLite and as TEXT ('123') or bigint on
 * Postgres depending on the driver path; usage_records counters are BIGINT
 * (may arrive as string) for the 10^9+ scale hardening in migration 0001.
 */
export function dbNum(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string') {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : fallback;
  }
  if (typeof value === 'boolean') return value ? 1 : 0;
  return fallback;
}

/**
 * Normalize a JSON column across dialects.
 *
 * Postgres `jsonb` columns arrive already parsed (object/array), while the
 * same column on SQLite is TEXT that must be JSON.parse-d. Values that are
 * missing, empty, or malformed return the caller's `fallback` (which may be
 * `null`, `{}`, `[]`, or a typed default).
 */
export function parseJsonCol<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'string') return value as T;
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return fallback;
  }
}
