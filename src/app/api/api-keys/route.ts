import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import type { DbRow } from '@/server/db/types';
import { newId, nowIso } from '@/server/db/store';
import { generateRandomToken, hashApiKey } from '@/server/security/crypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const createApiKeySchema = z.object({ name: z.string().min(1).max(80) });

export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const keys = await db.all<DbRow>(
        'SELECT id, name, key_prefix, last_used_at, revoked_at, created_at FROM api_keys WHERE workspace_id = ? ORDER BY created_at DESC',
        auth.workspaceId
      );
      return json({ apiKeys: keys });
    })
  );
}

export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const body = await parseJsonBody<unknown>(request);
      if (body === null) return fail(400, 'API key name required.');
      const parsed = createApiKeySchema.safeParse(body);
      if (!parsed.success) return fail(400, 'API key name required.');

      const rawKey = `fs_live_${generateRandomToken(24)}`;
      const prefix = `${rawKey.slice(0, 14)}••••`;
      const id = newId();
      await db.run(
        'INSERT INTO api_keys (id, workspace_id, name, key_prefix, key_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        id,
        auth.workspaceId,
        parsed.data.name.trim(),
        prefix,
        hashApiKey(rawKey),
        nowIso()
      );

      return json(
        { id, name: parsed.data.name.trim(), key_prefix: prefix, plainKey: rawKey },
        201
      );
    })
  );
}
