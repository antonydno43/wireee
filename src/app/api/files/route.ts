import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import type { DbRow } from '@/server/db/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const files = await db.all<DbRow>(
        'SELECT * FROM workspace_files WHERE workspace_id = ? ORDER BY created_at DESC',
        auth.workspaceId
      );
      return json({ files });
    })
  );
}
