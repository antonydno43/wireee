import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVariableInspectorState,
  extractNodeMappedExpressions,
  resolveNodeOutputWithSource,
} from '../../features/editor/variableInspectorUtils';
import type { ExecutionRecord, WorkflowEdge, WorkflowNode } from '../types';

const webhookNode: WorkflowNode = {
  id: 'wh_1',
  type: 'trigger',
  version: 1,
  position: { x: 0, y: 0 },
  data: {
    label: 'Webhook',
    nodeType: 'webhook_trigger',
    config: {
      httpMethod: 'POST',
      testPayload: {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        query: {},
        body: { event: 'order.paid', orderId: 'ord_9412', amount: 2400 },
      },
    },
  },
};

const setFieldsNode: WorkflowNode = {
  id: 'sf_1',
  type: 'action',
  version: 1,
  position: { x: 260, y: 0 },
  data: {
    label: 'Set Fields',
    nodeType: 'set_fields',
    config: {
      assignments: {
        summary: 'Order {{trigger.body.orderId}} total {{prev.body.amount * 2}}',
        badExpr: '{{unknownFunc(1)}}',
      },
    },
  },
};

const edges: WorkflowEdge[] = [
  { id: 'e1', source: 'wh_1', target: 'sf_1', sourceHandle: 'out', targetHandle: 'in' },
];

test('extractNodeMappedExpressions finds nested string templates and ignores testPayload', () => {
  const whExprs = extractNodeMappedExpressions(webhookNode);
  assert.equal(whExprs.length, 0);

  const sfExprs = extractNodeMappedExpressions(setFieldsNode);
  assert.equal(sfExprs.length, 2);
  assert.equal(sfExprs[0].fieldPath, 'assignments.summary');
  assert.equal(sfExprs[1].fieldPath, 'assignments.badExpr');
});

test('buildVariableInspectorState prioritizes previousSelectedNodeId and evaluates expressions in real time', () => {
  const state = buildVariableInspectorState({
    nodes: [webhookNode, setFieldsNode],
    edges,
    selectedNodeId: 'sf_1',
    previousSelectedNodeId: 'wh_1',
    lastExecution: null,
    nodeTestOutputs: {},
  });

  assert.ok(state.inspectedPrevious);
  assert.equal(state.inspectedPrevious.node.id, 'wh_1');
  assert.equal(state.inspectedPrevious.relation, 'previous_selection');
  assert.equal(state.inspectedPrevious.source, 'sample_preview');

  assert.equal(state.evaluatedExpressions.length, 2);
  assert.equal(state.evaluatedExpressions[0].value, 'Order ord_9412 total 4800');
  assert.equal(state.evaluatedExpressions[0].errors.length, 0);
  assert.ok(state.evaluatedExpressions[1].errors.length > 0);
});

test('resolveNodeOutputWithSource prefers live execution over node_test and sample_preview', () => {
  const exec: ExecutionRecord = {
    id: 'exec_1',
    workspace_id: 'ws_1',
    workflow_id: 'wf_1',
    workflow_version_id: 'ver_1',
    trigger_type: 'webhook',
    status: 'succeeded',
    created_at: '2026-11-28T00:00:00.000Z',
    started_at: '2026-11-28T00:00:00.000Z',
    finished_at: '2026-11-28T00:00:00.100Z',
    duration_ms: 100,
    resume_at: null,
    error: null,
    trigger_data: { method: 'POST', body: { orderId: 'ord_live', amount: 100 } },
    steps: [
      {
        id: 'st_1',
        execution_id: 'exec_1',
        node_id: 'wh_1',
        node_label: 'Webhook',
        node_type: 'webhook_trigger',
        status: 'succeeded',
        input_data: {},
        output_data: { method: 'POST', body: { orderId: 'ord_live', amount: 100 } },
        attempt_number: 1,
        started_at: '2026-11-28T00:00:00.000Z',
        finished_at: '2026-11-28T00:00:00.050Z',
        duration_ms: 50,
        error: null,
      },
    ],
  };

  const live = resolveNodeOutputWithSource(webhookNode, exec, { wh_1: { body: { amount: 50 } } });
  assert.equal(live.source, 'live_execution');
  assert.deepEqual((live.output as { body: { orderId: string } }).body.orderId, 'ord_live');

  const nodeTest = resolveNodeOutputWithSource(webhookNode, null, { wh_1: { body: { amount: 50 } } });
  assert.equal(nodeTest.source, 'node_test');
  assert.equal((nodeTest.output as { body: { amount: number } }).body.amount, 50);
});
