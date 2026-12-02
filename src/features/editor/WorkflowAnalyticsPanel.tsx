import { useCallback, useEffect, useState } from 'react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity, RefreshCw } from 'lucide-react';
import type { WorkflowAnalyticsSummary, WorkflowDailyStatPoint } from '../../core/workflow-analytics';
import { apiFetch } from '../../lib/api';

interface WorkflowAnalyticsPanelProps {
  workflowId: string;
  refreshTrigger?: number;
}

interface AnalyticsTooltipProps {
  active?: boolean;
  payload?: Array<{ payload: WorkflowDailyStatPoint }>;
}

function WorkflowAnalyticsTooltip({ active, payload }: AnalyticsTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const pt = payload[0].payload;
  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] px-3 py-2.5 shadow-lg text-xs">
      <p className="font-semibold text-slate-900 dark:text-slate-100">
        {pt.label} <span className="font-normal text-slate-500 dark:text-slate-400">({pt.day})</span>
      </p>
      <div className="mt-1.5 space-y-1 tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-500 dark:text-slate-400">Total runs</span>
          <span className="font-semibold text-slate-900 dark:text-slate-100">{pt.total}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-500 dark:text-slate-400">Succeeded</span>
          <span className="font-medium text-emerald-600 dark:text-emerald-400">{pt.succeeded}</span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-500 dark:text-slate-400">Failed</span>
          <span className="font-medium text-rose-600 dark:text-rose-400">{pt.failed}</span>
        </div>
        <div className="flex items-center justify-between gap-4 border-t border-slate-100 dark:border-slate-800 pt-1">
          <span className="text-slate-500 dark:text-slate-400">Success rate</span>
          <span className="font-semibold text-teal-600 dark:text-teal-400">
            {pt.successRate !== null ? `${pt.successRate}%` : 'No runs'}
          </span>
        </div>
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-500 dark:text-slate-400">Failure rate</span>
          <span className="font-semibold text-rose-500 dark:text-rose-400">
            {pt.failureRate !== null ? `${pt.failureRate}%` : 'No runs'}
          </span>
        </div>
      </div>
    </div>
  );
}

