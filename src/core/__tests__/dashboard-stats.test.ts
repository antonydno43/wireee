import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLast7DaysStats } from '../../features/dashboard/dashboardStatsUtils';

test('buildLast7DaysStats produces a 7-day window with accurate daily success rates', () => {
  const ref = new Date('2026-11-28T10:00:00.000Z');
  const summary = buildLast7DaysStats(
    [
      { day: '2026-11-22', total: 4, succeeded: 3, failed: 1 },
      { day: '2026-11-26', total: 2, succeeded: 1, failed: 1 },
      { day: '2026-11-28', total: 5, succeeded: 5, failed: 0 },
      { day: '2026-11-10', total: 10, succeeded: 10, failed: 0 }, // outside 7-day window
    ],
    ref
  );

  assert.equal(summary.points.length, 7);
  assert.equal(summary.points[0].day, '2026-11-22');
  assert.equal(summary.points[0].successRate, 75);
  assert.equal(summary.points[1].day, '2026-11-23');
  assert.equal(summary.points[1].successRate, null);
  assert.equal(summary.points[1].chartSuccessRate, 0);
  assert.equal(summary.points[4].day, '2026-11-26');
  assert.equal(summary.points[4].successRate, 50);
  assert.equal(summary.points[6].day, '2026-11-28');
  assert.equal(summary.points[6].successRate, 100);

  assert.equal(summary.totalRuns, 11);
  assert.equal(summary.succeededRuns, 9);
  assert.equal(summary.failedRuns, 2);
  assert.equal(summary.overallSuccessRate, 82);
});
