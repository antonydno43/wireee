import type { NextRequest } from 'next/server';
import { withAuth, fail, json } from '@/server/http';
import { withUser } from '@/server/db';
import { getExecutionDetail } from '@/server/engine/executor';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const detail = await getExecutionDetail(db, auth.workspaceId, id);
      if (!detail) return fail(404, 'Execution not found.');
      return json({ execution: detail });
    })
  );
}
