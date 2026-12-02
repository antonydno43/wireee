import type { WorkflowGraph, WorkflowNode, WorkflowVersionRecord } from './types';

export interface VersionDiffSummary {
  addedNodes: string[];
  removedNodes: string[];
  modifiedNodes: string[];
  edgeDelta: number;
  isIdentical: boolean;
}

function stableNodeSignature(node: WorkflowNode): string {
  return JSON.stringify({
    type: node.data?.nodeType || node.type,
    label: node.data?.label || '',
    config: node.data?.config || {},
    disabled: Boolean(node.data?.disabled),
  });
}

function stableEdgeSignature(graph: WorkflowGraph): string[] {
  return (graph.edges || [])
    .map((e) => `${e.source}:${e.sourceHandle || ''}->${e.target}:${e.targetHandle || ''}`)
    .sort();
}

export function computeVersionDiff(
  currentGraph: WorkflowGraph,
  snapshotGraph: WorkflowGraph
): VersionDiffSummary {
  const currentNodes = new Map<string, WorkflowNode>(
    (currentGraph.nodes || []).map((n) => [n.id, n])
  );
  const snapshotNodes = new Map<string, WorkflowNode>(
    (snapshotGraph.nodes || []).map((n) => [n.id, n])
  );

  const addedNodes: string[] = [];
  const removedNodes: string[] = [];
  const modifiedNodes: string[] = [];

  for (const [id, node] of snapshotNodes.entries()) {
    const label = node.data?.label || id;
    const cur = currentNodes.get(id);
    if (!cur) {
      // Snapshot has a node not in current (reverting would restore it)
      addedNodes.push(label);
    } else if (stableNodeSignature(cur) !== stableNodeSignature(node)) {
      modifiedNodes.push(label);
    }
  }

  for (const [id, node] of currentNodes.entries()) {
    if (!snapshotNodes.has(id)) {
      removedNodes.push(node.data?.label || id);
    }
  }

  const edgeDelta = (snapshotGraph.edges?.length || 0) - (currentGraph.edges?.length || 0);
  const edgesMatch =
    JSON.stringify(stableEdgeSignature(currentGraph)) ===
    JSON.stringify(stableEdgeSignature(snapshotGraph));

  const isIdentical =
    addedNodes.length === 0 &&
    removedNodes.length === 0 &&
    modifiedNodes.length === 0 &&
    edgesMatch;

  return {
    addedNodes,
    removedNodes,
    modifiedNodes,
    edgeDelta,
    isIdentical,
  };
}

export function formatVersionMeta(
  version: WorkflowVersionRecord,
  currentDraftId: string | null,
  publishedId: string | null
): {
  isCurrentDraft: boolean;
  isPublished: boolean;
  label: string;
  kindText: string;
} {
  const isCurrentDraft = currentDraftId === version.id;
  const isPublished = publishedId === version.id || Boolean(version.published_at);
  const label = (version.snapshot_label || '').trim();

  const parts: string[] = [];
  if (isCurrentDraft) parts.push('Current Draft');
  if (isPublished) parts.push('Published');
  if (!isCurrentDraft && !isPublished) {
    parts.push(label ? 'Snapshot' : 'Revision');
  }

  return {
    isCurrentDraft,
    isPublished,
    label,
    kindText: parts.join(' · '),
  };
}
