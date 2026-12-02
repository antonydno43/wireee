import {
  extractFieldsForPicker,
  resolveTemplateString,
  type ExpressionScope,
  type ExpressionWarning,
} from '../../core/expression-engine';
import { getNodeDefinition } from '../../core/node-registry';
import type { ExecutionRecord, WorkflowEdge, WorkflowNode } from '../../core/types';

export type OutputDataSource = 'live_execution' | 'node_test' | 'sample_preview';

export interface InspectedNodeData {
  node: WorkflowNode;
  relation: 'previous_selection' | 'upstream_node' | 'trigger_fallback';
  source: OutputDataSource;
  output: unknown;
  fields: Array<{ path: string; type: string; preview: string }>;
}

export interface EvaluatedExpressionEntry {
  fieldKey: string;
  fieldLabel: string;
  fieldPath: string;
  template: string;
  value: unknown;
  warnings: ExpressionWarning[];
  errors: string[];
}

export interface VariableInspectorState {
  scope: ExpressionScope;
  inspectedPrevious: InspectedNodeData | null;
  triggerData: {
    output: unknown;
    source: OutputDataSource;
    fields: Array<{ path: string; type: string; preview: string }>;
  };
  evaluatedExpressions: EvaluatedExpressionEntry[];
}

function parseMaybeJson(val: unknown): unknown {
  if (typeof val !== 'string') return val;
  const trimmed = val.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch {
    return val;
  }
}

export function resolveNodeOutputWithSource(
  node: WorkflowNode,
  lastExecution: ExecutionRecord | null,
  nodeTestOutputs: Record<string, unknown>
): { output: unknown; source: OutputDataSource } {
  const step = lastExecution?.steps?.find((s) => s.node_id === node.id);
  if (step?.output_data !== undefined && step?.output_data !== null) {
    return { output: step.output_data, source: 'live_execution' };
  }
  if (node.id in nodeTestOutputs && nodeTestOutputs[node.id] !== undefined) {
    return { output: nodeTestOutputs[node.id], source: 'node_test' };
  }
  const def = getNodeDefinition(node.data.nodeType);
  if (def?.isTrigger && node.data.config?.testPayload !== undefined) {
    return { output: parseMaybeJson(node.data.config.testPayload), source: 'sample_preview' };
  }
  return { output: def?.sampleOutput ?? {}, source: 'sample_preview' };
}

export function extractNodeMappedExpressions(
  node: WorkflowNode
): Array<{ fieldKey: string; fieldLabel: string; fieldPath: string; template: string }> {
  const def = getNodeDefinition(node.data.nodeType);
  const fieldLabelMap = new Map(
    (def?.configFields || []).map((f) => [f.key, f.label])
  );
  const results: Array<{
    fieldKey: string;
    fieldLabel: string;
    fieldPath: string;
    template: string;
  }> = [];

  const config = node.data?.config || {};

  function walk(val: unknown, rootKey: string, currentPath: string) {
    if (typeof val === 'string') {
      if (val.includes('{{')) {
        results.push({
          fieldKey: rootKey,
          fieldLabel: fieldLabelMap.get(rootKey) || rootKey,
          fieldPath: currentPath,
          template: val,
        });
      }
      return;
    }
    if (Array.isArray(val)) {
      val.forEach((item, idx) => walk(item, rootKey, `${currentPath}[${idx}]`));
      return;
    }
    if (val && typeof val === 'object') {
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        walk(v, rootKey, `${currentPath}.${k}`);
      }
    }
  }

  for (const [key, val] of Object.entries(config)) {
    if (key === 'testPayload') continue;
    walk(val, key, key);
  }

  return results;
}

export function buildVariableInspectorState(params: {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  selectedNodeId: string | null;
  previousSelectedNodeId: string | null;
  lastExecution: ExecutionRecord | null;
  nodeTestOutputs: Record<string, unknown>;
  variables?: Record<string, unknown>;
}): VariableInspectorState {
  const {
    nodes,
    edges,
    selectedNodeId,
    previousSelectedNodeId,
    lastExecution,
    nodeTestOutputs,
    variables = {},
  } = params;

  const triggerNode = nodes.find(
    (n) => n.type === 'trigger' || (n.data?.nodeType || '').endsWith('_trigger')
  );

  let triggerOutput: unknown = {};
  let triggerSource: OutputDataSource = 'sample_preview';

  if (lastExecution?.trigger_data !== undefined && lastExecution?.trigger_data !== null) {
    triggerOutput = lastExecution.trigger_data;
    triggerSource = 'live_execution';
  } else if (triggerNode) {
    const resolved = resolveNodeOutputWithSource(triggerNode, lastExecution, nodeTestOutputs);
    triggerOutput = resolved.output;
    triggerSource = resolved.source;
  }

  const nodeOutputsMap: Record<string, unknown> = {};
  for (const n of nodes) {
    nodeOutputsMap[n.id] = resolveNodeOutputWithSource(n, lastExecution, nodeTestOutputs).output;
  }

  const selectedNode = selectedNodeId
    ? nodes.find((n) => n.id === selectedNodeId) || null
    : null;

  const incomingEdge = selectedNode
    ? edges.find((e) => e.target === selectedNode.id)
    : undefined;
  const upstreamNode = incomingEdge
    ? nodes.find((n) => n.id === incomingEdge.source) || null
    : null;

  const prevSelectedNode =
    previousSelectedNodeId && previousSelectedNodeId !== selectedNodeId
      ? nodes.find((n) => n.id === previousSelectedNodeId) || null
      : null;

  let inspectedPrevious: InspectedNodeData | null = null;
  const candidateNode = prevSelectedNode || upstreamNode || triggerNode || null;

  if (candidateNode) {
    const relation: InspectedNodeData['relation'] = prevSelectedNode
      ? 'previous_selection'
      : upstreamNode
        ? 'upstream_node'
        : 'trigger_fallback';
    const resolved = resolveNodeOutputWithSource(candidateNode, lastExecution, nodeTestOutputs);
    const prefix = `nodes.${candidateNode.id}`;
    inspectedPrevious = {
      node: candidateNode,
      relation,
      source: resolved.source,
      output: resolved.output,
      fields: extractFieldsForPicker(resolved.output, prefix),
    };
  }

  const prevScopeValue = upstreamNode
    ? nodeOutputsMap[upstreamNode.id]
    : prevSelectedNode
      ? nodeOutputsMap[prevSelectedNode.id]
      : triggerOutput;

  const scope: ExpressionScope = {
    trigger: triggerOutput,
    input: prevScopeValue,
    prev: prevScopeValue,
    nodes: nodeOutputsMap,
    vars: variables,
  };

  const evaluatedExpressions: EvaluatedExpressionEntry[] = selectedNode
    ? extractNodeMappedExpressions(selectedNode).map((entry) => {
        const res = resolveTemplateString(entry.template, scope);
        return {
          ...entry,
          value: res.value,
          warnings: res.warnings,
          errors: res.errors,
        };
      })
    : [];

  return {
    scope,
    inspectedPrevious,
    triggerData: {
      output: triggerOutput,
      source: triggerSource,
      fields: extractFieldsForPicker(triggerOutput, 'trigger'),
    },
    evaluatedExpressions,
  };
}
