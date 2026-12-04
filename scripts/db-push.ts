/**
 * `bun run db:push` — initialize/upgrade the local SQLite database.
 *
 * Honors DATABASE_URL when it is a `file:` URL (platform convention), and
 * falls back to `.data/flowstudio.sqlite` (the app's default local database,
 * preserving existing local data across restarts).
 *
 * In production the app talks to Postgres (Supabase) via DATABASE_URL
 * (postgres://...) — no SQLite database is used there; migrations for
 * Postgres live in supabase/migrations/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initSchema } from '../server/db/store';

function resolveDbPath(): string {
  const url = process.env.DATABASE_URL?.trim();
  if (url && url.startsWith('file:')) {
    const p = url.slice('file:'.length).replace(/^\/\//, '');
    if (!path.isAbsolute(p)) {
      throw new Error(`DATABASE_URL must be an absolute SQLite file URL, got: ${url}`);
    }
    return p;
  }
  return path.resolve(process.cwd(), '.data', 'flowstudio.sqlite');
}

const dbPath = resolveDbPath();
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new DatabaseSync(dbPath);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
initSchema(db);
db.close();
console.log(`[db:push] SQLite database ready at ${dbPath}`);
