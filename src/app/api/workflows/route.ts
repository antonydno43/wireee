import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, withAuth } from '@/server/http';
import { withUser, dbBool } from '@/server/db';
import { newId, nowIso, writeAuditLog } from '@/server/db/store';
import { getWorkspacePlan, syncWorkflowTriggers } from '@/server/api-helpers';
import { validateWorkflowGraph } from '@/core/graph-validator';
import { normalizeWorkflowTags } from '@/core/workflow-filters';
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

const SORT_COLUMNS: Record<string, string> = {
  updated_at: 'w.updated_at',
  name: 'w.name',
  created_at: 'w.created_at',
};

export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const searchParams = new URL(request.url).searchParams;

      // E2 — server-side search / sort / pagination / filters; F08 — trashed
      // workflows never appear in the list.
      const conditions: string[] = ['w.workspace_id = ?', 'w.deleted_at IS NULL'];
      const filterParams: unknown[] = [wsId];

      const search = (searchParams.get('search') || '').trim();
      if (search) {
        const escaped = search.replace(/[\\%_]/g, '\\$&');
        const likePattern = `%${escaped}%`;
        conditions.push(
          "(w.name LIKE ? ESCAPE '\\' OR w.description LIKE ? ESCAPE '\\' OR CAST(w.tags AS TEXT) LIKE ? ESCAPE '\\')"
        );
        filterParams.push(likePattern, likePattern, likePattern);
      }

      const folderId = (searchParams.get('folder_id') || '').trim();
      if (folderId) {
        if (folderId === 'root' || folderId === 'none' || folderId === 'null') {
          conditions.push('w.folder_id IS NULL');
        } else {
          conditions.push('w.folder_id = ?');
          filterParams.push(folderId);
        }
      }

      const status = (searchParams.get('status') || '').trim();
      if (status && status !== 'all') {
        conditions.push('w.status = ?');
        filterParams.push(status);
      }

      const tag = (searchParams.get('tag') || '').trim();
      if (tag) {
        conditions.push("CAST(w.tags AS TEXT) LIKE ? ESCAPE '\\'");
        filterParams.push(`%"${tag.replace(/"/g, '')}"%`);
      }

      const favorite = (searchParams.get('favorite') || '').trim().toLowerCase();
      if (['1', 'true', 'yes'].includes(favorite)) {
        conditions.push('w.is_favorite = TRUE');
      }

      const sortColumn = SORT_COLUMNS[searchParams.get('sort') || 'updated_at'] || SORT_COLUMNS.updated_at;
      const dir = (searchParams.get('dir') || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
      const whereSql = conditions.join(' AND ');

      const pageRaw = searchParams.get('page');
      const pageSizeRaw = searchParams.get('pageSize');
      const hasPagination = Boolean(pageRaw || pageSizeRaw);
      const page = Math.max(Number(pageRaw || 1) || 1, 1);
      const pageSize = Math.min(Math.max(Number(pageSizeRaw || 50) || 50, 1), 200);

      let total = 0;
      if (hasPagination) {
        const totalRow = await db.get<{ cnt: number | string | bigint }>(
          `SELECT COUNT(*) AS cnt FROM workflows w WHERE ${whereSql}`,
          ...filterParams
        );
        total = Number(totalRow?.cnt || 0);
      }

      const paginationSql = hasPagination ? ` LIMIT ? OFFSET ?` : '';
      const paginationParams = hasPagination ? [pageSize, (page - 1) * pageSize] : [];

      const rows = await db.all<Record<string, unknown>>(
        `SELECT w.*,
                (SELECT v.version_number FROM workflow_versions v WHERE v.id = w.published_version_id) AS published_version_number,
                (SELECT v.version_number FROM workflow_versions v WHERE v.id = w.current_draft_version_id) AS draft_version_number,
                (SELECT e.id || '|' || e.status || '|' || COALESCE(CAST(e.started_at AS TEXT), '') || '|' || COALESCE(e.duration_ms, 0)
                 FROM executions e WHERE e.workflow_id = w.id ORDER BY e.created_at DESC LIMIT 1) AS last_exec_pack
         FROM workflows w
         WHERE ${whereSql}
         ORDER BY ${sortColumn} ${dir}${paginationSql}`,
        ...filterParams,
        ...paginationParams
      );

      const workflows = rows.map((r) => {
        let last_execution = null;
        if (typeof r.last_exec_pack === 'string' && r.last_exec_pack) {
          const [id, status, started_at, duration] = r.last_exec_pack.split('|');
          last_execution = {
            id,
            status,
            started_at: started_at || null,
            duration_ms: Number(duration || 0),
          };
        }
        return {
          id: r.id,
          workspace_id: r.workspace_id,
          folder_id: r.folder_id,
          name: r.name,
          description: r.description,
          status: r.status,
          is_favorite: dbBool(r.is_favorite),
          tags: normalizeWorkflowTags(r.tags),
          current_draft_version_id: r.current_draft_version_id,
          published_version_id: r.published_version_id,
          published_version_number: r.published_version_number || null,
          draft_version_number: r.draft_version_number || 1,
          created_at: r.created_at,
          updated_at: r.updated_at,
          last_execution,
        };
      });

      const response: Record<string, unknown> = { workflows };
      if (hasPagination) {
        response.page = page;
        response.pageSize = pageSize;
        response.total = total;
      }
      return json(response);
    })
  );
}

