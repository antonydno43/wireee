import test from 'node:test';
import assert from 'node:assert/strict';
import { getDb, newId, nowIso } from '../../db/store';
import { runWorkflowExecution, resumeOrRetryExecution } from '../executor';
import { encryptCredentialPayload, decryptCredentialPayload, hashPassword, verifyPassword } from '../../security/crypto';
import { assertSafeOutboundUrl } from '../../security/ssrf';
import { claimDueSchedules, validateCronAndComputeNext } from '../../scheduler/dispatcher';
import type { WorkflowGraph } from '../../../src/core/types';

function seedWorkspaceAndWorkflow(db: ReturnType<typeof getDb>, graph: WorkflowGraph) {
  const userId = newId();
  const wsId = newId();
  const wfId = newId();
  const verId = newId();
  const now = nowIso();

  db.prepare(
    'INSERT INTO users (id, email, full_name, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(userId, `${userId}@example.com`, 'Tester', hashPassword('Secret123!'), now, now);

  db.prepare(
    'INSERT INTO workspaces (id, owner_user_id, name, timezone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(wsId, userId, 'Test Workspace', 'UTC', now, now);

  db.prepare(
    'INSERT INTO workflows (id, workspace_id, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(wfId, wsId, 'Test Flow', 'active', now, now);

  db.prepare(
    'INSERT INTO workflow_versions (id, workflow_id, workspace_id, version_number, graph_definition, validation_result, created_at, published_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?)'
  ).run(verId, wfId, wsId, JSON.stringify(graph), JSON.stringify({ valid: true, errors: [], warnings: [] }), now, now);

  db.prepare('UPDATE workflows SET published_version_id = ?, current_draft_version_id = ? WHERE id = ?').run(
    verId,
    verId,
    wfId
  );

  return { userId, wsId, wfId, verId };
}

test('Test A & B: Basic execution and IF/ELSE branch isolation', async () => {
  const db = getDb(':memory:');
  const graph: WorkflowGraph = {
    nodes: [
      { id: 't1', type: 'trigger', version: 1, position: { x: 0, y: 0 }, data: { label: 'Manual', nodeType: 'manual_trigger', config: {} } },
      { id: 'if1', type: 'condition', version: 1, position: { x: 200, y: 0 }, data: { label: 'Check', nodeType: 'if_else', config: { combinator: 'AND', conditions: [{ left: '{{trigger.amount}}', operator: 'gt', right: 1000 }] } } },
      { id: 'vip', type: 'action', version: 1, position: { x: 400, y: -50 }, data: { label: 'VIP', nodeType: 'set_fields', config: { fields: { tier: 'VIP' } } } },
      { id: 'std', type: 'action', version: 1, position: { x: 400, y: 50 }, data: { label: 'Standard', nodeType: 'set_fields', config: { fields: { tier: 'Standard' } } } },
    ],
    edges: [
      { id: 'e1', source: 't1', target: 'if1', sourceHandle: 'out', targetHandle: 'in' },
      { id: 'e2', source: 'if1', target: 'vip', sourceHandle: 'true', targetHandle: 'in' },
      { id: 'e3', source: 'if1', target: 'std', sourceHandle: 'false', targetHandle: 'in' },
    ],
  };

  const { wsId, wfId, verId } = seedWorkspaceAndWorkflow(db, graph);
  const exec = await runWorkflowExecution(db, {
    workspaceId: wsId,
    workflowId: wfId,
    workflowVersionId: verId,
    graph,
    triggerType: 'manual',
    triggerData: { amount: 1500 },
  });

  assert.equal(exec.status, 'succeeded');
  const vipStep = exec.steps?.find((s) => s.node_id === 'vip');
  const stdStep = exec.steps?.find((s) => s.node_id === 'std');
  assert.equal(vipStep?.status, 'succeeded');
  assert.equal((vipStep?.output_data as Record<string, unknown>)?.tier, 'VIP');
  assert.equal(stdStep?.status, 'skipped');
});

test('Test E & G: Loop execution and Parallel + Merge execution', async () => {
  const db = getDb(':memory:');
  const graph: WorkflowGraph = {
    nodes: [
      { id: 't1', type: 'trigger', version: 1, position: { x: 0, y: 0 }, data: { label: 'Manual', nodeType: 'manual_trigger', config: {} } },
      { id: 'branchA', type: 'action', version: 1, position: { x: 200, y: -60 }, data: { label: 'Branch A', nodeType: 'math_operations', config: { a: '{{trigger.base}}', operation: 'multiply', b: 2 } } },
      { id: 'branchB', type: 'action', version: 1, position: { x: 200, y: 60 }, data: { label: 'Branch B', nodeType: 'math_operations', config: { a: '{{trigger.base}}', operation: 'add', b: 10 } } },
      { id: 'merge1', type: 'action', version: 1, position: { x: 420, y: 0 }, data: { label: 'Merge', nodeType: 'merge', config: { mode: 'append' } } },
      { id: 'loop1', type: 'action', version: 1, position: { x: 640, y: 0 }, data: { label: 'Loop', nodeType: 'loop', config: { itemsExpression: '{{trigger.items}}', maxIterations: 10 } } },
      { id: 'loopBody', type: 'action', version: 1, position: { x: 640, y: 150 }, data: { label: 'Process Item', nodeType: 'set_fields', config: { keepInputFields: false, fields: { idx: '{{loop.index}}', val: '{{loop.item}}' } } } },
    ],
    edges: [
      { id: 'e1', source: 't1', target: 'branchA', sourceHandle: 'out', targetHandle: 'in' },
      { id: 'e2', source: 't1', target: 'branchB', sourceHandle: 'out', targetHandle: 'in' },
      { id: 'e3', source: 'branchA', target: 'merge1', sourceHandle: 'out', targetHandle: 'in' },
      { id: 'e4', source: 'branchB', target: 'merge1', sourceHandle: 'out', targetHandle: 'in' },
      { id: 'e5', source: 'merge1', target: 'loop1', sourceHandle: 'out', targetHandle: 'in' },
      { id: 'e6', source: 'loop1', target: 'loopBody', sourceHandle: 'loop_body', targetHandle: 'in' },
    ],
  };

  const { wsId, wfId, verId } = seedWorkspaceAndWorkflow(db, graph);
  const exec = await runWorkflowExecution(db, {
    workspaceId: wsId,
    workflowId: wfId,
    workflowVersionId: verId,
    graph,
    triggerType: 'manual',
    triggerData: { base: 5, items: ['a', 'b', 'c'] },
  });

  assert.equal(exec.status, 'succeeded');
  const mergeStep = exec.steps?.find((s) => s.node_id === 'merge1');
  assert.equal((mergeStep?.output_data as { branchCount: number })?.branchCount, 2);
  const loopStep = exec.steps?.find((s) => s.node_id === 'loop1');
  assert.equal((loopStep?.output_data as { totalIterations: number })?.totalIterations, 3);
});

test('Test H: Durable wait_delay suspends and resumes with checkpointed state', async () => {
  const db = getDb(':memory:');
  const graph: WorkflowGraph = {
    nodes: [
      { id: 't1', type: 'trigger', version: 1, position: { x: 0, y: 0 }, data: { label: 'Manual', nodeType: 'manual_trigger', config: {} } },
      { id: 'w1', type: 'action', version: 1, position: { x: 200, y: 0 }, data: { label: 'Wait 10s', nodeType: 'wait_delay', config: { mode: 'duration', amount: 10, unit: 'seconds' } } },
      { id: 'after', type: 'action', version: 1, position: { x: 400, y: 0 }, data: { label: 'After Wait', nodeType: 'set_fields', config: { keepInputFields: false, fields: { done: '{{trigger.tag}}' } } } },
    ],
    edges: [
      { id: 'e1', source: 't1', target: 'w1', sourceHandle: 'out', targetHandle: 'in' },
      { id: 'e2', source: 'w1', target: 'after', sourceHandle: 'out', targetHandle: 'in' },
    ],
  };

  const { wsId, wfId, verId } = seedWorkspaceAndWorkflow(db, graph);
  const suspended = await runWorkflowExecution(db, {
    workspaceId: wsId,
    workflowId: wfId,
    workflowVersionId: verId,
    graph,
    triggerType: 'manual',
    triggerData: { tag: 'resumed-ok' },
  });

  assert.equal(suspended.status, 'waiting');
  assert.ok(suspended.resume_at);

  const resumed = await resumeOrRetryExecution(db, wsId, suspended.id);
  assert.equal(resumed.status, 'succeeded');
  const afterStep = resumed.steps?.find((s) => s.node_id === 'after');
  assert.equal((afterStep?.output_data as { done: string })?.done, 'resumed-ok');
});

test('Security: AES-256-GCM credential vault, password hashing, SSRF guard, and atomic schedule claim', async () => {
  const secretPayload = { apiKey: 're_live_1234567890', nested: true };
  const encrypted = encryptCredentialPayload(secretPayload);
  assert.ok(!encrypted.includes('re_live_1234567890'));
  const decrypted = decryptCredentialPayload(encrypted);
  assert.deepEqual(decrypted, secretPayload);

  const hash = hashPassword('MyStrongPass!99');
  assert.equal(verifyPassword('MyStrongPass!99', hash), true);
  assert.equal(verifyPassword('WrongPass', hash), false);

  await assert.rejects(() => assertSafeOutboundUrl('http://127.0.0.1:3000/secret'), /SSRF/);
  await assert.rejects(() => assertSafeOutboundUrl('http://169.254.169.254/latest/meta-data'), /SSRF/);

  // Schedule dispatcher duplicate prevention
  const db = getDb(':memory:');
  const graph: WorkflowGraph = {
    nodes: [{ id: 't1', type: 'trigger', version: 1, position: { x: 0, y: 0 }, data: { label: 'Cron', nodeType: 'schedule_trigger', config: { cronExpression: '0 * * * *', timezone: 'UTC' } } }],
    edges: [],
  };
  const { wsId, wfId, verId } = seedWorkspaceAndWorkflow(db, graph);
  const cronCheck = validateCronAndComputeNext('*/15 * * * *', 'Asia/Kolkata');
  assert.equal(cronCheck.valid, true);
  assert.ok(cronCheck.nextRunAt);

  const pastDue = new Date(Date.now() - 60_000).toISOString();
  const schedId = newId();
  db.prepare(
    'INSERT INTO schedules (id, workspace_id, workflow_id, workflow_version_id, cron_expression, timezone, next_run_at, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)'
  ).run(schedId, wsId, wfId, verId, '*/15 * * * *', 'UTC', pastDue, nowIso());

  const claimed1 = claimDueSchedules(db);
  assert.equal(claimed1.length, 1);
  // Immediate second run must claim 0 due to next_run_at advancement & execution_key lock
  const claimed2 = claimDueSchedules(db);
  assert.equal(claimed2.length, 0);
});
