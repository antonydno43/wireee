import fs from 'node:fs';
import path from 'node:path';

/**
 * Workspace file storage backend.
 *
 * Production (Vercel + Supabase) has no writable disk, so file bytes go to the
 * private Supabase Storage bucket `workspace-files` (pre-provisioned by
 * supabase/migrations/0001) whenever SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL)
 * + SUPABASE_SECRET_KEY are configured. Local development / self-host keeps
 * the legacy layout: files on disk under `.data/workspace-files/` (the legacy
 * FILES_DIR).
 *
 * Both backends address objects with the same relative `storagePath`
 * (`<workspaceId>/uploads/<fileId>_<fileName>`), which is the value stored in
 * the `workspace_files` DB rows — route handlers never touch `fs` directly.
 */

const STORAGE_BUCKET = 'workspace-files';
const LOCAL_FILES_DIR = path.resolve(process.cwd(), '.data', 'workspace-files');

export interface WorkspaceFileStorage {
  putFile(storagePath: string, buffer: Buffer): Promise<void>;
  getFile(storagePath: string): Promise<Buffer | null>;
  deleteFile(storagePath: string): Promise<void>;
}

interface SupabaseStorageConfig {
  baseUrl: string;
  secretKey: string;
}

function supabaseStorageConfig(): SupabaseStorageConfig | null {
  const baseUrl = (
    process.env.SUPABASE_URL?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ||
    ''
  ).replace(/\/+$/, '');
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim() || '';
  if (!baseUrl || !secretKey) return null;
  return { baseUrl, secretKey };
}

/** Encode each path segment (keeps `/` separators, escapes everything else). */
function encodeStoragePath(storagePath: string): string {
  return storagePath.split('/').map(encodeURIComponent).join('/');
}

// ---------------------------------------------------------------------------
// Local disk backend (legacy FILES_DIR layout)
// ---------------------------------------------------------------------------

/** Resolve a storagePath under FILES_DIR, refusing path traversal escapes. */
function resolveLocalPath(storagePath: string): string | null {
  const resolved = path.resolve(LOCAL_FILES_DIR, storagePath);
  if (resolved !== LOCAL_FILES_DIR && !resolved.startsWith(LOCAL_FILES_DIR + path.sep)) {
    return null;
  }
  return resolved;
}

const localDiskStorage: WorkspaceFileStorage = {
  putFile(storagePath, buffer) {
    const resolved = resolveLocalPath(storagePath);
    if (!resolved) throw new Error('Invalid file storage path.');
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, buffer);
    return Promise.resolve();
  },
  getFile(storagePath) {
    const resolved = resolveLocalPath(storagePath);
    if (!resolved || !fs.existsSync(resolved)) return Promise.resolve(null);
    return Promise.resolve(fs.readFileSync(resolved));
  },
  deleteFile(storagePath) {
    const resolved = resolveLocalPath(storagePath);
    if (resolved && fs.existsSync(resolved)) fs.unlinkSync(resolved);
    return Promise.resolve();
  },
};

// ---------------------------------------------------------------------------
// Supabase Storage backend (private bucket, service-role REST calls)
// ---------------------------------------------------------------------------

function makeSupabaseStorage(config: SupabaseStorageConfig): WorkspaceFileStorage {
  const objectUrl = (storagePath: string) =>
    `${config.baseUrl}/storage/v1/object/${STORAGE_BUCKET}/${encodeStoragePath(storagePath)}`;
  const authHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
    Authorization: `Bearer ${config.secretKey}`,
    ...extra,
  });

  return {
    async putFile(storagePath, buffer) {
      const resp = await fetch(objectUrl(storagePath), {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/octet-stream', 'x-upsert': 'true' }),
        body: new Uint8Array(buffer),
      });
      if (!resp.ok) {
        throw new Error(`Supabase Storage upload failed (${resp.status}).`);
      }
      await resp.arrayBuffer().catch(() => undefined);
    },
    async getFile(storagePath) {
      const resp = await fetch(objectUrl(storagePath), {
        method: 'GET',
        headers: authHeaders(),
      });
      if (!resp.ok) {
        // Missing objects mirror the legacy `fs.existsSync` miss (null, no throw).
        if (resp.status === 404 || resp.status === 400) return null;
        throw new Error(`Supabase Storage download failed (${resp.status}).`);
      }
      return Buffer.from(await resp.arrayBuffer());
    },
    async deleteFile(storagePath) {
      const resp = await fetch(objectUrl(storagePath), {
        method: 'DELETE',
        headers: authHeaders(),
      });
      if (!resp.ok && resp.status !== 404 && resp.status !== 400) {
        throw new Error(`Supabase Storage delete failed (${resp.status}).`);
      }
      await resp.arrayBuffer().catch(() => undefined);
    },
  };
}

export function getWorkspaceFileStorage(): WorkspaceFileStorage {
  const config = supabaseStorageConfig();
  return config ? makeSupabaseStorage(config) : localDiskStorage;
}

export async function putFile(storagePath: string, buffer: Buffer): Promise<void> {
  await getWorkspaceFileStorage().putFile(storagePath, buffer);
}

export async function getFile(storagePath: string): Promise<Buffer | null> {
  return getWorkspaceFileStorage().getFile(storagePath);
}

export async function deleteFile(storagePath: string): Promise<void> {
  await getWorkspaceFileStorage().deleteFile(storagePath);
}
