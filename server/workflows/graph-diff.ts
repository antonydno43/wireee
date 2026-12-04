import type { WorkflowGraph, WorkflowNode } from '@/core/types';

/**
 * F12 — pure workflow graph diff (used by GET /api/workflows/[id]/versions/diff).
 *
 * Nodes are compared by id: added / removed / changed (with the names of the
 * fields that changed). Connections are compared as {from, to} node-id pairs
 * (multiset-aware, so parallel edges diff correctly).
 */

export interface VersionMeta {
  id: string;
  version_number: number;
  created_at: string;
  snapshot_label: string;
}

export interface DiffNodeMeta {
  id: string;
  label: string;
  type: string;
}

export interface DiffChangedNode {
  node_id: string;
  label: string;
  fields: string[];
}

export interface DiffConnection {
  from: string;
  to: string;
}

export interface WorkflowGraphDiff {
  a: { version_number: number; created_at: string; snapshot_label: string };
  b: { version_number: number; created_at: string; snapshot_label: string };
  nodes: {
    added: DiffNodeMeta[];
    removed: DiffNodeMeta[];
    changed: DiffChangedNode[];
  };
  connections: {
    added: DiffConnection[];
    removed: DiffConnection[];
  };
  summary: {
    added: number;
    removed: number;
    changed: number;
  };
}

function nodeMeta(node: WorkflowNode): DiffNodeMeta {
  return {
    id: node.id,
    label: String(node.data?.label ?? node.id),
    type: String(node.data?.nodeType ?? node.type ?? ''),
  };
}

function stableStringify(value: unknown): string {
  return JSON.stringify(value ?? null);
}

/** Field-level node comparison; returns the names of the fields that differ. */
function changedNodeFields(a: WorkflowNode, b: WorkflowNode): string[] {
  const fields: string[] = [];

  if (String(a.data?.label ?? '') !== String(b.data?.label ?? '')) {
    fields.push('label');
  }
  const typeA = String(a.data?.nodeType ?? a.type ?? '');
  const typeB = String(b.data?.nodeType ?? b.type ?? '');
  if (typeA !== typeB) {
    fields.push('type');
  }
  if (stableStringify(a.position) !== stableStringify(b.position)) {
    fields.push('position');
  }
  if (Number(a.version || 1) !== Number(b.version || 1)) {
    fields.push('version');
  }
  if ((a.data?.disabled ?? false) !== (b.data?.disabled ?? false)) {
    fields.push('disabled');
  }

  const configA = a.data?.config ?? {};
  const configB = b.data?.config ?? {};
  const configKeys = new Set([...Object.keys(configA), ...Object.keys(configB)]);
  for (const key of configKeys) {
    if (stableStringify(configA[key]) !== stableStringify(configB[key])) {
      fields.push(`config.${key}`);
    }
  }
  return fields;
}

function connectionKey(from: string, to: string): string {
  return `${from}\u0000${to}`;
}

export function diffWorkflowGraphs(
  a: WorkflowGraph,
  b: WorkflowGraph,
  metaA: VersionMeta,
  metaB: VersionMeta
): WorkflowGraphDiff {
  const nodesA = new Map<string, WorkflowNode>();
  for (const node of a.nodes || []) nodesA.set(node.id, node);
  const nodesB = new Map<string, WorkflowNode>();
  for (const node of b.nodes || []) nodesB.set(node.id, node);

  const added: DiffNodeMeta[] = [];
  const removed: DiffNodeMeta[] = [];
  const changed: DiffChangedNode[] = [];

  for (const [id, node] of nodesB) {
    const prev = nodesA.get(id);
    if (!prev) {
      added.push(nodeMeta(node));
      continue;
    }
    const fields = changedNodeFields(prev, node);
    if (fields.length > 0) {
      changed.push({ node_id: id, label: nodeMeta(node).label, fields });
    }
  }
  for (const [id, node] of nodesA) {
    if (!nodesB.has(id)) {
      removed.push(nodeMeta(node));
    }
  }

  // Connections as multiset of {from, to} pairs.
  const countA = new Map<string, number>();
  for (const edge of a.edges || []) {
    if (!edge?.source || !edge?.target) continue;
    const key = connectionKey(edge.source, edge.target);
    countA.set(key, (countA.get(key) || 0) + 1);
  }
  const countB = new Map<string, number>();
  for (const edge of b.edges || []) {
    if (!edge?.source || !edge?.target) continue;
    const key = connectionKey(edge.source, edge.target);
    countB.set(key, (countB.get(key) || 0) + 1);
  }

  const connectionsAdded: DiffConnection[] = [];
  for (const [key, count] of countB) {
    const prev = countA.get(key) || 0;
    const [from, to] = key.split('\u0000');
    for (let i = 0; i < count - prev; i++) {
      connectionsAdded.push({ from, to });
    }
  }
  const connectionsRemoved: DiffConnection[] = [];
  for (const [key, count] of countA) {
    const next = countB.get(key) || 0;
    const [from, to] = key.split('\u0000');
    for (let i = 0; i < count - next; i++) {
      connectionsRemoved.push({ from, to });
    }
  }

  return {
    a: {
      version_number: metaA.version_number,
      created_at: metaA.created_at,
      snapshot_label: metaA.snapshot_label,
    },
    b: {
      version_number: metaB.version_number,
      created_at: metaB.created_at,
      snapshot_label: metaB.snapshot_label,
    },
    nodes: { added, removed, changed },
    connections: { added: connectionsAdded, removed: connectionsRemoved },
    summary: {
      added: added.length,
      removed: removed.length,
      changed: changed.length,
    },
  };
}
