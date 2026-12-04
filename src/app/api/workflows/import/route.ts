import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { fail, json, withAuth } from '@/server/http';
import { withUser } from '@/server/db';
import { newId, nowIso, writeAuditLog } from '@/server/db/store';
import { getWorkspacePlan, syncWorkflowTriggers } from '@/server/api-helpers';
import { getNodeDefinition } from '@/core/node-registry';
import { validateWorkflowGraph } from '@/core/graph-validator';
import { normalizeWorkflowTags } from '@/core/workflow-filters';
import { convertN8nWorkflow } from '@/server/workflows/n8n-import';
import type { WorkflowGraph, WorkflowNode } from '@/core/types';
import type { AuthContext } from '@/server/http';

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
  return withAuth(request, async (auth) => {
    const rawBody = (await readJsonBody<Record<string, unknown> | undefined>(request)) as
      | Record<string, unknown>
      | undefined;
    if (!rawBody || typeof rawBody !== 'object') {
      return fail(400, 'Invalid JSON payload.');
    }

    // F11 — n8n import: { source: 'n8n', name?, data: <n8n workflow export> }.
    // The native / bundle import path below stays 100% intact.
    if (rawBody.source === 'n8n') {
      return importFromN8n(auth, rawBody);
    }

    const importItemSchema = z.object({
      name: z.string().max(120).optional(),
      description: z.string().max(500).optional(),
      tags: z.any().optional(),
      folder_id: z.string().nullable().optional(),
      graph: z.object({
        nodes: z.array(z.any()),
        edges: z.array(z.any()),
        variables: z.record(z.string(), z.any()).optional(),
        settings: z.record(z.string(), z.any()).optional(),
      }),
    });

    const isBundle =
      rawBody.kind === 'flowstudio_bundle' || Array.isArray(rawBody.workflows);
    const itemsToImport: Array<z.infer<typeof importItemSchema>> = [];

    if (isBundle) {
      const bundleSchema = z.object({
        workflows: z.array(importItemSchema).min(1).max(50),
        folder_id: z.string().nullable().optional(),
      });
      const parsedBundle = bundleSchema.safeParse(rawBody);
      if (!parsedBundle.success) {
        return fail(400, 'Invalid workflow backup bundle: expected non-empty workflows array.');
      }
      for (const wfItem of parsedBundle.data.workflows) {
        itemsToImport.push({
          ...wfItem,
          folder_id: wfItem.folder_id ?? parsedBundle.data.folder_id ?? null,
        });
      }
    } else {
      const parsedSingle = importItemSchema.safeParse(rawBody);
      if (!parsedSingle.success) {
        return fail(400, 'Invalid portable workflow JSON: missing graph.nodes or graph.edges.');
      }
      itemsToImport.push(parsedSingle.data);
    }

    return withUser(auth.userId, async (db) => {
      const wsId = auth.workspaceId;
      const { plan } = await getWorkspacePlan(db, wsId);
      const countRow = await db.get<{ cnt: number | string }>(
        'SELECT COUNT(*) AS cnt FROM workflows WHERE workspace_id = ? AND status != ? AND deleted_at IS NULL',
        wsId,
        'archived'
      );
      if (Number(countRow?.cnt || 0) + itemsToImport.length > plan.limits.maxWorkflows) {
        return fail(
          403,
          `Plan limit reached (${plan.limits.maxWorkflows} workflows on ${plan.name} plan). Upgrade in Billing or import fewer workflows.`
        );
      }

      const setupSteps: string[] = [];
      const prepared: Array<{
        name: string;
        description: string;
        folderId: string | null;
        tags: string[];
        graph: WorkflowGraph;
        validation: ReturnType<typeof validateWorkflowGraph>;
      }> = [];

      for (const item of itemsToImport) {
        let verifiedFolderId: string | null = null;
        if (item.folder_id) {
          const folderRow = await db.get<{ id: string }>(
            'SELECT id FROM workflow_folders WHERE id = ? AND workspace_id = ?',
            item.folder_id,
            wsId
          );
          if (folderRow) {
            verifiedFolderId = folderRow.id;
          }
        }

        const nodeIdMap = new Map<string, string>();
        const importedNodes: WorkflowNode[] = [];

        for (const rawNode of item.graph.nodes) {
          const node = rawNode as WorkflowNode;
          const nodeType = node.data?.nodeType || node.type;
          const def = getNodeDefinition(nodeType);
          if (!def) {
            return fail(400, `Unsupported node type "${nodeType}" in import JSON.`);
          }
          const nextNodeId = `${nodeType}_${newId().slice(0, 6)}`;
          nodeIdMap.set(node.id, nextNodeId);

          const cleanedConfig = { ...(node.data?.config || {}) };
          if (cleanedConfig.credentialId) {
            delete cleanedConfig.credentialId;
            setupSteps.push(
              `Select a workspace connection for "${node.data?.label || def.name}".`
            );
          } else if (def.requiresCredentialProvider) {
            setupSteps.push(
              `Link a ${def.requiresCredentialProvider} connection for "${node.data?.label || def.name}".`
            );
          }

          importedNodes.push({
            ...node,
            id: nextNodeId,
            type: def.isTrigger
              ? 'trigger'
              : nodeType === 'if_else' || nodeType === 'switch'
                ? 'condition'
                : 'action',
            version: Number(node.version || def.version || 1),
            position: {
              x: Number.isFinite(Number(node.position?.x)) ? Number(node.position.x) : 160,
              y: Number.isFinite(Number(node.position?.y)) ? Number(node.position.y) : 140,
            },
            data: {
              ...node.data,
              label: String(node.data?.label || def.name),
              nodeType,
              config: cleanedConfig,
            },
          });
        }

        const importedEdges = item.graph.edges
          .filter((e: { source?: string; target?: string }) => e?.source && e?.target && nodeIdMap.has(e.source) && nodeIdMap.has(e.target))
          .map((e: Record<string, unknown>) => ({
            id: `e_${newId().slice(0, 8)}`,
            source: nodeIdMap.get(String(e.source))!,
            target: nodeIdMap.get(String(e.target))!,
            sourceHandle: typeof e.sourceHandle === 'string' ? e.sourceHandle : null,
            targetHandle: typeof e.targetHandle === 'string' ? e.targetHandle : null,
            label: typeof e.label === 'string' ? e.label : undefined,
          }));

        const newGraph: WorkflowGraph = {
          nodes: importedNodes,
          edges: importedEdges,
          variables: (item.graph.variables as Record<string, unknown>) || {},
          settings: (item.graph.settings as WorkflowGraph['settings']) || {},
        };

        const validation = validateWorkflowGraph(newGraph);
        prepared.push({
          name: (item.name || 'Imported Workflow').trim().slice(0, 120) || 'Imported Workflow',
          description: (item.description || '').slice(0, 500),
          folderId: verifiedFolderId,
          tags: normalizeWorkflowTags(item.tags),
          graph: newGraph,
          validation,
        });
      }

      const importedIds: string[] = [];
      const now = nowIso();
      try {
        for (const wf of prepared) {
          const wfId = newId();
          const verId = newId();
          await db.run(
            `INSERT INTO workflows (id, workspace_id, folder_id, name, description, status, tags, current_draft_version_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)`,
            wfId,
            wsId,
            wf.folderId,
            wf.name,
            wf.description,
            JSON.stringify(wf.tags),
            verId,
            now,
            now
          );
          await db.run(
            `INSERT INTO workflow_versions (id, workflow_id, workspace_id, version_number, graph_definition, validation_result, snapshot_label, created_at)
             VALUES (?, ?, ?, 1, ?, ?, 'Imported snapshot', ?)`,
            verId,
            wfId,
            wsId,
            JSON.stringify(wf.graph),
            JSON.stringify(wf.validation),
            now
          );
          await syncWorkflowTriggers(db, wsId, wfId, verId, wf.graph, false);
          await writeAuditLog(db, wsId, auth.userId, 'workflow.imported', 'workflow', wfId, {
            name: wf.name,
            bundle: isBundle,
          });
          importedIds.push(wfId);
        }
      } catch (err) {
        return fail(500, err instanceof Error ? err.message : 'Failed to import workflow JSON.');
      }

      return json(
        {
          id: importedIds[0],
          importedIds,
          importedCount: importedIds.length,
          setupSteps: Array.from(new Set(setupSteps)),
          validation: prepared[0].validation,
        },
        201
      );
    });
  });
}