export async function POST(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const { plan } = await getWorkspacePlan(db, wsId);
      // F08 — trashed workflows are pending auto-purge; they do not count
      // toward the live plan quota.
      const countRow = await db.get<{ cnt: number | string }>(
        'SELECT COUNT(*) AS cnt FROM workflows WHERE workspace_id = ? AND status != ? AND deleted_at IS NULL',
        wsId,
        'archived'
      );

      if (Number(countRow?.cnt || 0) >= plan.limits.maxWorkflows) {
        return fail(
          403,
          `Plan limit reached (${plan.limits.maxWorkflows} workflows on ${plan.name} plan). Upgrade in Billing.`
        );
      }

      const schema = z.object({
        name: z.string().min(1).max(120),
        description: z.string().max(500).optional(),
        folder_id: z.string().nullable().optional(),
        tags: z.array(z.string().max(40)).max(20).optional(),
        graph: z.any().optional(),
      });
      const rawBody = await readJsonBody<unknown>(request);
      if (rawBody === null) return fail(400, 'Invalid request body.');
      const parsed = schema.safeParse(rawBody);
      if (!parsed.success) return fail(400, 'Workflow name is required.');

      const defaultGraph: WorkflowGraph = parsed.data.graph || {
        nodes: [
          {
            id: 'trigger_1',
            type: 'trigger',
            version: 1,
            position: { x: 120, y: 160 },
            data: {
              label: 'Manual Trigger',
              nodeType: 'manual_trigger',
              config: {
                label: 'Manual Run',
                testPayload: {
                  customer: { name: 'Aarav Mehta', email: 'aarav@example.com' },
                  amount: 1500,
                },
              },
            },
          },
        ],
        edges: [],
      };

      const wfId = newId();
      const verId = newId();
      const now = nowIso();
      const validation = validateWorkflowGraph(defaultGraph);
      const normalizedTags = normalizeWorkflowTags(parsed.data.tags);

      await db.run(
        `INSERT INTO workflows (id, workspace_id, folder_id, name, description, status, is_favorite, tags, current_draft_version_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
        wfId,
        wsId,
        parsed.data.folder_id || null,
        parsed.data.name.trim(),
        parsed.data.description || '',
        false,
        JSON.stringify(normalizedTags),
        verId,
        now,
        now
      );

      await db.run(
        `INSERT INTO workflow_versions (id, workflow_id, workspace_id, version_number, graph_definition, validation_result, snapshot_label, created_at)
         VALUES (?, ?, ?, 1, ?, ?, '', ?)`,
        verId,
        wfId,
        wsId,
        JSON.stringify(defaultGraph),
        JSON.stringify(validation),
        now
      );

      await syncWorkflowTriggers(db, wsId, wfId, verId, defaultGraph, false);
      await writeAuditLog(db, wsId, auth.userId, 'workflow.created', 'workflow', wfId);

      return json({ id: wfId }, 201);
    })
  );
}
