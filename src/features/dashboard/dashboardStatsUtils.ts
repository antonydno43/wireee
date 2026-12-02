export interface DailyActivityInput {
  day: string;
  total?: number;
  succeeded: number;
  failed: number;
}

export interface DailySuccessRatePoint {
  day: string;
  label: string;
  succeeded: number;
  failed: number;
  total: number;
  successRate: number | null;
  chartSuccessRate: number;
}

export interface SevenDaySuccessSummary {
  points: DailySuccessRatePoint[];
  totalRuns: number;
  succeededRuns: number;
  failedRuns: number;
  overallSuccessRate: number;
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function buildLast7DaysStats(
  rows: DailyActivityInput[],
  referenceDate: Date = new Date()
): SevenDaySuccessSummary {
  const byDay = new Map<string, DailyActivityInput>();
  for (const row of rows) {
    byDay.set(row.day, row);
  }

  const points: DailySuccessRatePoint[] = [];
  let totalRuns = 0;
  let succeededRuns = 0;
  let failedRuns = 0;

  // Build exact 7-day UTC window ending on referenceDate
  for (let offset = 6; offset >= 0; offset--) {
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
    const succeeded = Number(match?.succeeded || 0);
    const failed = Number(match?.failed || 0);
    const total = match?.total !== undefined ? Number(match.total) : succeeded + failed;

    const successRate = total > 0 ? Math.round((succeeded / total) * 100) : null;

    totalRuns += total;
    succeededRuns += succeeded;
    failedRuns += failed;

    points.push({
      day: isoDay,
      label,
      succeeded,
      failed,
      total,
      successRate,
      chartSuccessRate: successRate ?? 0,
    });
  }

  const overallSuccessRate = totalRuns > 0 ? Math.round((succeededRuns / totalRuns) * 100) : 0;

  return {
    points,
    totalRuns,
    succeededRuns,
    failedRuns,
    overallSuccessRate,
  };
}
