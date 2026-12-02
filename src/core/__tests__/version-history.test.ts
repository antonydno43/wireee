import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkflowGraph, WorkflowVersionRecord } from '../types';
import { computeVersionDiff, formatVersionMeta } from '../version-history';

const BASE_GRAPH: WorkflowGraph = {
  nodes: [
    {
      id: 't1',
      type: 'trigger',
      version: 1,
      position: { x: 0, y: 0 },
      data: { label: 'Manual Trigger', nodeType: 'manual_trigger', config: { label: 'Start' } },
    },
    {
      id: 'n1',
      type: 'action',
      version: 1,
      position: { x: 240, y: 0 },
      data: { label: 'Format Data', nodeType: 'transform_json', config: { mapping: '{}' } },
    },
  ],
  edges: [{ id: 'e1', source: 't1', target: 'n1', sourceHandle: 'out', targetHandle: 'in' }],
};

test('computeVersionDiff detects identical graphs, added/removed/modified nodes, and edge changes', () => {
  const same = computeVersionDiff(BASE_GRAPH, JSON.parse(JSON.stringify(BASE_GRAPH)));
  assert.equal(same.isIdentical, true);
  assert.deepEqual(same.addedNodes, []);
  assert.deepEqual(same.removedNodes, []);
  assert.deepEqual(same.modifiedNodes, []);
  assert.equal(same.edgeDelta, 0);

  const editedGraph: WorkflowGraph = {
    nodes: [
      BASE_GRAPH.nodes[0],
      {
        ...BASE_GRAPH.nodes[1],
        data: { ...BASE_GRAPH.nodes[1].data, config: { mapping: '{"ok":true}' } },
      },
      {
        id: 'n2',
        type: 'action',
        version: 1,
        position: { x: 480, y: 0 },
        data: { label: 'Send Slack', nodeType: 'slack_message', config: {} },
      },
    ],
    edges: [
      ...BASE_GRAPH.edges,
      { id: 'e2', source: 'n1', target: 'n2', sourceHandle: 'out', targetHandle: 'in' },
    ],
  };

  // Reverting from editedGraph back to BASE_GRAPH: removes 'Send Slack', modifies 'Format Data', -1 edge
  const diff = computeVersionDiff(editedGraph, BASE_GRAPH);
  assert.equal(diff.isIdentical, false);
  assert.deepEqual(diff.addedNodes, []);
  assert.deepEqual(diff.removedNodes, ['Send Slack']);
  assert.deepEqual(diff.modifiedNodes, ['Format Data']);
  assert.equal(diff.edgeDelta, -1);
});

test('formatVersionMeta labels Current Draft, Published, Snapshot, and Revision states accurately', () => {
  const ver: WorkflowVersionRecord = {
    id: 'v1',
    workflow_id: 'wf1',
    version_number: 1,
    graph_definition: BASE_GRAPH,
    validation_result: { valid: true, errors: [], warnings: [] },
    snapshot_label: 'Baseline v1',
    created_at: '2026-01-01T00:00:00Z',
    published_at: null,
  };

  assert.deepEqual(formatVersionMeta(ver, 'v1', null), {
    isCurrentDraft: true,
    isPublished: false,
    label: 'Baseline v1',
    kindText: 'Current Draft',
  });

  assert.deepEqual(formatVersionMeta(ver, 'v2', null), {
    isCurrentDraft: false,
    isPublished: false,
    label: 'Baseline v1',
    kindText: 'Snapshot',
  });

  assert.deepEqual(formatVersionMeta({ ...ver, snapshot_label: '' }, 'v2', 'v1'), {
    isCurrentDraft: false,
    isPublished: true,
    label: '',
    kindText: 'Published',
  });
});
