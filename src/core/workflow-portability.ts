import { validateWorkflowGraph } from './graph-validator';
import { getNodeDefinition } from './node-registry';
import type {
  ValidationResult,
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNode,
} from './types';
import { normalizeWorkflowTags } from './workflow-filters';

export const PORTABLE_WORKFLOW_SCHEMA_VERSION = 1;

export interface PortableWorkflowConfig {
  schemaVersion: number;
  kind: 'flowstudio_workflow';
  exportedAt: string;
  name: string;
  description: string;
  tags: string[];
  versionNumber?: number;
  requiredProviders?: string[];
  graph: WorkflowGraph;
}

export interface PortableWorkflowBundle {
  schemaVersion: number;
  kind: 'flowstudio_bundle';
  exportedAt: string;
  workflowCount: number;
  workflows: PortableWorkflowConfig[];
}

export interface ParsedPortableWorkflowItem {
  name: string;
  description: string;
  tags: string[];
  nodeCount: number;
  edgeCount: number;
  triggerLabels: string[];
  requiredProviders: string[];
  strippedCredentialRefs: number;
  unsupportedNodeTypes: string[];
  validation: ValidationResult;
  graph: WorkflowGraph;
}

export interface ParsedPortableImportPreview {
  ok: boolean;
  mode: 'single' | 'bundle';
  workflows: ParsedPortableWorkflowItem[];
  errors: string[];
}

export function sanitizeGraphForExport(graph: WorkflowGraph): {
  graph: WorkflowGraph;
  requiredProviders: string[];
  strippedCredentialCount: number;
} {
  const providers = new Set<string>();
  let strippedCredentialCount = 0;

  const nodes: WorkflowNode[] = (Array.isArray(graph.nodes) ? graph.nodes : []).map((node) => {
    const nodeType = node.data?.nodeType || node.type;
    const def = getNodeDefinition(nodeType);
    if (def?.requiresCredentialProvider) {
      providers.add(def.requiresCredentialProvider);
    }

    const cfg: Record<string, unknown> = { ...(node.data?.config || {}) };
    if ('credentialId' in cfg && cfg.credentialId) {
      strippedCredentialCount += 1;
    }
    if ('credentialId' in cfg) {
      delete cfg.credentialId;
    }

    return {
      ...node,
      position: {
        x: Number(node.position?.x ?? 0),
        y: Number(node.position?.y ?? 0),
      },
      data: {
        ...node.data,
        label: node.data?.label || def?.name || nodeType,
        nodeType,
        config: cfg,
      },
    };
  });

  const nodeIds = new Set(nodes.map((n) => n.id));
  const edges: WorkflowEdge[] = (Array.isArray(graph.edges) ? graph.edges : [])
    .filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target))
    .map((e) => ({ ...e }));

  return {
    graph: {
      nodes,
      edges,
      variables: graph.variables ? { ...graph.variables } : {},
      settings: graph.settings ? { ...graph.settings } : {},
    },
    requiredProviders: Array.from(providers).sort(),
    strippedCredentialCount,
  };
}

export function buildPortableWorkflowConfig(input: {
  name: string;
  description?: string;
  tags?: unknown;
  versionNumber?: number;
  graph: WorkflowGraph;
  exportedAt?: string;
}): PortableWorkflowConfig {
  const { graph, requiredProviders } = sanitizeGraphForExport(input.graph);
  return {
    schemaVersion: PORTABLE_WORKFLOW_SCHEMA_VERSION,
    kind: 'flowstudio_workflow',
    exportedAt: input.exportedAt || new Date().toISOString(),
    name: String(input.name || 'Untitled Workflow').trim() || 'Untitled Workflow',
    description: String(input.description || ''),
    tags: normalizeWorkflowTags(input.tags),
    versionNumber: input.versionNumber ?? 1,
    requiredProviders,
    graph,
  };
}

