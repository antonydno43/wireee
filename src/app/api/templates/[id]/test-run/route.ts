import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { withAuth, fail, json } from '@/server/http';
import { withUser } from '@/server/db';
import { WORKFLOW_TEMPLATES } from '@/core/templates';
import { simulateTemplateDryRun } from '@/server/engine/templateDryRun';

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

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async () => {
      const template = WORKFLOW_TEMPLATES.find((t) => t.id === id);
      if (!template) {
        return fail(404, 'Template not found.');
      }

      const bodySchema = z.object({
        triggerData: z.unknown().optional(),
      });
      const rawBody = await readJsonBody<unknown>(request);
      if (rawBody === null) return fail(400, 'Invalid request body.');
      const parsed = bodySchema.safeParse(rawBody);
      if (!parsed.success) {
        return fail(400, 'Invalid triggerData payload.');
      }

      try {
        const result = await simulateTemplateDryRun(template, parsed.data.triggerData);
        return json({ dryRun: result });
      } catch (err) {
        return fail(400, err instanceof Error ? err.message : 'Template dry-run failed.');
      }
    })
  );
}
