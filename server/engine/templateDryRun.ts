import {
  resolveTemplateString,
  resolveValueDeep,
  type ExpressionScope,
} from '../../src/core/expression-engine';
import { getNodeDefinition } from '../../src/core/node-registry';
import { extractTemplateDefaultTriggerData } from '../../src/core/template-tags';
import type {
  TemplateDryRunResult,
  TemplateDryRunStep,
  WorkflowEdge,
  WorkflowNode,
  WorkflowTemplate,
} from '../../src/core/types';
import { assertSafeOutboundUrl } from '../security/ssrf';
import { executeSingleNode, type NodeRunResult } from './executor';

const SIMULATED_EXTERNAL_TYPES = new Set([
  'http_request',
  'wait_delay',
  'resend_email',
  'supabase_query',
  'slack_message',
  'discord_message',
  'google_sheets',
  'gmail_action',
  'microsoft_outlook',
  'microsoft_excel',
  'microsoft_sharepoint',
  // Engine-extension nodes that persist execution/workspace state — a dry run
  // has no live execution or database client, so they are simulated too.
  'approval_gate',
  'call_workflow',
  'data_store_append',
  'data_store_query',
]);

async function simulateExternalNode(
  node: WorkflowNode,
  scope: ExpressionScope
): Promise<NodeRunResult> {
  const nodeType = node.data?.nodeType || node.type;
  const resolvedRes = resolveValueDeep(node.data?.config || {}, scope);
  if (resolvedRes.errors.length > 0) {
    throw new Error(resolvedRes.errors.join('; '));
  }
  const cfg = (resolvedRes.value || {}) as Record<string, unknown>;

  switch (nodeType) {
    case 'http_request': {
      const method = String(cfg.method || 'GET').toUpperCase();
      const rawUrl = String(cfg.url || '').trim();
      if (rawUrl) {
        await assertSafeOutboundUrl(rawUrl);
      }
      let bodySample: unknown = getNodeDefinition('http_request')?.sampleOutput?.body ?? {
        ok: true,
      };
      if (rawUrl.includes('jsonplaceholder.typicode.com/todos/')) {
        bodySample = {
          userId: 1,
          id: Number(rawUrl.split('/').pop()) || 1,
          title: 'delectus aut autem',
          completed: false,
        };
      } else if (rawUrl.includes('jsonplaceholder.typicode.com/users/')) {
        bodySample = {
          id: Number(rawUrl.split('/').pop()) || 1,
          name: 'Leanne Graham',
          email: 'sincere@april.biz',
        };
      } else if (rawUrl.includes('jsonplaceholder.typicode.com/posts')) {
        bodySample = [
          { id: 1, userId: 1, title: 'Simulated post item 1' },
          { id: 2, userId: 1, title: 'Simulated post item 2' },
        ];
      }
      return {
        output: {
          simulated: true,
          status: 200,
          ok: true,
          method,
          url: rawUrl,
          headers: { 'content-type': 'application/json' },
          body: bodySample,
        },
      };
    }

    case 'wait_delay':
      return {
        output: {
          simulated: true,
          waited: true,
          duration: Number(cfg.duration || 1),
          unit: String(cfg.unit || 'seconds'),
        },
      };

    case 'resend_email':
      return {
        output: {
          simulated: true,
          provider: 'resend',
          delivered: true,
          messageId: `sim_resend_${Date.now().toString(36)}`,
          to: cfg.to ?? 'recipient@example.com',
          subject: cfg.subject ?? '(no subject)',
        },
      };

    case 'supabase_query':
      return {
        output: {
          simulated: true,
          provider: 'supabase',
          operation: cfg.operation ?? 'select',
          table: cfg.table ?? 'records',
          rowCount: 1,
          data: [cfg.payload ?? { id: 'sim_row_1' }],
        },
      };

    case 'slack_message':
      return {
        output: {
          simulated: true,
          provider: 'slack',
          ok: true,
          channel: cfg.channel ?? '#general',
          text: cfg.text ?? '',
          ts: '1732752000.000100',
        },
      };

    case 'discord_message':
      return {
        output: {
          simulated: true,
          provider: 'discord',
          ok: true,
          username: cfg.username ?? 'Flow Studio',
          content: cfg.content ?? '',
        },
      };

    case 'google_sheets':
      return {
        output: {
          simulated: true,
          provider: 'google_sheets',
          operation: cfg.operation ?? 'read_rows',
          range: cfg.range ?? 'Sheet1!A1:D10',
          rows: [
            ['Name', 'Email', 'Status'],
            ['Aarav Mehta', 'aarav@example.com', 'Active'],
          ],
          rowCount: 2,
        },
      };

    case 'gmail_action':
      return {
        output: {
          simulated: true,
          provider: 'gmail',
          operation: cfg.operation ?? 'send_email',
          ok: true,
        },
      };

    case 'microsoft_outlook':
      return {
        output: {
          simulated: true,
          provider: 'microsoft_outlook',
          operation: cfg.operation ?? 'search_messages',
          messages: [
            { id: 'sim_msg_1', subject: 'Monthly invoice #1042', from: 'billing@example.com' },
          ],
        },
      };

    case 'microsoft_excel':
      return {
        output: {
          simulated: true,
          provider: 'microsoft_excel',
          operation: cfg.operation ?? 'get_rows',
          rows: [{ id: 1, status: 'Ready' }],
        },
      };

    case 'microsoft_sharepoint':
      return {
        output: {
          simulated: true,
          provider: 'microsoft_sharepoint',
          operation: cfg.operation ?? 'get_list_items',
          items: [
            { id: '1', title: 'Q4 Launch Checklist', status: 'In Progress' },
            { id: '2', title: 'Ops Sync Notes', status: 'Approved' },
          ],
        },
      };

    default:
      return {
        output: {
          simulated: true,
          ...(getNodeDefinition(nodeType)?.sampleOutput || {}),
        },
      };
  }
}