export function buildPortableWorkspaceBundle(
  items: Array<{
    name: string;
    description?: string;
    tags?: unknown;
    versionNumber?: number;
    graph: WorkflowGraph;
  }>,
  exportedAt?: string
): PortableWorkflowBundle {
  const timestamp = exportedAt || new Date().toISOString();
  const workflows = items.map((item) =>
    buildPortableWorkflowConfig({
      ...item,
      exportedAt: timestamp,
    })
  );
  return {
    schemaVersion: PORTABLE_WORKFLOW_SCHEMA_VERSION,
    kind: 'flowstudio_bundle',
    exportedAt: timestamp,
    workflowCount: workflows.length,
    workflows,
  };
}

export function getWorkflowExportFilename(name: string): string {
  const slug = String(name || 'workflow')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'workflow'}.flowstudio.json`;
}

export function getBundleExportFilename(date: Date = new Date()): string {
  const day = date.toISOString().slice(0, 10);
  return `flowstudio-workflows-backup-${day}.json`;
}

function inspectPortableItem(raw: unknown, index: number): {
  item: ParsedPortableWorkflowItem | null;
  errors: string[];
} {
  const prefix = index >= 0 ? `Workflow #${index + 1}: ` : '';
  if (!raw || typeof raw !== 'object') {
    return { item: null, errors: [`${prefix}Expected a workflow configuration object.`] };
  }

  const obj = raw as Record<string, unknown>;
  const graphRaw = obj.graph as Record<string, unknown> | undefined;
  if (!graphRaw || !Array.isArray(graphRaw.nodes) || !Array.isArray(graphRaw.edges)) {
    return {
      item: null,
      errors: [`${prefix}Missing required "graph.nodes" or "graph.edges" arrays.`],
    };
  }

  const unsupportedNodeTypes: string[] = [];
  const triggerLabels: string[] = [];
  const requiredProviders = new Set<string>();
  let strippedCredentialRefs = 0;

  const normalizedNodes: WorkflowNode[] = [];
  for (let i = 0; i < graphRaw.nodes.length; i++) {
    const rawNode = graphRaw.nodes[i] as Record<string, unknown> | undefined;
    if (!rawNode || typeof rawNode !== 'object') {
      return { item: null, errors: [`${prefix}Node at index ${i} is not a valid object.`] };
    }
    const rawData =
      rawNode.data && typeof rawNode.data === 'object'
        ? (rawNode.data as Record<string, unknown>)
        : {};
    const nodeType = String(rawData.nodeType || rawNode.type || '').trim();
    const def = getNodeDefinition(nodeType);
    if (!def) {
      unsupportedNodeTypes.push(nodeType || '(empty)');
      continue;
    }

    if (def.isTrigger) {
      triggerLabels.push(def.name);
    }
    if (def.requiresCredentialProvider) {
      requiredProviders.add(def.requiresCredentialProvider);
    }

    const rawCfg =
      rawData.config && typeof rawData.config === 'object'
        ? ({ ...(rawData.config as Record<string, unknown>) } as Record<string, unknown>)
        : {};
    if ('credentialId' in rawCfg && rawCfg.credentialId) {
      strippedCredentialRefs += 1;
    }
    delete rawCfg.credentialId;

    const rawPos =
      rawNode.position && typeof rawNode.position === 'object'
        ? (rawNode.position as Record<string, unknown>)
        : {};

    normalizedNodes.push({
      id: String(rawNode.id || `node_${i + 1}`),
      type: def.isTrigger
        ? 'trigger'
        : nodeType === 'if_else' || nodeType === 'switch'
          ? 'condition'
          : 'action',
      version: Number(rawNode.version || def.version || 1),
      position: {
        x: Number.isFinite(Number(rawPos.x)) ? Number(rawPos.x) : 120 + (i % 4) * 220,
        y: Number.isFinite(Number(rawPos.y)) ? Number(rawPos.y) : 140 + Math.floor(i / 4) * 140,
      },
      data: {
        label: String(rawData.label || def.name),
        nodeType,
        config: rawCfg,
        notes: typeof rawData.notes === 'string' ? rawData.notes : undefined,
        disabled: Boolean(rawData.disabled),
      },
    });
  }

  if (unsupportedNodeTypes.length > 0) {
    return {
      item: null,
      errors: [
        `${prefix}Unsupported node type(s): ${Array.from(new Set(unsupportedNodeTypes)).join(', ')}.`,
      ],
    };
  }

  const normalizedEdges: WorkflowEdge[] = (graphRaw.edges as Array<Record<string, unknown>>)
    .filter((e) => e && typeof e === 'object' && typeof e.source === 'string' && typeof e.target === 'string')
    .map((e, i) => ({
      id: String(e.id || `edge_${i + 1}`),
      source: String(e.source),
      target: String(e.target),
      sourceHandle: typeof e.sourceHandle === 'string' ? e.sourceHandle : null,
      targetHandle: typeof e.targetHandle === 'string' ? e.targetHandle : null,
      label: typeof e.label === 'string' ? e.label : undefined,
    }));

  const graph: WorkflowGraph = {
    nodes: normalizedNodes,
    edges: normalizedEdges,
    variables:
      graphRaw.variables && typeof graphRaw.variables === 'object'
        ? (graphRaw.variables as Record<string, unknown>)
        : {},
    settings:
      graphRaw.settings && typeof graphRaw.settings === 'object'
        ? (graphRaw.settings as WorkflowGraph['settings'])
        : {},
  };

  const validation = validateWorkflowGraph(graph);
  const name =
    typeof obj.name === 'string' && obj.name.trim()
      ? obj.name.trim().slice(0, 120)
      : 'Imported Workflow';
  const description = typeof obj.description === 'string' ? obj.description.slice(0, 500) : '';
  const tags = normalizeWorkflowTags(obj.tags);

  return {
    item: {
      name,
      description,
      tags,
      nodeCount: normalizedNodes.length,
      edgeCount: normalizedEdges.length,
      triggerLabels: Array.from(new Set(triggerLabels)),
      requiredProviders: Array.from(requiredProviders).sort(),
      strippedCredentialRefs,
      unsupportedNodeTypes: [],
      validation,
      graph,
    },
    errors: [],
  };
}

