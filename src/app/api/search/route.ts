import type { NextRequest } from 'next/server';
import { json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withAuth(request, async (auth) =>
    withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const rawQueryParam = new URL(request.url).searchParams.get('q');
      const rawQuery = typeof rawQueryParam === 'string' ? rawQueryParam.trim().slice(0, 100) : '';
      const escaped = rawQuery.replace(/[\\%_]/g, '\\$&');
      const likePattern = `%${escaped}%`;

      const workflows = rawQuery
        ? await db.all<{
            id: string;
            name: string;
            description: string;
            status: string;
            tags?: unknown;
            updated_at: string;
          }>(
            `SELECT id, name, description, status, tags, updated_at
             FROM workflows
             WHERE workspace_id = ? AND status != 'archived' AND deleted_at IS NULL
               AND (name LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR status LIKE ? ESCAPE '\\' OR CAST(tags AS TEXT) LIKE ? ESCAPE '\\')
             ORDER BY updated_at DESC
             LIMIT 5`,
            wsId,
            likePattern,
            likePattern,
            likePattern,
            likePattern
          )
        : await db.all<{
            id: string;
            name: string;
            description: string;
            status: string;
            tags?: unknown;
            updated_at: string;
          }>(
            `SELECT id, name, description, status, tags, updated_at
             FROM workflows
             WHERE workspace_id = ? AND status != 'archived' AND deleted_at IS NULL
             ORDER BY updated_at DESC
             LIMIT 4`,
            wsId
          );

      const connections = rawQuery
        ? await db.all<{
            id: string;
            provider: string;
            connection_name: string;
            connection_status: string;
            masked_hint: string;
            updated_at: string;
          }>(
            `SELECT id, provider, connection_name, connection_status, masked_hint, updated_at
             FROM connections
             WHERE workspace_id = ?
               AND (connection_name LIKE ? ESCAPE '\\' OR provider LIKE ? ESCAPE '\\' OR connection_status LIKE ? ESCAPE '\\')
             ORDER BY updated_at DESC
             LIMIT 5`,
            wsId,
            likePattern,
            likePattern,
            likePattern
          )
        : await db.all<{
            id: string;
            provider: string;
            connection_name: string;
            connection_status: string;
            masked_hint: string;
            updated_at: string;
          }>(
            `SELECT id, provider, connection_name, connection_status, masked_hint, updated_at
             FROM connections
             WHERE workspace_id = ?
             ORDER BY updated_at DESC
             LIMIT 4`,
            wsId
          );

      const executions = rawQuery
        ? await db.all<{
            id: string;
            workflow_id: string;
            workflow_name: string;
            status: string;
            trigger_type: string;
            duration_ms: number | null;
            started_at: string | null;
            created_at: string;
          }>(
            `SELECT e.id, e.workflow_id, COALESCE(w.name, 'Deleted Workflow') AS workflow_name,
                    e.status, e.trigger_type, e.duration_ms, e.started_at, e.created_at
             FROM executions e
             LEFT JOIN workflows w ON w.id = e.workflow_id AND w.workspace_id = e.workspace_id
             WHERE e.workspace_id = ?
               AND (w.name LIKE ? ESCAPE '\\' OR e.status LIKE ? ESCAPE '\\' OR e.trigger_type LIKE ? ESCAPE '\\' OR CAST(e.id AS TEXT) LIKE ? ESCAPE '\\')
             ORDER BY e.created_at DESC
             LIMIT 5`,
            wsId,
            likePattern,
            likePattern,
            likePattern,
            likePattern
          )
        : await db.all<{
            id: string;
            workflow_id: string;
            workflow_name: string;
            status: string;
            trigger_type: string;
            duration_ms: number | null;
            started_at: string | null;
            created_at: string;
          }>(
            `SELECT e.id, e.workflow_id, COALESCE(w.name, 'Deleted Workflow') AS workflow_name,
                    e.status, e.trigger_type, e.duration_ms, e.started_at, e.created_at
             FROM executions e
             LEFT JOIN workflows w ON w.id = e.workflow_id AND w.workspace_id = e.workspace_id
             WHERE e.workspace_id = ?
             ORDER BY e.created_at DESC
             LIMIT 4`,
            wsId
          );

      // E3 — user templates + data store tables sections.
      const userTemplates = rawQuery
        ? await db.all<{ id: string; name: string; description: string; updated_at: string }>(
            `SELECT id, name, description, updated_at
             FROM user_templates
             WHERE workspace_id = ? AND (name LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\')
             ORDER BY updated_at DESC
             LIMIT 5`,
            wsId,
            likePattern,
            likePattern
          )
        : await db.all<{ id: string; name: string; description: string; updated_at: string }>(
            `SELECT id, name, description, updated_at
             FROM user_templates
             WHERE workspace_id = ?
             ORDER BY updated_at DESC
             LIMIT 4`,
            wsId
          );

      const dataStoreTables = rawQuery
        ? await db.all<{ id: string; name: string; description: string; created_at: string }>(
            `SELECT id, name, description, created_at
             FROM data_store_tables
             WHERE workspace_id = ? AND (name LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\')
             ORDER BY created_at DESC
             LIMIT 5`,
            wsId,
            likePattern,
            likePattern
          )
        : await db.all<{ id: string; name: string; description: string; created_at: string }>(
            `SELECT id, name, description, created_at
             FROM data_store_tables
             WHERE workspace_id = ?
             ORDER BY created_at DESC
             LIMIT 4`,
            wsId
          );

      return json({
        query: rawQuery,
        workflows,
        connections,
        executions,
        user_templates: userTemplates,
        data_store_tables: dataStoreTables,
      });
    })
  );
}
