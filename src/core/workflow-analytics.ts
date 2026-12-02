export interface WorkflowDailyStatInput {
  day: string;
  total?: number;
  succeeded: number;
  failed: number;
  other?: number;
}

export interface WorkflowDailyStatPoint {
  day: string;
  label: string;
  total: number;
  succeeded: number;
  failed: number;
  other: number;
  successRate: number | null;
  failureRate: number | null;
}

export interface WorkflowAnalyticsSummary {
  days: number;
  points: WorkflowDailyStatPoint[];
  totalRuns: number;
  succeededRuns: number;
  failedRuns: number;
  otherRuns: number;
  overallSuccessRate: number;
  overallFailureRate: number;
  avgDurationMs: number;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function getWindowStartUtcIso(days: number, referenceDate: Date = new Date()): string {
  const safeDays = Math.max(1, Math.min(90, Math.floor(days)));
  const start = new Date(
    Date.UTC(
      referenceDate.getUTCFullYear(),
      referenceDate.getUTCMonth(),
      referenceDate.getUTCDate() - (safeDays - 1),
      0,
      0,
      0,
      0
    )
  );
  return start.toISOString();
}

export function buildLast30DaysWorkflowStats(
  rows: WorkflowDailyStatInput[],
  avgDurationMs = 0,
  referenceDate: Date = new Date(),
  days = 30
): WorkflowAnalyticsSummary {
  const safeDays = Math.max(1, Math.min(90, Math.floor(days)));
  const byDay = new Map<string, WorkflowDailyStatInput>();
  for (const row of rows) {
    byDay.set(row.day, row);
  }

  const points: WorkflowDailyStatPoint[] = [];
  let totalRuns = 0;
  let succeededRuns = 0;
  let failedRuns = 0;
  let otherRuns = 0;

  for (let offset = safeDays - 1; offset >= 0; offset--) {
    const d = new Date(
      Date.UTC(
        referenceDate.getUTCFullYear(),
        referenceDate.getUTCMonth(),
        referenceDate.getUTCDate() - offset
      )
    );
    const isoDay = d.toISOString().slice(0, 10);
    const label = `${MONTH_NAMES[d.getUTCMonth()]} ${d.getUTCDate()}`;

    const match = byDay.get(isoDay);
    const succeeded = Math.max(0, Number(match?.succeeded || 0));
    const failed = Math.max(0, Number(match?.failed || 0));
    const computedOther =
      match?.other !== undefined
        ? Math.max(0, Number(match.other))
        : match?.total !== undefined
          ? Math.max(0, Number(match.total) - succeeded - failed)
          : 0;
    const total =
      match?.total !== undefined
        ? Math.max(0, Number(match.total))
        : succeeded + failed + computedOther;

    const terminalTotal = succeeded + failed;
    const denominator = terminalTotal > 0 ? terminalTotal : total;
    const successRate = denominator > 0 ? Math.round((succeeded / denominator) * 100) : null;
    const failureRate = denominator > 0 ? Math.round((failed / denominator) * 100) : null;

    totalRuns += total;
    succeededRuns += succeeded;
    failedRuns += failed;
    otherRuns += computedOther;

    points.push({
      day: isoDay,
      label,
      total,
      succeeded,
      failed,
      other: computedOther,
      successRate,
      failureRate,
    });
  }

  const overallDenominator = succeededRuns + failedRuns > 0 ? succeededRuns + failedRuns : totalRuns;
  const overallSuccessRate =
    overallDenominator > 0 ? Math.round((succeededRuns / overallDenominator) * 100) : 0;
  const overallFailureRate =
    overallDenominator > 0 ? Math.round((failedRuns / overallDenominator) * 100) : 0;

  return {
    days: safeDays,
    points,
    totalRuns,
    succeededRuns,
    failedRuns,
    otherRuns,
    overallSuccessRate,
    overallFailureRate,
    avgDurationMs: Math.max(0, Math.round(Number(avgDurationMs || 0))),
  };
}
