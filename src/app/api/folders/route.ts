import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { newId, nowIso } from '@/server/db/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Read the JSON request body; an empty body parses as `{}` (Express parity). */
async function readJsonBody<T>(request: NextRequest): Promise<T | null> {
  try {
    const raw = await request.text();
    if (!raw.trim()) return {} as T;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const folders = await db.all(
        'SELECT * FROM workflow_folders WHERE workspace_id = ? ORDER BY name ASC',
        auth.workspaceId
      );
      return json({ folders });
    })
  );
}

export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const schema = z.object({ name: z.string().min(1).max(60) });
      const rawBody = await readJsonBody<unknown>(request);
      if (rawBody === null) return fail(400, 'Invalid request body.');
      const parsed = schema.safeParse(rawBody);
      if (!parsed.success) return fail(400, 'Folder name is required.');
      const id = newId();
      try {
        await db.run(
          'INSERT INTO workflow_folders (id, workspace_id, name, created_at) VALUES (?, ?, ?, ?)',
          id,
          auth.workspaceId,
          parsed.data.name.trim(),
          nowIso()
        );
        return json({ folder: { id, name: parsed.data.name.trim() } }, 201);
      } catch {
        return fail(409, 'Folder already exists.');
      }
    })
  );
}
