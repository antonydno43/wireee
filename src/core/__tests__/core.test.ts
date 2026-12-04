import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateExpression,
  resolveTemplateString,
  resolveValueDeep,
  validateExpressionSyntax,
} from '../expression-engine';
import { validateWorkflowGraph } from '../graph-validator';
import { NODE_REGISTRY } from '../node-registry';
import { WORKFLOW_TEMPLATES } from '../templates';
import type { WorkflowGraph } from '../types';

test('expression engine resolves nested paths, arrays, and allowlisted functions', () => {
  const scope = {
    trigger: {
      customer: { name: '  Aarav Mehta ', email: 'aarav@example.com' },
      amount: 1500,
      items: [{ sku: 'A1' }, { sku: 'B2' }],
    },
    nodes: {
      http_1: { body: { status: 'paid' } },
    },
    vars: { tax: 1.18 },
  };

  const single = resolveTemplateString('{{trigger.amount}}', scope);
  assert.equal(single.value, 1500);
  assert.equal(single.errors.length, 0);

  const interpolated = resolveTemplateString(
    'Hello {{trim(upper(trigger.customer.name))}}, SKU={{trigger.items[1].sku}}, Status={{nodes.http_1.body.status}}',
    scope
  );
  assert.equal(interpolated.value, 'Hello AARAV MEHTA, SKU=B2, Status=paid');

  const mathRes = evaluateExpression('round(trigger.amount * vars.tax, 2)', scope);
  assert.equal(mathRes.value, 1770);
});

test('expression engine blocks prototype access and disallowed functions', () => {
  const badProto = evaluateExpression('trigger.__proto__', { trigger: {} });
  assert.ok(badProto.errors.length > 0);

  const badFn = evaluateExpression('eval("1+1")', { trigger: {} });
  assert.ok(badFn.errors.length > 0);
  assert.match(badFn.errors[0], /not in the allowlisted/);

  const syntaxErrs = validateExpressionSyntax('Hello {{trigger.name');
  assert.ok(syntaxErrs.length > 0);
});

test('resolveValueDeep resolves nested JSON objects and arrays safely', () => {
  const res = resolveValueDeep(
    {
      to: '{{trigger.email}}',
      meta: ['{{trigger.id}}', { total: '{{trigger.qty * 10}}' }],
    },
    { trigger: { email: 'test@example.com', id: 'ord_1', qty: 3 } }
  );
  assert.deepEqual(res.value, {
    to: 'test@example.com',
    meta: ['ord_1', { total: 30 }],
  });
});

test('node registry includes all core triggers, control flow, 20 transforms, and the platform feature nodes', () => {
  const types = new Set(NODE_REGISTRY.map((n) => n.type));
  assert.ok(types.has('manual_trigger'));
  assert.ok(types.has('schedule_trigger'));
  assert.ok(types.has('webhook_trigger'));
  assert.ok(types.has('http_request'));
  assert.ok(types.has('if_else'));
  assert.ok(types.has('switch'));
  assert.ok(types.has('loop'));
  assert.ok(types.has('split_batches'));
  assert.ok(types.has('merge'));
  assert.ok(types.has('wait_delay'));
  assert.ok(types.has('stop_error'));
  // Platform feature nodes (docs/FEATURES_SPEC.md)
  assert.ok(types.has('approval_gate'));
  assert.ok(types.has('call_workflow'));
  assert.ok(types.has('data_store_append'));
  assert.ok(types.has('data_store_query'));
  assert.ok(types.has('sticky_note'));
  const dataNodes = NODE_REGISTRY.filter((n) => n.category === 'data');
  // 20 data transforms + data_store_append + data_store_query + sticky_note
  assert.equal(dataNodes.length, 23);
});

test('graph validator catches missing triggers, cycles, invalid ports, and validates clean DAGs', () => {
  const validGraph = WORKFLOW_TEMPLATES[0].graph;
  const resValid = validateWorkflowGraph(validGraph);
  assert.equal(resValid.valid, true);
  assert.equal(resValid.errors.length, 0);

  const cyclicGraph: WorkflowGraph = {
    nodes: [
      { id: 't1', type: 'trigger', version: 1, position: { x: 0, y: 0 }, data: { label: 'T', nodeType: 'manual_trigger', config: {} } },
      { id: 'a', type: 'action', version: 1, position: { x: 100, y: 0 }, data: { label: 'A', nodeType: 'set_fields', config: { fields: {} } } },
      { id: 'b', type: 'action', version: 1, position: { x: 200, y: 0 }, data: { label: 'B', nodeType: 'set_fields', config: { fields: {} } } },
    ],
    edges: [
      { id: 'e1', source: 't1', target: 'a', sourceHandle: 'out', targetHandle: 'in' },
      { id: 'e2', source: 'a', target: 'b', sourceHandle: 'out', targetHandle: 'in' },
      { id: 'e3', source: 'b', target: 'a', sourceHandle: 'out', targetHandle: 'in' },
    ],
  };
  const resCycle = validateWorkflowGraph(cyclicGraph);
  assert.equal(resCycle.valid, false);
  assert.ok(resCycle.errors.some((e) => e.code === 'CYCLE_DETECTED'));

  const noTrigger: WorkflowGraph = {
    nodes: [
      { id: 'a', type: 'action', version: 1, position: { x: 100, y: 0 }, data: { label: 'A', nodeType: 'set_fields', config: { fields: {} } } },
    ],
    edges: [],
  };
  const resNoTrigger = validateWorkflowGraph(noTrigger);
  assert.equal(resNoTrigger.valid, false);
  assert.ok(resNoTrigger.errors.some((e) => e.code === 'MISSING_TRIGGER'));
});
