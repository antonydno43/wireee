import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, withAuth } from '@/server/http';
import { withUser, parseJsonCol } from '@/server/db';
import { writeAuditLog } from '@/server/db/store';
import { buildPortableWorkspaceBundle } from '@/core/workflow-portability';
import type { WorkflowGraph } from '@/core/types';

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

export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const schema = z.object({
        ids: z.array(z.string().min(1).max(100)).max(100).optional(),
        includeArchived: z.boolean().optional(),
      });
      const rawBody = await readJsonBody<unknown>(request);
      if (rawBody === null) return fail(400, 'Invalid request body.');
      const parsed = schema.safeParse(rawBody || {});
      if (!parsed.success) {
        return fail(400, 'Invalid export bundle request.');
      }

      const requestedIds = parsed.data.ids ? Array.from(new Set(parsed.data.ids)) : null;
      type ExportRow = {
        id: string;
        name: string;
        description: string;
        tags: unknown;
        version_number: number | null;
        graph_definition: string | WorkflowGraph | null;
      };
      let rows: ExportRow[] = [];

      if (requestedIds && requestedIds.length > 0) {
        const placeholders = requestedIds.map(() => '?').join(',');
        rows = await db.all<ExportRow>(
          `SELECT w.id, w.name, w.description, w.tags, v.version_number, v.graph_definition
           FROM workflows w
           LEFT JOIN workflow_versions v ON v.id = w.current_draft_version_id
           WHERE w.workspace_id = ? AND w.id IN (${placeholders})
           ORDER BY w.updated_at DESC`,
          wsId,
          ...requestedIds
        );
      } else if (parsed.data.includeArchived) {
        rows = await db.all<ExportRow>(
          `SELECT w.id, w.name, w.description, w.tags, v.version_number, v.graph_definition
           FROM workflows w
           LEFT JOIN workflow_versions v ON v.id = w.current_draft_version_id
           WHERE w.workspace_id = ?
           ORDER BY w.updated_at DESC`,
          wsId
        );
      } else {
        rows = await db.all<ExportRow>(
          `SELECT w.id, w.name, w.description, w.tags, v.version_number, v.graph_definition
           FROM workflows w
           LEFT JOIN workflow_versions v ON v.id = w.current_draft_version_id
           WHERE w.workspace_id = ? AND w.status != 'archived'
           ORDER BY w.updated_at DESC`,
          wsId
        );
      }

      if (rows.length === 0) {
        return fail(404, 'No workflows found to export.');
      }

      const bundle = buildPortableWorkspaceBundle(
        rows.map((row) => {
          let graph: WorkflowGraph = { nodes: [], edges: [] };
          if (row.graph_definition) {
            graph = parseJsonCol<WorkflowGraph>(row.graph_definition, { nodes: [], edges: [] });
          }
          return {
            name: String(row.name || 'Untitled Workflow'),
            description: String(row.description || ''),
            tags: row.tags,
            versionNumber: Number(row.version_number || 1),
            graph,
          };
        })
      );

      await writeAuditLog(db, wsId, auth.userId, 'workflow.bundle_exported', 'workspace', wsId, {
        count: bundle.workflowCount,
      });

      return json(bundle);
    })
  );
}
