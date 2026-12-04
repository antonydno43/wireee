import type { NextRequest } from 'next/server';
import { withAuth, fail, json } from '@/server/http';
import { withUser } from '@/server/db';
import { resumeOrRetryExecution } from '@/server/engine/executor';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      try {
        const exec = await resumeOrRetryExecution(db, auth.workspaceId, id);
        return json({ execution: exec });
      } catch (err) {
        return fail(400, err instanceof Error ? err.message : 'Retry failed.');
      }
    })
  );
}
