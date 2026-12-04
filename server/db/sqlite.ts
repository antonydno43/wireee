import type { DatabaseSync } from 'node:sqlite';
import { getDb } from './store';
import type { DbClient, DbRow, DbRunResult } from './types';

/**
 * `node:sqlite` DatabaseSync wrapped in the async `DbClient` contract.
 *
 * SQLite has no RLS, so identity scoping stays at the application layer
 * (every route already scopes queries by workspace_id) — this adapter only
 * adapts the calling convention, never the security model.
 */

/** node:sqlite only binds null / number / bigint / string / Uint8Array. */
function bindable(params: unknown[]): unknown[] {
  return params.map((p) => {
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (p instanceof Date) return p.toISOString();
    return p;
  });
}

export class SqliteAsyncClient implements DbClient {
  constructor(private readonly db: DatabaseSync) {}

  async get<T extends DbRow = DbRow>(sql: string, ...params: unknown[]): Promise<T | undefined> {
    return this.db.prepare(sql).get(...(bindable(params) as never[])) as T | undefined;
  }

  async all<T extends DbRow = DbRow>(sql: string, ...params: unknown[]): Promise<T[]> {
    return this.db.prepare(sql).all(...(bindable(params) as never[])) as T[];
  }

  async run(sql: string, ...params: unknown[]): Promise<DbRunResult> {
    const result = this.db.prepare(sql).run(...(bindable(params) as never[]));
    return { changes: Number(result?.changes ?? 0) };
  }
}

let cached: SqliteAsyncClient | null = null;

/**
 * The shared SQLite DbClient (schema-bootstrapped by getDb()). The same
 * underlying handle is shared with sync callers (getDb()), so the async and
 * legacy paths always see the same connection state.
 */
export function getSqliteClient(): DbClient {
  if (!cached) {
    cached = new SqliteAsyncClient(getDb());
  }
  return cached;
}