export function parsePortableWorkflowInput(rawText: string): ParsedPortableImportPreview {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, mode: 'single', workflows: [], errors: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      mode: 'single',
      workflows: [],
      errors: ['Invalid JSON syntax. Please check braces, quotes, and commas.'],
    };
  }

  if (!parsed || typeof parsed !== 'object') {
    return {
      ok: false,
      mode: 'single',
      workflows: [],
      errors: ['Portable workflow JSON must be a JSON object.'],
    };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.kind === 'flowstudio_bundle' || Array.isArray(obj.workflows)) {
    const rawList = Array.isArray(obj.workflows) ? obj.workflows : [];
    if (rawList.length === 0) {
      return {
        ok: false,
        mode: 'bundle',
        workflows: [],
        errors: ['Backup bundle contains no workflows.'],
      };
    }
    const items: ParsedPortableWorkflowItem[] = [];
    const errors: string[] = [];
    rawList.forEach((entry, idx) => {
      const inspected = inspectPortableItem(entry, idx);
      if (inspected.item) items.push(inspected.item);
      if (inspected.errors.length > 0) errors.push(...inspected.errors);
    });
    return {
      ok: errors.length === 0 && items.length > 0,
      mode: 'bundle',
      workflows: items,
      errors,
    };
  }

  const single = inspectPortableItem(obj, -1);
  return {
    ok: single.errors.length === 0 && single.item !== null,
    mode: 'single',
    workflows: single.item ? [single.item] : [],
    errors: single.errors,
  };
}
