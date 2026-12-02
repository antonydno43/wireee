import type { WorkflowGraph } from './types';

export interface MonthlyExecutionInput {
  month: string; // YYYY-MM
  total?: number;
  succeeded: number;
  failed: number;
  other?: number;
}

export interface MonthlyExecutionPoint {
  month: string; // YYYY-MM
  label: string; // e.g. "Jul '26"
  total: number;
  succeeded: number;
  failed: number;
  other: number;
  successRate: number | null;
}

export interface WorkflowRecentErrorItem {
  id: string;
  workflowId: string;
  workflowName: string;
  message: string;
  status: string;
  createdAt: string;
}

export interface WorkflowsOverviewStats {
  totalWorkflows: number;
  activeWorkflows: number;
  draftWorkflows: number;
  inactiveWorkflows: number;
  activeTriggers: {
    total: number;
    schedule: number;
    webhook: number;
    manual: number;
    other: number;
  };
  recentErrors: {
    count: number;
    windowDays: number;
    items: WorkflowRecentErrorItem[];
  };
  monthlyExecutionVolume: {
    currentMonthTotal: number;
    previousMonthTotal: number;
    momChangePct: number | null;
    sixMonthTotal: number;
    succeededTotal: number;
    failedTotal: number;
    overallSuccessRate: number;
    series: MonthlyExecutionPoint[];
  };
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function getMonthWindowStartUtcIso(
  months = 6,
  referenceDate: Date = new Date()
): string {
  const safeMonths = Math.max(1, Math.min(24, Math.floor(months)));
  const start = new Date(
    Date.UTC(
      referenceDate.getUTCFullYear(),
      referenceDate.getUTCMonth() - (safeMonths - 1),
      1,
      0,
      0,
      0,
      0
    )
  );
  return start.toISOString();
}

export function buildMonthlyExecutionSeries(
  rows: MonthlyExecutionInput[],
  referenceDate: Date = new Date(),
  months = 6
): WorkflowsOverviewStats['monthlyExecutionVolume'] {
  const safeMonths = Math.max(1, Math.min(24, Math.floor(months)));
  const byMonth = new Map<string, MonthlyExecutionInput>();
  for (const row of rows) {
    byMonth.set(row.month, row);
  }

  const series: MonthlyExecutionPoint[] = [];
  let sixMonthTotal = 0;
  let succeededTotal = 0;
  let failedTotal = 0;

  for (let offset = safeMonths - 1; offset >= 0; offset--) {
    const d = new Date(
      Date.UTC(referenceDate.getUTCFullYear(), referenceDate.getUTCMonth() - offset, 1)
    );
    const yyyy = d.getUTCFullYear();
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    const key = `${yyyy}-${mm}`;
    const label = `${MONTH_SHORT[d.getUTCMonth()]} '${String(yyyy).slice(-2)}`;

    const match = byMonth.get(key);
    const succeeded = Math.max(0, Number(match?.succeeded || 0));
    const failed = Math.max(0, Number(match?.failed || 0));
    const other =
      match?.other !== undefined
        ? Math.max(0, Number(match.other))
        : match?.total !== undefined
          ? Math.max(0, Number(match.total) - succeeded - failed)
          : 0;
    const total =
      match?.total !== undefined
        ? Math.max(0, Number(match.total))
        : succeeded + failed + other;

    const terminalTotal = succeeded + failed;
    const denom = terminalTotal > 0 ? terminalTotal : total;
    const successRate = denom > 0 ? Math.round((succeeded / denom) * 100) : null;

    sixMonthTotal += total;
    succeededTotal += succeeded;
    failedTotal += failed;

    series.push({
      month: key,
      label,
      total,
      succeeded,
      failed,
      other,
      successRate,
    });
  }

  const currentMonthTotal = series.length > 0 ? series[series.length - 1].total : 0;
  const previousMonthTotal = series.length > 1 ? series[series.length - 2].total : 0;
  const momChangePct =
    previousMonthTotal > 0
      ? Math.round(((currentMonthTotal - previousMonthTotal) / previousMonthTotal) * 100)
      : null;

  const overallDenom = succeededTotal + failedTotal > 0 ? succeededTotal + failedTotal : sixMonthTotal;
  const overallSuccessRate =
    overallDenom > 0 ? Math.round((succeededTotal / overallDenom) * 100) : 0;

  return {
    currentMonthTotal,
    previousMonthTotal,
    momChangePct,
    sixMonthTotal,
    succeededTotal,
    failedTotal,
    overallSuccessRate,
    series,
  };
}

export function summarizeActiveTriggers(
  activeWorkflowGraphs: WorkflowGraph[],
  enabledScheduleCount?: number,
  enabledWebhookCount?: number
): WorkflowsOverviewStats['activeTriggers'] {
  let graphSchedule = 0;
  let graphWebhook = 0;
  let manual = 0;
  let other = 0;

  for (const graph of activeWorkflowGraphs) {
    for (const node of graph.nodes || []) {
      if (node.data?.disabled) continue;
      const nodeType = node.data?.nodeType || node.type;
      if (nodeType === 'schedule_trigger') {
        if (node.data?.config?.enabled !== false) {
          graphSchedule += 1;
        }
      } else if (nodeType === 'webhook_trigger') {
        graphWebhook += 1;
      } else if (nodeType === 'manual_trigger') {
        manual += 1;
      } else if (nodeType === 'app_event_trigger' || nodeType.endsWith('_trigger')) {
        other += 1;
      }
    }
  }

  const schedule = enabledScheduleCount !== undefined ? Math.max(0, enabledScheduleCount) : graphSchedule;
  const webhook = enabledWebhookCount !== undefined ? Math.max(0, enabledWebhookCount) : graphWebhook;

  return {
    total: schedule + webhook + manual + other,
    schedule,
    webhook,
    manual,
    other,
  };
}
