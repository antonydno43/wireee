import test from 'node:test';
import assert from 'node:assert/strict';
import {
  countLogsByLevel,
  filterWorkflowLogs,
  mergeStreamLogs,
  parseSseChunk,
  updateExecutionStatusInLogs,
} from '../execution-log-stream';
import type { WorkflowLogEntry } from '../types';

function makeLog(overrides: Partial<WorkflowLogEntry> & { id: string }): WorkflowLogEntry {
  return {
    execution_id: 'exec_1',
    workflow_id: 'wf_1',
    node_id: 'node_1',
    severity: 'info',
    event_type: 'node_succeeded',
    message: 'Node succeeded',
    metadata: {},
    created_at: '2026-12-02T10:00:00.000Z',
    execution_status: 'running',
    ...overrides,
  };
}

test('mergeStreamLogs deduplicates by id, sorts chronologically, and caps length', () => {
  const l1 = makeLog({ id: 'l1', created_at: '2026-12-02T10:00:01.000Z' });
  const l2 = makeLog({ id: 'l2', created_at: '2026-12-02T10:00:02.000Z' });
  const l3 = makeLog({ id: 'l3', created_at: '2026-12-02T10:00:03.000Z' });
  const l2Updated = makeLog({
    id: 'l2',
    created_at: '2026-12-02T10:00:02.000Z',
    execution_status: 'succeeded',
  });

  const merged = mergeStreamLogs([l3, l1], [l2, l2Updated], 10);
  assert.deepEqual(
    merged.map((l) => l.id),
    ['l1', 'l2', 'l3']
  );
  assert.equal(merged[1].execution_status, 'succeeded');

  const capped = mergeStreamLogs([l1, l2], [l3], 2);
  assert.deepEqual(
    capped.map((l) => l.id),
    ['l2', 'l3']
  );
});

test('updateExecutionStatusInLogs updates status only for matching execution_id', () => {
  const logs = [
    makeLog({ id: 'a', execution_id: 'exec_1', execution_status: 'running' }),
    makeLog({ id: 'b', execution_id: 'exec_2', execution_status: 'running' }),
  ];

  const updated = updateExecutionStatusInLogs(logs, 'exec_1', 'succeeded');
  assert.equal(updated[0].execution_status, 'succeeded');
  assert.equal(updated[1].execution_status, 'running');
});

test('filterWorkflowLogs and countLogsByLevel filter by level, query, and executionId', () => {
  const logs = [
    makeLog({ id: '1', severity: 'info', message: 'Started trigger', node_id: 'trigger_1' }),
    makeLog({ id: '2', severity: 'warn', message: 'Retrying HTTP call', node_id: 'http_1' }),
    makeLog({
      id: '3',
      execution_id: 'exec_9',
      severity: 'error',
      message: 'HTTP 500 failure',
      node_id: 'http_1',
    }),
  ];

  assert.deepEqual(countLogsByLevel(logs), { all: 3, info: 1, warn: 1, error: 1 });
  assert.equal(filterWorkflowLogs(logs, { level: 'error' }).length, 1);
  assert.equal(filterWorkflowLogs(logs, { query: 'http_1' }).length, 2);
  assert.equal(filterWorkflowLogs(logs, { level: 'warn', query: 'retrying' }).length, 1);
  assert.equal(filterWorkflowLogs(logs, { executionId: 'exec_9' })[0].id, '3');
});

test('parseSseChunk handles partial frames, keepalive pings, and multiple events', () => {
  const chunk1 = ': ping\n\nevent: snapshot\ndata: {"logs":[]}\n\nevent: log\ndata: {"id":';
  const res1 = parseSseChunk(chunk1);
  assert.equal(res1.events.length, 1);
  assert.equal(res1.events[0].event, 'snapshot');
  assert.equal(res1.events[0].data, '{"logs":[]}');
  assert.equal(res1.remainder, 'event: log\ndata: {"id":');

  const chunk2 = res1.remainder + '"ev_1"}\n\n';
  const res2 = parseSseChunk(chunk2);
  assert.equal(res2.events.length, 1);
  assert.equal(res2.events[0].event, 'log');
  assert.equal(res2.events[0].data, '{"id":"ev_1"}');
  assert.equal(res2.remainder, '');
});
