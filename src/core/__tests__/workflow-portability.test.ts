import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPortableWorkflowConfig,
  buildPortableWorkspaceBundle,
  getBundleExportFilename,
  getWorkflowExportFilename,
  parsePortableWorkflowInput,
  sanitizeGraphForExport,
} from '../workflow-portability';
import type { WorkflowGraph } from '../types';

const SAMPLE_GRAPH: WorkflowGraph = {
  nodes: [
    {
      id: 'n1',
      type: 'trigger',
      version: 1,
      position: { x: 100, y: 120 },
      data: {
        label: 'Order Webhook',
        nodeType: 'webhook_trigger',
        config: { httpMethod: 'POST', verifySignature: false },
      },
    },
    {
      id: 'n2',
      type: 'action',
      version: 1,
      position: { x: 380, y: 120 },
      data: {
        label: 'Notify Slack',
        nodeType: 'slack_message',
        config: {
          credentialId: 'secret-conn-123',
          channel: '#orders',
          text: 'New order {{trigger.body.orderId}}',
        },
      },
    },
  ],
  edges: [{ id: 'e1', source: 'n1', target: 'n2', sourceHandle: 'out', targetHandle: 'in' }],
};

test('sanitizeGraphForExport strips credentialId and detects requiredProviders', () => {
  const sanitized = sanitizeGraphForExport(SAMPLE_GRAPH);
  assert.equal(sanitized.strippedCredentialCount, 1);
  assert.deepEqual(sanitized.requiredProviders, ['slack']);
  assert.equal('credentialId' in sanitized.graph.nodes[1].data.config, false);
  assert.equal(sanitized.graph.nodes[1].data.config.channel, '#orders');
  // Original graph must remain untouched
  assert.equal(SAMPLE_GRAPH.nodes[1].data.config.credentialId, 'secret-conn-123');
});

test('buildPortableWorkflowConfig and parsePortableWorkflowInput round-trip cleanly', () => {
  const exported = buildPortableWorkflowConfig({
    name: 'Order Alert Flow',
    description: 'Sends Slack notifications for incoming orders',
    tags: ['Operations', 'Notifications'],
    versionNumber: 3,
    graph: SAMPLE_GRAPH,
    exportedAt: '2026-12-01T10:00:00.000Z',
  });

  assert.equal(exported.schemaVersion, 1);
  assert.equal(exported.kind, 'flowstudio_workflow');
  assert.equal(getWorkflowExportFilename(exported.name), 'order-alert-flow.flowstudio.json');

  const preview = parsePortableWorkflowInput(JSON.stringify(exported));
  assert.equal(preview.ok, true);
  assert.equal(preview.mode, 'single');
  assert.equal(preview.workflows.length, 1);
  assert.equal(preview.workflows[0].name, 'Order Alert Flow');
  assert.equal(preview.workflows[0].nodeCount, 2);
  assert.equal(preview.workflows[0].edgeCount, 1);
  assert.deepEqual(preview.workflows[0].triggerLabels, ['Webhook']);
  assert.deepEqual(preview.workflows[0].requiredProviders, ['slack']);
});

test('buildPortableWorkspaceBundle and parsePortableWorkflowInput support multi-workflow backups', () => {
  const bundle = buildPortableWorkspaceBundle(
    [
      { name: 'Flow One', tags: ['Sync'], graph: SAMPLE_GRAPH },
      {
        name: 'Flow Two',
        graph: {
          nodes: [
            {
              id: 'm1',
              type: 'trigger',
              version: 1,
              position: { x: 80, y: 80 },
              data: { label: 'Manual', nodeType: 'manual_trigger', config: {} },
            },
          ],
          edges: [],
        },
      },
    ],
    '2026-12-01T12:00:00.000Z'
  );

  assert.equal(bundle.kind, 'flowstudio_bundle');
  assert.equal(bundle.workflowCount, 2);
  assert.equal(
    getBundleExportFilename(new Date('2026-12-01T12:00:00.000Z')),
    'flowstudio-workflows-backup-2026-12-01.json'
  );

  const preview = parsePortableWorkflowInput(JSON.stringify(bundle));
  assert.equal(preview.ok, true);
  assert.equal(preview.mode, 'bundle');
  assert.equal(preview.workflows.length, 2);
  assert.equal(preview.workflows[1].triggerLabels[0], 'Manual Trigger');
});

test('parsePortableWorkflowInput reports malformed JSON and unknown node types clearly', () => {
  const badSyntax = parsePortableWorkflowInput('{bad json');
  assert.equal(badSyntax.ok, false);
  assert.match(badSyntax.errors[0], /Invalid JSON syntax/i);

  const badNode = parsePortableWorkflowInput(
    JSON.stringify({
      name: 'Broken Flow',
      graph: {
        nodes: [
          {
            id: 'x1',
            type: 'action',
            position: { x: 0, y: 0 },
            data: { label: 'Unknown', nodeType: 'nonexistent_plugin', config: {} },
          },
        ],
        edges: [],
      },
    })
  );
  assert.equal(badNode.ok, false);
  assert.match(badNode.errors[0], /Unsupported node type/i);
});
