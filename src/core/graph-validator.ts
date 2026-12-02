import { validateExpressionSyntax } from './expression-engine';
import { getNodeDefinition } from './node-registry';
import type {
  ValidationIssue,
  ValidationResult,
  WorkflowEdge,
  WorkflowGraph,
  WorkflowNode,
} from './types';

function checkStringExpressions(
  val: unknown,
  nodeId: string,
  fieldKey: string,
  errors: ValidationIssue[]
) {
  if (typeof val === 'string') {
    const exprErrors = validateExpressionSyntax(val);
    for (const msg of exprErrors) {
      errors.push({
        nodeId,
        code: 'INVALID_EXPRESSION',
        field: fieldKey,
        severity: 'error',
        message: `Expression error in "${fieldKey}": ${msg}`,
      });
    }
  } else if (Array.isArray(val)) {
    val.forEach((item) => checkStringExpressions(item, nodeId, fieldKey, errors));
  } else if (val && typeof val === 'object') {
    for (const v of Object.values(val)) {
      checkStringExpressions(v, nodeId, fieldKey, errors);
    }
  }
}

export function validateWorkflowGraph(
  graph: WorkflowGraph,
  options?: { availableConnectionIds?: Set<string> }
): ValidationResult {
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];

  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return {
      valid: false,
      errors: [
        {
          code: 'INVALID_WORKFLOW_SCHEMA',
          severity: 'error',
          message: 'Workflow graph must include nodes and edges arrays.',
        },
      ],
      warnings: [],
    };
  }

  const nodeIds = new Set<string>();
  const nodeMap = new Map<string, WorkflowNode>();
  const triggerNodes: WorkflowNode[] = [];

  // 1-6. Validate nodes, IDs, types, versions, required config, credentials, expressions
  for (const node of graph.nodes) {
    if (!node.id || typeof node.id !== 'string') {
      errors.push({
        code: 'INVALID_NODE_ID',
        severity: 'error',
        message: 'Every node must have a valid string ID.',
      });
      continue;
    }

    if (nodeIds.has(node.id)) {
      errors.push({
        nodeId: node.id,
        code: 'DUPLICATE_NODE_ID',
        severity: 'error',
        message: `Duplicate node ID "${node.id}".`,
      });
      continue;
    }
    nodeIds.add(node.id);
    nodeMap.set(node.id, node);

    const nodeType = node.data?.nodeType || node.type;
    const def = getNodeDefinition(nodeType);
    if (!def) {
      errors.push({
        nodeId: node.id,
        code: 'UNKNOWN_NODE_TYPE',
        severity: 'error',
        message: `Unknown node type "${nodeType}".`,
      });
      continue;
    }

    if (node.version !== undefined && node.version !== def.version) {
      warnings.push({
        nodeId: node.id,
        code: 'NODE_VERSION_MISMATCH',
        severity: 'warning',
        message: `Node "${node.data?.label || def.name}" uses version ${node.version}; latest is ${def.version}.`,
      });
    }

    if (!def.implemented) {
      errors.push({
        nodeId: node.id,
        code: 'UNSUPPORTED_NODE_TYPE',
        severity: 'error',
        message: `"${def.name}" requires external event connector setup before execution.`,
      });
    }

    if (def.isTrigger) {
      triggerNodes.push(node);
    }

    const config = node.data?.config || {};

    // Required config fields & credentials
    for (const field of def.configFields) {
      const value = config[field.key];
      const isMissing =
        value === undefined ||
        value === null ||
        (typeof value === 'string' && value.trim() === '');

      if (field.required && isMissing) {
        errors.push({
          nodeId: node.id,
          code: field.type === 'credential' ? 'MISSING_CREDENTIAL' : 'MISSING_REQUIRED_FIELD',
          field: field.key,
          severity: 'error',
          message: `${field.label} is required on "${node.data?.label || def.name}".`,
        });
      }

      if (
        field.type === 'credential' &&
        typeof value === 'string' &&
        value.trim() !== '' &&
        options?.availableConnectionIds &&
        !options.availableConnectionIds.has(value)
      ) {
        errors.push({
          nodeId: node.id,
          code: 'MISSING_CREDENTIAL_REFERENCE',
          field: field.key,
          severity: 'error',
          message: `Referenced credential "${value}" does not exist in this workspace.`,
        });
      }

      if (field.type === 'json' && typeof value === 'string' && value.trim() !== '') {
        try {
          JSON.parse(value);
        } catch {
          errors.push({
            nodeId: node.id,
            code: 'INVALID_JSON',
            field: field.key,
            severity: 'error',
            message: `${field.label} contains invalid JSON.`,
          });
        }
      }

      if (value !== undefined) {
        checkStringExpressions(value, node.id, field.key, errors);
      }
    }

    // Node-specific validation
    if (nodeType === 'http_request') {
      const urlVal = String(config.url || '').trim();
      if (urlVal && !urlVal.includes('{{')) {
        try {
          const parsed = new URL(urlVal);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            errors.push({
              nodeId: node.id,
              code: 'INVALID_URL_PROTOCOL',
              field: 'url',
              severity: 'error',
              message: 'HTTP Request URL must use http:// or https://.',
            });
          }
        } catch {
          errors.push({
            nodeId: node.id,
            code: 'INVALID_URL',
            field: 'url',
            severity: 'error',
            message: 'HTTP Request URL is not a valid URL.',
          });
        }
      }
    }

    if (nodeType === 'if_else') {
      const rawConds = config.conditions;
      let conds = rawConds;
      if (typeof rawConds === 'string') {
        try {
          conds = JSON.parse(rawConds);
        } catch {
          conds = null;
        }
      }
      if (!Array.isArray(conds) || conds.length === 0) {
        errors.push({
          nodeId: node.id,
          code: 'INVALID_CONDITIONS',
          field: 'conditions',
          severity: 'error',
          message: 'IF / ELSE requires at least one condition rule.',
        });
      }
    }
  }

  // Trigger presence check
  if (triggerNodes.length === 0) {
    errors.push({
      code: 'MISSING_TRIGGER',
      severity: 'error',
      message: 'Workflow must include at least one Trigger node.',
    });
  } else if (triggerNodes.length > 1) {
    warnings.push({
      code: 'MULTIPLE_TRIGGERS',
      severity: 'warning',
      message: 'Workflow has multiple triggers; only the invoking trigger executes per run.',
    });
  }

  // Validate edges
  const edgeIds = new Set<string>();
  const adj = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const id of nodeIds) {
    adj.set(id, []);
    inDegree.set(id, 0);
  }

  for (const edge of graph.edges) {
    if (!edge.id) {
      errors.push({
        code: 'INVALID_EDGE_ID',
        severity: 'error',
        message: 'Every edge must have a unique ID.',
      });
      continue;
    }
    if (edgeIds.has(edge.id)) {
      errors.push({
        edgeId: edge.id,
        code: 'DUPLICATE_EDGE_ID',
        severity: 'error',
        message: `Duplicate edge ID "${edge.id}".`,
      });
      continue;
    }
    edgeIds.add(edge.id);

    const src = nodeMap.get(edge.source);
    const tgt = nodeMap.get(edge.target);
    if (!src) {
      errors.push({
        edgeId: edge.id,
        code: 'INVALID_SOURCE_NODE',
        severity: 'error',
        message: `Edge references missing source node "${edge.source}".`,
      });
      continue;
    }
    if (!tgt) {
      errors.push({
        edgeId: edge.id,
        code: 'INVALID_TARGET_NODE',
        severity: 'error',
        message: `Edge references missing target node "${edge.target}".`,
      });
      continue;
    }
    if (edge.source === edge.target) {
      errors.push({
        edgeId: edge.id,
        nodeId: edge.source,
        code: 'SELF_LOOP_NOT_ALLOWED',
        severity: 'error',
        message: 'A node cannot connect directly to itself.',
      });
      continue;
    }

    const srcDef = getNodeDefinition(src.data?.nodeType || src.type);
    const tgtDef = getNodeDefinition(tgt.data?.nodeType || tgt.type);

    if (srcDef && edge.sourceHandle) {
      const validOut = srcDef.outputPorts.some((p) => p.id === edge.sourceHandle);
      if (!validOut) {
        errors.push({
          edgeId: edge.id,
          nodeId: src.id,
          code: 'INVALID_SOURCE_PORT',
          severity: 'error',
          message: `Invalid output port "${edge.sourceHandle}" on "${src.data?.label || srcDef.name}".`,
        });
      }
    }

    if (tgtDef) {
      if (tgtDef.isTrigger) {
        errors.push({
          edgeId: edge.id,
          nodeId: tgt.id,
          code: 'INVALID_TRIGGER_INCOMING_EDGE',
          severity: 'error',
          message: `Trigger node "${tgt.data?.label || tgtDef.name}" cannot accept incoming connections.`,
        });
      } else if (edge.targetHandle) {
        const validIn = tgtDef.inputPorts.some((p) => p.id === edge.targetHandle);
        if (!validIn) {
          errors.push({
            edgeId: edge.id,
            nodeId: tgt.id,
            code: 'INVALID_TARGET_PORT',
            severity: 'error',
            message: `Invalid input port "${edge.targetHandle}" on "${tgt.data?.label || tgtDef.name}".`,
          });
        }
      }
    }

    adj.get(edge.source)!.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) || 0) + 1);
  }

  // Merge node validation
  for (const node of graph.nodes) {
    const nodeType = node.data?.nodeType || node.type;
    if (nodeType === 'merge') {
      const incomingCount = inDegree.get(node.id) || 0;
      if (incomingCount < 2) {
        warnings.push({
          nodeId: node.id,
          code: 'MERGE_SINGLE_INPUT',
          severity: 'warning',
          message: `Merge node "${node.data?.label || 'Merge'}" has fewer than 2 incoming branches.`,
        });
      }
    }
  }

  // Reachability from triggers (BFS)
  const reachable = new Set<string>();
  const queue = triggerNodes.map((n) => n.id);
  for (const id of queue) reachable.add(id);

  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const nxt of adj.get(curr) || []) {
      if (!reachable.has(nxt)) {
        reachable.add(nxt);
        queue.push(nxt);
      }
    }
  }

  for (const node of graph.nodes) {
    if (!reachable.has(node.id)) {
      warnings.push({
        nodeId: node.id,
        code: 'UNREACHABLE_NODE',
        severity: 'warning',
        message: `Node "${node.data?.label || node.id}" is disconnected from any trigger and will not execute.`,
      });
    }
  }

  // Topological sort (Kahn's algorithm) for unsupported cycle detection
  const tempIn = new Map(inDegree);
  const topoQueue: string[] = [];
  for (const [id, deg] of tempIn.entries()) {
    if (deg === 0) topoQueue.push(id);
  }

  let visitedCount = 0;
  while (topoQueue.length > 0) {
    const curr = topoQueue.shift()!;
    visitedCount++;
    for (const nxt of adj.get(curr) || []) {
      const nextDeg = (tempIn.get(nxt) || 0) - 1;
      tempIn.set(nxt, nextDeg);
      if (nextDeg === 0) topoQueue.push(nxt);
    }
  }

  if (visitedCount < nodeIds.size) {
    const cyclicNodeIds = [...tempIn.entries()]
      .filter(([, deg]) => deg > 0)
      .map(([id]) => id);
    errors.push({
      nodeId: cyclicNodeIds[0],
      code: 'CYCLE_DETECTED',
      severity: 'error',
      message:
        'Workflow contains a circular dependency cycle. Use a Loop Over Items node for structured iteration.',
    });
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

export function getTopologicalOrder(graph: WorkflowGraph): string[] {
  const adj = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const n of graph.nodes) {
    adj.set(n.id, []);
    inDegree.set(n.id, 0);
  }
  for (const e of graph.edges) {
    if (adj.has(e.source) && inDegree.has(e.target)) {
      adj.get(e.source)!.push(e.target);
      inDegree.set(e.target, (inDegree.get(e.target) || 0) + 1);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  const order: string[] = [];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    order.push(curr);
    for (const nxt of adj.get(curr) || []) {
      const d = (inDegree.get(nxt) || 0) - 1;
      inDegree.set(nxt, d);
      if (d === 0) queue.push(nxt);
    }
  }
  return order;
}

export function getIncomingEdges(graph: WorkflowGraph, nodeId: string): WorkflowEdge[] {
  return graph.edges.filter((e) => e.target === nodeId);
}

export function getOutgoingEdges(graph: WorkflowGraph, nodeId: string): WorkflowEdge[] {
  return graph.edges.filter((e) => e.source === nodeId);
}