export async function simulateTemplateDryRun(
  template: WorkflowTemplate,
  triggerOverride?: unknown
): Promise<TemplateDryRunResult> {
  const startedMs = Date.now();
  const triggerData =
    triggerOverride !== undefined
      ? triggerOverride
      : extractTemplateDefaultTriggerData(template);

  const graph = template.graph;
  const nodeMap = new Map<string, WorkflowNode>(graph.nodes.map((n) => [n.id, n]));
  const incomingMap = new Map<string, WorkflowEdge[]>();
  const outgoingMap = new Map<string, WorkflowEdge[]>();

  for (const n of graph.nodes) {
    incomingMap.set(n.id, []);
    outgoingMap.set(n.id, []);
  }
  for (const e of graph.edges) {
    incomingMap.get(e.target)?.push(e);
    outgoingMap.get(e.source)?.push(e);
  }

  const nodeOutputs: Record<string, unknown> = {};
  const completed = new Set<string>();
  const skipped = new Set<string>();
  const activeEdges = new Set<string>();
  const disabledEdges = new Set<string>();
  const steps: TemplateDryRunStep[] = [];
  let lastOutput: unknown = triggerData;

  async function executeDryNode(
    node: WorkflowNode,
    input: unknown,
    branchInputs: Record<string, unknown>,
    loopMeta?: { item: unknown; index: number; total: number }
  ): Promise<NodeRunResult> {
    const nodeType = node.data?.nodeType || node.type;
    const scope: ExpressionScope = {
      trigger: triggerData,
      input,
      prev: input,
      nodes: nodeOutputs,
      loop: loopMeta,
      vars: { ...(graph.variables || {}) },
    };

    if (SIMULATED_EXTERNAL_TYPES.has(nodeType)) {
      return simulateExternalNode(node, scope);
    }

    if (nodeType === 'loop') {
      const itemsExpr = node.data?.config?.itemsExpression ?? '{{input.items}}';
      const resolvedItems = resolveTemplateString(String(itemsExpr), scope).value;
      const arr = Array.isArray(resolvedItems) ? resolvedItems.slice(0, 25) : [];
      const bodyEdges = (outgoingMap.get(node.id) || []).filter(
        (e) => e.sourceHandle === 'loop_body'
      );
      for (const be of bodyEdges) disabledEdges.add(be.id);
      const results: unknown[] = [];
      for (let idx = 0; idx < arr.length; idx++) {
        const item = arr[idx];
        for (const edge of bodyEdges) {
          const targetNode = nodeMap.get(edge.target);
          if (!targetNode) continue;
          const stepRes = await executeDryNode(targetNode, item, {}, { item, index: idx, total: arr.length });
          results.push(stepRes.output);
          nodeOutputs[targetNode.id] = stepRes.output;
          completed.add(targetNode.id);
          for (const outE of outgoingMap.get(targetNode.id) || []) {
            disabledEdges.add(outE.id);
          }
        }
      }
      return { output: { totalIterations: arr.length, results }, selectedPorts: ['out'] };
    }

    return executeSingleNode(
      null as never,
      node,
      input,
      branchInputs,
      scope,
      'dry_run_workspace',
      { inlineShortWait: true }
    );
  }

  try {
    let terminateEarly = false;
    while (!terminateEarly) {
      const readyNodes: WorkflowNode[] = [];
      let progressedSkip = false;

      for (const node of graph.nodes) {
        if (completed.has(node.id) || skipped.has(node.id)) continue;

        const inEdges = incomingMap.get(node.id) || [];
        if (inEdges.length === 0) {
          const isTrigger = node.type === 'trigger' || (node.data?.nodeType || '').endsWith('_trigger');
          if (isTrigger) {
            readyNodes.push(node);
          } else {
            skipped.add(node.id);
            progressedSkip = true;
          }
          continue;
        }

        const allIncomingResolved = inEdges.every(
          (e) =>
            (completed.has(e.source) && (activeEdges.has(e.id) || disabledEdges.has(e.id))) ||
            skipped.has(e.source)
        );
        if (!allIncomingResolved) continue;

        const activeIncoming = inEdges.filter(
          (e) => activeEdges.has(e.id) && completed.has(e.source)
        );
        if (activeIncoming.length === 0) {
          skipped.add(node.id);
          for (const outE of outgoingMap.get(node.id) || []) {
            disabledEdges.add(outE.id);
          }
          steps.push({
            node_id: node.id,
            node_label: node.data?.label || node.id,
            node_type: node.data?.nodeType || node.type,
            status: 'skipped',
            simulated: true,
            duration_ms: 0,
            input_data: null,
            output_data: null,
          });
          progressedSkip = true;
          continue;
        }

        readyNodes.push(node);
      }

      if (readyNodes.length === 0) {
        if (progressedSkip) continue;
        break;
      }

      for (const node of readyNodes) {
        const nodeStart = Date.now();
        const inEdges = incomingMap.get(node.id) || [];
        const activeIncoming = inEdges.filter(
          (e) => activeEdges.has(e.id) && completed.has(e.source)
        );
        const branchInputs: Record<string, unknown> = {};
        for (const e of activeIncoming) {
          branchInputs[e.source] = nodeOutputs[e.source];
        }
        const primaryInput =
          activeIncoming.length > 0 ? nodeOutputs[activeIncoming[0].source] : triggerData;

        const nodeType = node.data?.nodeType || node.type;
        const res = await executeDryNode(node, primaryInput, branchInputs);
        const dur = Date.now() - nodeStart;
        completed.add(node.id);
        nodeOutputs[node.id] = res.output;
        lastOutput = res.output;

        steps.push({
          node_id: node.id,
          node_label: node.data?.label || nodeType,
          node_type: nodeType,
          status: 'succeeded',
          simulated: SIMULATED_EXTERNAL_TYPES.has(nodeType),
          duration_ms: dur,
          input_data: primaryInput,
          output_data: res.output,
        });

        for (const outE of outgoingMap.get(node.id) || []) {
          if (res.selectedPorts) {
            if (outE.sourceHandle && res.selectedPorts.includes(outE.sourceHandle)) {
              activeEdges.add(outE.id);
            } else {
              disabledEdges.add(outE.id);
            }
          } else {
            activeEdges.add(outE.id);
          }
        }

        if (res.terminateSuccess) {
          terminateEarly = true;
        }
      }
    }

    return {
      templateId: template.id,
      templateName: template.name,
      dryRun: true,
      status: 'succeeded',
      duration_ms: Date.now() - startedMs,
      triggerData,
      steps,
      finalOutput: lastOutput,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Dry-run simulation failed.';
    return {
      templateId: template.id,
      templateName: template.name,
      dryRun: true,
      status: 'failed',
      duration_ms: Date.now() - startedMs,
      triggerData,
      steps,
      finalOutput: lastOutput,
      error: msg,
    };
  }
}
