import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withAuth, fail, json } from '@/server/http';
import { withUser } from '@/server/db';
import { executeSingleNode } from '@/server/engine/executor';
import type { WorkflowNode } from '@/core/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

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

const testNodeSchema = z.object({
  node: z.any(),
  input: z.any().optional(),
  trigger: z.any().optional(),
  nodeOutputs: z.record(z.string(), z.any()).optional(),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  void id;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;

      const rawBody = await readJsonBody<unknown>(request);
      if (rawBody === null) return fail(400, 'Invalid request body.');
      const parsed = testNodeSchema.safeParse(rawBody);
      if (!parsed.success) return fail(400, 'Invalid test node payload.');

      try {
        const node = parsed.data.node as WorkflowNode;
        const scope = {
          trigger: parsed.data.trigger ?? {},
          input: parsed.data.input ?? parsed.data.trigger ?? {},
          prev: parsed.data.input ?? parsed.data.trigger ?? {},
          nodes: parsed.data.nodeOutputs ?? {},
          vars: {},
        };
        const result = await executeSingleNode(
          db,
          node,
          parsed.data.input ?? parsed.data.trigger ?? {},
          { primary: parsed.data.input ?? {} },
          scope,
          wsId,
          { inlineShortWait: true }
        );
        return json({ ok: true, result });
      } catch (err) {
        return NextResponse.json(
          {
            ok: false,
            error: err instanceof Error ? err.message : 'Node test failed.',
          },
          { status: 400 }
        );
      }
    })
  );
}
