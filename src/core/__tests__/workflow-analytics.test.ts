import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLast30DaysWorkflowStats,
  getWindowStartUtcIso,
} from '../workflow-analytics';

test('buildLast30DaysWorkflowStats generates 30 UTC buckets and computes success/failure rates', () => {
  const refDate = new Date('2026-12-02T12:00:00.000Z');
  const summary = buildLast30DaysWorkflowStats(
    [
      { day: '2026-11-28', total: 4, succeeded: 3, failed: 1 },
      { day: '2026-12-02', total: 6, succeeded: 3, failed: 3 },
    ],
    245.6,
    refDate,
    30
  );

  assert.equal(summary.days, 30);
  assert.equal(summary.points.length, 30);
  assert.equal(summary.points[0].day, '2026-11-03');
  assert.equal(summary.points[29].day, '2026-12-02');

  const emptyDay = summary.points.find((p) => p.day === '2026-11-15');
  assert.ok(emptyDay);
  assert.equal(emptyDay.total, 0);
  assert.equal(emptyDay.successRate, null);
  assert.equal(emptyDay.failureRate, null);

  const nov28 = summary.points.find((p) => p.day === '2026-11-28');
  assert.equal(nov28?.succeeded, 3);
  assert.equal(nov28?.failed, 1);
  assert.equal(nov28?.successRate, 75);
  assert.equal(nov28?.failureRate, 25);

  assert.equal(summary.totalRuns, 10);
  assert.equal(summary.succeededRuns, 6);
  assert.equal(summary.failedRuns, 4);
  assert.equal(summary.overallSuccessRate, 60);
  assert.equal(summary.overallFailureRate, 40);
  assert.equal(summary.avgDurationMs, 246);
});

test('buildLast30DaysWorkflowStats handles zero executions cleanly', () => {
  const refDate = new Date('2026-12-02T00:00:00.000Z');
  const summary = buildLast30DaysWorkflowStats([], 0, refDate, 30);

  assert.equal(summary.totalRuns, 0);
  assert.equal(summary.succeededRuns, 0);
  assert.equal(summary.failedRuns, 0);
  assert.equal(summary.overallSuccessRate, 0);
  assert.equal(summary.overallFailureRate, 0);
  assert.equal(summary.avgDurationMs, 0);
  assert.ok(summary.points.every((p) => p.successRate === null && p.total === 0));
});

test('getWindowStartUtcIso returns UTC midnight 29 days prior for a 30-day window', () => {
  const refDate = new Date('2026-12-02T15:30:00.000Z');
  assert.equal(getWindowStartUtcIso(30, refDate), '2026-11-03T00:00:00.000Z');
});