export function WorkflowAnalyticsPanel({
  workflowId,
  refreshTrigger = 0,
}: WorkflowAnalyticsPanelProps) {
  const [analytics, setAnalytics] = useState<WorkflowAnalyticsSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<WorkflowAnalyticsSummary & { workflowId: string }>(
        `/api/workflows/${workflowId}/analytics?days=30`
      );
      setAnalytics(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workflow analytics.');
    } finally {
      setLoading(false);
    }
  }, [workflowId]);

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics, refreshTrigger]);

  return (
    <div className="flex flex-col h-full min-h-0" data-testid="workflow-analytics-panel">
      {/* Header & KPI Strip */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2 pb-2 mb-2 border-b border-slate-200 dark:border-slate-800 shrink-0">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h3 className="font-display text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100">
              30-Day Execution Frequency &amp; Reliability
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Daily execution volume with success and failure rates over the last 30 days
            </p>
          </div>
          <button
            type="button"
            onClick={loadAnalytics}
            aria-label="Refresh 30-day workflow analytics"
            title="Refresh analytics"
            className="lg:hidden p-1.5 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 sm:gap-4 tabular-nums">
          <div className="text-left lg:text-right">
            <p className="text-[10px] uppercase tracking-wider text-slate-400">Total (30d)</p>
            <p className="text-sm font-bold text-slate-900 dark:text-slate-100" data-testid="analytics-total-runs">
              {analytics ? analytics.totalRuns : '—'}
            </p>
          </div>
          <div className="text-left lg:text-right">
            <p className="text-[10px] uppercase tracking-wider text-slate-400">Success Rate</p>
            <p className="text-sm font-bold text-emerald-600 dark:text-emerald-400" data-testid="analytics-success-rate">
              {analytics && analytics.totalRuns > 0 ? `${analytics.overallSuccessRate}%` : '—'}
            </p>
          </div>
          <div className="text-left lg:text-right">
            <p className="text-[10px] uppercase tracking-wider text-slate-400">Failure Rate</p>
            <p className="text-sm font-bold text-rose-600 dark:text-rose-400" data-testid="analytics-failure-rate">
              {analytics && analytics.totalRuns > 0 ? `${analytics.overallFailureRate}%` : '—'}
            </p>
          </div>
          <div className="text-left lg:text-right">
            <p className="text-[10px] uppercase tracking-wider text-slate-400">Avg Duration</p>
            <p className="text-sm font-bold text-slate-700 dark:text-slate-200">
              {analytics && analytics.totalRuns > 0 ? `${analytics.avgDurationMs}ms` : '—'}
            </p>
          </div>
          <button
            type="button"
            onClick={loadAnalytics}
            aria-label="Refresh 30-day workflow analytics"
            title="Refresh analytics"
            className="hidden lg:inline-flex p-1.5 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Chart Area */}
      <div className="flex-1 min-h-[192px] w-full">
        {loading && !analytics ? (
          <div className="h-44 flex items-center justify-center text-xs text-slate-500">
            Loading 30-day workflow analytics...
          </div>
        ) : error ? (
          <div className="h-44 flex flex-col items-center justify-center text-xs text-rose-600 dark:text-rose-400 text-center">
            <p>{error}</p>
          </div>
        ) : !analytics || analytics.totalRuns === 0 ? (
          <div className="h-44 flex flex-col items-center justify-center text-xs text-slate-500 dark:text-slate-400 text-center px-4">
            <Activity className="w-5 h-5 mb-1.5 opacity-60" />
            <p>
              No executions recorded for this workflow in the last 30 days. Click &ldquo;Test Workflow&rdquo; to generate metrics.
            </p>
          </div>
        ) : (
          <div className="h-48 w-full" data-testid="workflow-analytics-chart">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={analytics.points}
                margin={{ top: 6, right: 8, left: -16, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#94A3B8" opacity={0.2} />
                <XAxis
                  dataKey="label"
                  interval={4}
                  tick={{ fontSize: 10, fill: '#64748B' }}
                  axisLine={{ stroke: '#CBD5E1', opacity: 0.4 }}
                  tickLine={false}
                />
                <YAxis
                  yAxisId="count"
                  allowDecimals={false}
                  tick={{ fontSize: 10, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                />
                <YAxis
                  yAxisId="rate"
                  orientation="right"
                  domain={[0, 100]}
                  ticks={[0, 50, 100]}
                  tickFormatter={(v) => `${v}%`}
                  tick={{ fontSize: 10, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip content={<WorkflowAnalyticsTooltip />} />
                <Legend
                  wrapperStyle={{ fontSize: '11px', paddingTop: '2px' }}
                  iconSize={10}
                />
                <Bar
                  yAxisId="count"
                  dataKey="succeeded"
                  stackId="runs"
                  name="Succeeded Runs"
                  fill="#10B981"
                  maxBarSize={16}
                />
                <Bar
                  yAxisId="count"
                  dataKey="failed"
                  stackId="runs"
                  name="Failed Runs"
                  fill="#F43F5E"
                  radius={[2, 2, 0, 0]}
                  maxBarSize={16}
                />
                <Line
                  yAxisId="rate"
                  type="monotone"
                  dataKey="successRate"
                  name="Success Rate (%)"
                  stroke="#14B8A6"
                  strokeWidth={2}
                  connectNulls
                  dot={{ r: 2, fill: '#14B8A6' }}
                  activeDot={{ r: 4 }}
                />
                <Line
                  yAxisId="rate"
                  type="monotone"
                  dataKey="failureRate"
                  name="Failure Rate (%)"
                  stroke="#FB7185"
                  strokeWidth={1.5}
                  strokeDasharray="4 3"
                  connectNulls
                  dot={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>
    </div>
  );
}
