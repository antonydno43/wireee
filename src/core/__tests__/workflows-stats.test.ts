import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMonthlyExecutionSeries,
  getMonthWindowStartUtcIso,
  summarizeActiveTriggers,
} from '../workflows-stats';
import type { WorkflowGraph } from '../types';

test('getMonthWindowStartUtcIso computes start of N-month UTC window', () => {
  const ref = new Date('2026-12-15T08:30:00.000Z');
  assert.equal(getMonthWindowStartUtcIso(6, ref), '2026-07-01T00:00:00.000Z');
  assert.equal(getMonthWindowStartUtcIso(1, ref), '2026-12-01T00:00:00.000Z');
});

test('buildMonthlyExecutionSeries fills missing months and calculates totals and MoM delta', () => {
  const ref = new Date('2026-12-10T00:00:00.000Z');
  const volume = buildMonthlyExecutionSeries(
    [
      { month: '2026-08', succeeded: 10, failed: 2 },
      { month: '2026-11', succeeded: 18, failed: 2 },
      { month: '2026-12', succeeded: 27, failed: 3 },
    ],
    ref,
    6
  );

  assert.equal(volume.series.length, 6);
  assert.equal(volume.series[0].month, '2026-07');
  assert.equal(volume.series[0].total, 0);
  assert.equal(volume.series[5].month, '2026-12');
  assert.equal(volume.series[5].total, 30);
  assert.equal(volume.series[5].successRate, 90);

  assert.equal(volume.currentMonthTotal, 30);
  assert.equal(volume.previousMonthTotal, 20);
  assert.equal(volume.momChangePct, 50);
  assert.equal(volume.sixMonthTotal, 62);
  assert.equal(volume.succeededTotal, 55);
  assert.equal(volume.failedTotal, 7);
  assert.equal(volume.overallSuccessRate, 89);
});

test('summarizeActiveTriggers aggregates schedule, webhook, and manual triggers across active workflows', () => {
  const activeGraphs: WorkflowGraph[] = [
    {
      nodes: [
        {
          id: 't1',
          type: 'trigger',
          version: 1,
          position: { x: 0, y: 0 },
          data: { label: 'Manual', nodeType: 'manual_trigger', config: {} },
        },
        {
          id: 't2',
          type: 'trigger',
          version: 1,
          position: { x: 0, y: 100 },
          data: { label: 'Disabled Manual', nodeType: 'manual_trigger', config: {}, disabled: true },
        },
      ],
      edges: [],
    },
    {
      nodes: [
        {
          id: 't3',
          type: 'trigger',
          version: 1,
          position: { x: 0, y: 0 },
          data: { label: 'App Event', nodeType: 'app_event_trigger', config: {} },
        },
      ],
      edges: [],
    },
  ];

  const triggers = summarizeActiveTriggers(activeGraphs, 3, 2);
  assert.deepEqual(triggers, {
    total: 7,
    schedule: 3,
    webhook: 2,
    manual: 1,
    other: 1,
  });
});
