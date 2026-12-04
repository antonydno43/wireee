import crypto from 'node:crypto';
import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from '@/core/types';

/**
 * F11 — n8n workflow export converter.
 *
 * Maps an n8n workflow JSON export ({ nodes: [...], connections: {...} }) to a
 * Flow Studio WorkflowGraph. Registered Flow Studio node types are used for
 * everything that has an equivalent (see src/core/node-registry.ts); anything
 * without one becomes a pass-through `annotation` node that keeps the original
 * n8n type in its label so nothing is silently lost. Returns null when the
 * input is not a parseable n8n export.
 */

interface N8nNode {
  name?: unknown;
  type?: unknown;
  position?: unknown;
  parameters?: unknown;
  disabled?: unknown;
}

/** n8n node type (lowercased module path) → Flow Studio registered node type. */
const TYPE_MAP: Record<string, string> = {
  'n8n-nodes-base.httprequest': 'http_request',
  'n8n-nodes-base.scheduletrigger': 'schedule_trigger',
  'n8n-nodes-base.webhook': 'webhook_trigger',
  'n8n-nodes-base.manualtrigger': 'manual_trigger',
  'n8n-nodes-base.if': 'if_else',
  'n8n-nodes-base.switch': 'switch',
  'n8n-nodes-base.set': 'set_fields',
  'n8n-nodes-base.merge': 'merge',
  'n8n-nodes-base.slack': 'slack_message',
  'n8n-nodes-base.slackmessage': 'slack_message',
  'n8n-nodes-base.emailsend': 'resend_email',
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function baseName(n8nType: string): string {
  const lastSlash = n8nType.lastIndexOf('/');
  return lastSlash === -1 ? n8nType : n8nType.slice(lastSlash + 1);
}

function sanitizeId(value: string): string {
  const cleaned = value.trim().replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned || 'node';
}

function sanitizeLabel(value: string): string {
  return value.trim().slice(0, 120);
}

/** Best-effort config extraction per mapped Flow Studio node type. */
function buildConfig(flowType: string, params: Record<string, unknown>): Record<string, unknown> {
  switch (flowType) {
    case 'http_request': {
      const bodyRaw = params.body ?? params.jsonBody ?? params.bodyParametersJson;
      let body: unknown = {};
      if (typeof bodyRaw === 'string') {
        try {
          body = JSON.parse(bodyRaw);
        } catch {
          body = bodyRaw;
        }
      } else if (isRecord(bodyRaw) || Array.isArray(bodyRaw)) {
        body = bodyRaw;
      }
      return {
        method: asString(params.method, 'GET').toUpperCase(),
        url: asString(params.url),
        headers: {},
        queryParams: {},
        bodyType: 'json',
        body,
      };
    }
    case 'schedule_trigger': {
      const rule = isRecord(params.rule) ? params.rule : {};
      const intervals = Array.isArray(rule.interval) ? (rule.interval as unknown[]) : [];
      let cron = '';
      for (const item of intervals) {
        if (isRecord(item) && item.field === 'cronExpression') {
          cron = asString(item.expression);
        }
      }
      if (!cron) {
        for (const item of intervals) {
          if (isRecord(item) && item.field === 'minutes') {
            cron = `*/${Number(item.minutesInterval) || 1} * * * *`;
          }
        }
      }
      if (!cron) {
        for (const item of intervals) {
          if (isRecord(item) && item.field === 'hours') {
            cron = `0 */${Number(item.hoursInterval) || 1} * * *`;
          }
        }
      }
      return {
        preset: 'custom',
        cronExpression: cron || '0 * * * *',
        timezone: asString(rule.timezone, 'Asia/Kolkata'),
        enabled: true,
      };
    }
    case 'webhook_trigger':
      return {
        httpMethod: asString(params.httpMethod, 'POST').toUpperCase(),
        verifySignature: false,
        responseMode: 'immediate',
      };
    case 'if_else': {
      // n8n IF v2: conditions = { options: { combinator },
      //                           conditions: [{ leftValue, rightValue, operator: { operation } }] }
      const conditions: Array<{ left: string; operator: string; right: unknown }> = [];
      const raw = params.conditions;
      if (isRecord(raw) && Array.isArray(raw.conditions)) {
        for (const cond of raw.conditions) {
          if (!isRecord(cond)) continue;
          const operator = isRecord(cond.operator)
            ? asString(cond.operator.operation, 'equals')
            : 'equals';
          conditions.push({
            left: asString(cond.leftValue),
            operator,
            right: cond.rightValue ?? '',
          });
        }
      }
      const combinator =
        isRecord(raw) && isRecord(raw.options) && asString(raw.options.combinator) === 'any'
          ? 'OR'
          : 'AND';
      return { combinator, conditions };
    }
    case 'switch': {
      const config: Record<string, unknown> = { valueExpression: '{{trigger.value}}' };
      const rules = params.rules;
      if (isRecord(rules) && Array.isArray(rules.values)) {
        (rules.values as unknown[]).slice(0, 3).forEach((entry, idx) => {
          if (isRecord(entry) && isRecord(entry.conditions) && Array.isArray(entry.conditions.conditions)) {
            const first = entry.conditions.conditions[0];
            if (isRecord(first)) {
              config[`case${idx + 1}Value`] = first.rightValue ?? '';
              const left = asString(first.leftValue);
              if (left) config.valueExpression = left;
            }
          }
        });
      }
      return config;
    }
    case 'set_fields': {
      // n8n Set v2: fields = { values: [{ name/fieldId, stringValue|numberValue|booleanValue }] }
      const fields: Record<string, unknown> = {};
      const raw = params.fields;
      if (isRecord(raw) && Array.isArray(raw.values)) {
        for (const entry of raw.values) {
          if (!isRecord(entry)) continue;
          const key = asString(entry.name ?? entry.fieldId);
          if (!key) continue;
          if (entry.stringValue !== undefined) fields[key] = entry.stringValue;
          else if (entry.numberValue !== undefined) fields[key] = Number(entry.numberValue);
          else if (entry.booleanValue !== undefined) fields[key] = Boolean(entry.booleanValue);
          else if (entry.value !== undefined) fields[key] = entry.value;
        }
      }
      return { keepInputFields: true, fields };
    }
    case 'merge': {
      const n8nMode = asString(params.mode ?? params.mergeType, 'append');
      return { mode: 'append', matchKey: 'id', waitForAllActive: true, n8nMode };
    }
    case 'slack_message': {
      const block = isRecord(params.message) ? params.message : {};
      return {
        channel: asString(params.channel, '#general'),
        text: asString(block.text ?? params.text, ''),
      };
    }
    case 'resend_email': {
      const bodyRaw = params.body ?? params.html ?? params.text;
      return {
        to: asString(params.to ?? params.sendTo, ''),
        subject: asString(params.subject, ''),
        format: params.html !== undefined || params.body !== undefined ? 'html' : 'text',
        body: typeof bodyRaw === 'string' ? bodyRaw : '',
      };
    }
    case 'manual_trigger':
      return { label: 'Manual Run', testPayload: {} };
    default:
      return {};
  }
}

export function convertN8nWorkflow(
  raw: unknown,
  fallbackName?: string
): { name: string; graph: WorkflowGraph } | null {
  if (!isRecord(raw)) return null;
  const rawNodes = raw.nodes;
  const rawConnections = raw.connections;
  if (!Array.isArray(rawNodes) || !isRecord(rawConnections)) return null;
  if (rawNodes.length === 0) return null;

  const name =
    sanitizeLabel(asString(raw.name)) ||
    sanitizeLabel(fallbackName || '') ||
    'Imported n8n Workflow';

  const idSuffix = crypto.randomBytes(3).toString('hex');
  const nameToId = new Map<string, string>();
  const nodes: WorkflowNode[] = [];

  for (const rawNode of rawNodes) {
    if (!isRecord(rawNode)) continue;
    const n8nNode = rawNode as N8nNode;
    const n8nType = asString(n8nNode.type).toLowerCase();
    if (!n8nType) continue;

    // F10 — sticky notes are presentation-only; n8n import ignores them.
    if (baseName(n8nType) === 'stickynote') {
      continue;
    }

    const n8nName = asString(n8nNode.name, baseName(n8nType));
    const baseId = sanitizeId(n8nName || baseName(n8nType));

    const flowType = TYPE_MAP[n8nType] || 'annotation';

    // n8n types without a Flow Studio equivalent keep the original type in the label.
    const label =
      flowType === 'annotation'
        ? sanitizeLabel(`${n8nName} (${n8nType})`) || 'n8n node'
        : sanitizeLabel(n8nName) || baseName(n8nType);

    const nodeId = `${baseId}_${idSuffix}`;
    nameToId.set(n8nName, nodeId);

    const pos = Array.isArray(n8nNode.position) ? n8nNode.position : [];
    const params = isRecord(n8nNode.parameters) ? n8nNode.parameters : {};

    const isTrigger =
      flowType === 'schedule_trigger' ||
      flowType === 'webhook_trigger' ||
      flowType === 'manual_trigger' ||
      flowType === 'app_event_trigger';

    nodes.push({
      id: nodeId,
      type: isTrigger
        ? 'trigger'
        : flowType === 'if_else' || flowType === 'switch'
          ? 'condition'
          : 'action',
      version: 1,
      position: {
        x: Number.isFinite(Number(pos[0])) ? Number(pos[0]) : 160 + nodes.length * 60,
        y: Number.isFinite(Number(pos[1])) ? Number(pos[1]) : 140 + nodes.length * 40,
      },
      data: {
        label,
        nodeType: flowType,
        config: buildConfig(flowType, params),
        disabled: n8nNode.disabled === true,
      },
    });
  }

  if (nodes.length === 0) return null;

  // n8n connections: { sourceName: { main: [ [ { node, type, index }, ... ], ... ] } } —
  // one array per main output port, one entry list per port index.
  const edges: WorkflowEdge[] = [];
  const seenEdges = new Set<string>();
  for (const [sourceName, byType] of Object.entries(rawConnections)) {
    const sourceId = nameToId.get(sourceName);
    if (!sourceId || !isRecord(byType)) continue;
    const mainOutputs = byType.main;
    if (!Array.isArray(mainOutputs)) continue;

    mainOutputs.forEach((outputList, portIndex) => {
      if (!Array.isArray(outputList)) return;
      for (const end of outputList) {
        if (!isRecord(end)) continue;
        const targetId = nameToId.get(asString(end.node));
        if (!targetId) continue;

        const sourceNode = nodes.find((n) => n.id === sourceId);
        const targetNode = nodes.find((n) => n.id === targetId);
        if (!sourceNode || !targetNode) continue;

        // Map the n8n main output index onto the Flow Studio source handle of
        // the corresponding conditional node (if / switch case ports).
        let sourceHandle: string | null = null;
        if (sourceNode.data.nodeType === 'if_else') {
          sourceHandle = portIndex === 0 ? 'true' : 'false';
        } else if (sourceNode.data.nodeType === 'switch') {
          sourceHandle = portIndex >= 0 && portIndex < 3 ? `case_${portIndex + 1}` : 'default';
        }

        const edgeKey = `${sourceId}->${targetId}:${sourceHandle || ''}`;
        if (seenEdges.has(edgeKey)) continue;
        seenEdges.add(edgeKey);

        edges.push({
          id: `e_${crypto.randomBytes(4).toString('hex')}`,
          source: sourceId,
          target: targetId,
          sourceHandle,
          targetHandle: null,
        });
      }
    });
  }

  return {
    name,
    graph: {
      nodes,
      edges,
      variables: {},
      settings: {},
    },
  };
}