/**
 * F11 — n8n import branch. Converts the n8n export
 * (server/workflows/n8n-import.ts) and creates the draft workflow exactly the
 * way the native single-item import does, with the identical response shape.
 */
async function importFromN8n(
  auth: AuthContext,
  rawBody: Record<string, unknown>
): Promise<import('next/server').NextResponse> {
  const schema = z.object({
    source: z.literal('n8n'),
    name: z.string().max(120).optional(),
    data: z.any(),
  });
  const parsed = schema.safeParse(rawBody);
  if (!parsed.success || parsed.data.data === undefined || parsed.data.data === null) {
    return fail(400, 'Invalid n8n workflow export.');
  }

  const converted = convertN8nWorkflow(parsed.data.data, parsed.data.name);
  if (!converted) {
    return fail(400, 'Invalid n8n workflow export.');
  }

  return withUser(auth.userId, async (db) => {
    const wsId = auth.workspaceId;
    const { plan } = await getWorkspacePlan(db, wsId);
    const countRow = await db.get<{ cnt: number | string }>(
      'SELECT COUNT(*) AS cnt FROM workflows WHERE workspace_id = ? AND status != ? AND deleted_at IS NULL',
      wsId,
      'archived'
    );
    if (Number(countRow?.cnt || 0) + 1 > plan.limits.maxWorkflows) {
      return fail(
        403,
        `Plan limit reached (${plan.limits.maxWorkflows} workflows on ${plan.name} plan). Upgrade in Billing or import fewer workflows.`
      );
    }

    const graph = converted.graph;
    const setupSteps: string[] = [];
    for (const node of graph.nodes as WorkflowNode[]) {
      const nodeType = node.data?.nodeType || node.type;
      const def = getNodeDefinition(nodeType);
      if (!def) {
        setupSteps.push(
          `Node "${node.data?.label || node.id}" has no Flow Studio equivalent and was imported as an annotation.`
        );
        continue;
      }
      if (def.requiresCredentialProvider) {
        setupSteps.push(
          `Link a ${def.requiresCredentialProvider} connection for "${node.data?.label || def.name}."`
        );
      }
    }

    const validation = validateWorkflowGraph(graph);

    const wfId = newId();
    const verId = newId();
    const now = nowIso();
    try {
      await db.run(
        `INSERT INTO workflows (id, workspace_id, folder_id, name, description, status, tags, current_draft_version_id, created_at, updated_at)
         VALUES (?, ?, NULL, ?, '', 'draft', ?, ?, ?, ?)`,
        wfId,
        wsId,
        converted.name,
        JSON.stringify(normalizeWorkflowTags(undefined)),
        verId,
        now,
        now
      );
      await db.run(
        `INSERT INTO workflow_versions (id, workflow_id, workspace_id, version_number, graph_definition, validation_result, snapshot_label, created_at)
         VALUES (?, ?, ?, 1, ?, ?, 'Imported from n8n', ?)`,
        verId,
        wfId,
        wsId,
        JSON.stringify(graph),
        JSON.stringify(validation),
        now
      );
      try {
        await syncWorkflowTriggers(db, wsId, wfId, verId, graph, false);
      } catch {
        setupSteps.push('Review the imported schedule trigger — its cron expression could not be synced.');
      }
      await writeAuditLog(db, wsId, auth.userId, 'workflow.imported', 'workflow', wfId, {
        name: converted.name,
        source: 'n8n',
      });
    } catch (err) {
      return fail(500, err instanceof Error ? err.message : 'Failed to import n8n workflow.');
    }

    return json(
      {
        id: wfId,
        importedIds: [wfId],
        importedCount: 1,
        setupSteps: Array.from(new Set(setupSteps)),
        validation,
      },
      201
    );
  });
}
