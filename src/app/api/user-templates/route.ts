import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, parseJsonBody, withAuth } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';
import { newId, nowIso, writeAuditLog } from '@/server/db/store';
import type { WorkflowGraph } from '@/core/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const createSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(500).optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
  graphDefinition: z
    .object({
      nodes: z.array(z.any()),
      edges: z.array(z.any()),
    })
    .passthrough()
    .optional(),
});

/** GET /api/user-templates — personal template library, most recently updated first. */
export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const rows = await db.all<Record<string, unknown>>(
        'SELECT * FROM user_templates WHERE workspace_id = ? ORDER BY updated_at DESC',
        auth.workspaceId
      );

      return json({
        templates: rows.map((r) => ({
          id: r.id,
          name: r.name,
          description: r.description,
          tags: parseJsonCol<string[]>(r.tags, []),
          graph_definition: parseJsonCol<WorkflowGraph>(r.graph_definition, { nodes: [], edges: [] }),
          created_at: r.created_at,
          updated_at: r.updated_at,
        })),
      });
    })
  );
}

/** POST /api/user-templates — save a template. */
export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const body = await parseJsonBody<unknown>(request);
      const parsed = createSchema.safeParse(body ?? {});
      if (!parsed.success) {
        return fail(400, parsed.error.issues[0]?.message || 'A template name and graph are required.');
      }

      const graph = parsed.data.graphDefinition || { nodes: [], edges: [] };
      const now = nowIso();
      const id = newId();
      await db.run(
        `INSERT INTO user_templates (id, workspace_id, name, description, tags, graph_definition, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        auth.workspaceId,
        parsed.data.name,
        parsed.data.description || '',
        JSON.stringify(parsed.data.tags || []),
        JSON.stringify(graph),
        now,
        now
      );

      await writeAuditLog(db, auth.workspaceId, auth.userId, 'template.created', 'user_template', id, {
        name: parsed.data.name,
      });

      return json({ id, name: parsed.data.name }, 201);
    })
  );
}
