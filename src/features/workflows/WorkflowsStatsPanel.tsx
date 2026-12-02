import { useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  ChevronDown,
  ChevronUp,
  RefreshCw,
} from 'lucide-react';
import type {
  MonthlyExecutionPoint,
  WorkflowsOverviewStats,
} from '../../core/workflows-stats';

interface WorkflowsStatsPanelProps {
  stats: WorkflowsOverviewStats | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onInspectExecution: (executionId: string) => void;
}

interface MonthlyTooltipProps {
  active?: boolean;
  payload?: Array<{ payload: MonthlyExecutionPoint }>;
}

function MonthlyVolumeTooltip({ active, payload }: MonthlyTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const pt = payload[0].payload;
  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] px-3 py-2.5 shadow-lg text-xs">
      <p className="font-semibold text-slate-900 dark:text-slate-100">
        {pt.label} <span className="font-normal text-slate-500 dark:text-slate-400">({pt.month})</span>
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
          <span className="text-slate-500 dark:text-slate-400">Pass rate</span>
          <span className="font-semibold text-teal-600 dark:text-teal-400">
            {pt.successRate !== null ? `${pt.successRate}%` : 'No runs'}
          </span>
        </div>
      </div>
    </div>
  );
}

export function WorkflowsStatsPanel({
  stats,
  loading,
  error,
  onRefresh,
  onInspectExecution,
}: WorkflowsStatsPanelProps) {
  const [collapsed, setCollapsed] = useState(false);

  const volume = stats?.monthlyExecutionVolume;
  const triggers = stats?.activeTriggers;
  const recentErrors = stats?.recentErrors;

  const momText =
    volume && volume.momChangePct !== null
      ? `${volume.momChangePct >= 0 ? '+' : ''}${volume.momChangePct}% vs prev month`
      : volume && volume.sixMonthTotal > 0
        ? `${volume.sixMonthTotal} runs over 6 mo`
        : 'Current billing month';

  return (
    <section
      aria-label="Workflow Stats"
      data-testid="workflows-stats-panel"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-[#1B2434]"
    >
      {/* Header */}
      <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <BarChart3 className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
          <div className="min-w-0">
            <h2 className="font-display text-sm sm:text-base font-semibold text-slate-900 dark:text-slate-100">
              Stats
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              Aggregated active triggers, recent errors, and monthly execution volume across all workflows
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            data-testid="refresh-workflows-stats-btn"
            onClick={onRefresh}
            aria-label="Refresh workflow stats"
            title="Refresh stats"
            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            data-testid="toggle-workflows-stats-btn"
            onClick={() => setCollapsed((v) => !v)}
            aria-expanded={!collapsed}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap"
          >
            <span>{collapsed ? 'Show Stats' : 'Hide'}</span>
            {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div>
          {loading && !stats ? (
            <div className="p-5 grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className="h-20 rounded-lg bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
              <div className="h-20 rounded-lg bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
              <div className="h-20 rounded-lg bg-slate-100 dark:bg-slate-800/60 animate-pulse" />
            </div>
          ) : error && !stats ? (
            <div className="p-6 text-center text-xs text-rose-600 dark:text-rose-400">
              {error}
            </div>
          ) : (
            <>
              {/* 3-Column Hairline-Separated Summary Metrics */}
              <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-200 dark:divide-slate-800">
                {/* Active Triggers */}
                <div className="p-4 sm:p-5">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Active Triggers
                  </p>
                  <div className="mt-1.5 flex items-baseline justify-between gap-2">
                    <p
                      data-testid="stats-active-triggers"
                      className="font-display text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100"
                    >
                      {triggers?.total ?? 0}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                      across {stats?.activeWorkflows ?? 0} active workflows
                    </p>
                  </div>
                  <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    {triggers?.schedule ?? 0} schedule · {triggers?.webhook ?? 0} webhook ·{' '}
                    {triggers?.manual ?? 0} manual
                  </p>
                </div>

                {/* Recent Errors */}
                <div className="p-4 sm:p-5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      Recent Errors ({recentErrors?.windowDays ?? 30}d)
                    </p>
                    {(recentErrors?.count ?? 0) > 0 && (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-rose-600 dark:text-rose-400">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>Attention</span>
                      </span>
                    )}
                  </div>
                  <div className="mt-1.5 flex items-baseline justify-between gap-2">
                    <p
                      data-testid="stats-recent-errors"
                      className={`font-display text-2xl font-bold tabular-nums ${
                        (recentErrors?.count ?? 0) > 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-slate-900 dark:text-slate-100'
                      }`}
                    >
                      {recentErrors?.count ?? 0}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                      {stats?.totalWorkflows ?? 0} total workflows
                    </p>
                  </div>
                  {recentErrors && recentErrors.items.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => onInspectExecution(recentErrors.items[0].id)}
                      className="mt-1.5 block max-w-full truncate text-left text-xs text-rose-600 dark:text-rose-400 hover:underline"
                      title={`${recentErrors.items[0].workflowName}: ${recentErrors.items[0].message}`}
                    >
                      Latest: {recentErrors.items[0].workflowName} · {recentErrors.items[0].message}
                    </button>
                  ) : (
                    <p className="mt-1.5 text-xs text-emerald-600 dark:text-emerald-400">
                      No execution errors recorded in last 30 days
                    </p>
                  )}
                </div>

                {/* Monthly Execution Volume */}
                <div className="p-4 sm:p-5">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Monthly Execution Volume
                  </p>
                  <div className="mt-1.5 flex items-baseline justify-between gap-2">
                    <p
                      data-testid="stats-monthly-volume"
                      className="font-display text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100"
                    >
                      {volume?.currentMonthTotal ?? 0}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                      {momText}
                    </p>
                  </div>
                  <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    {volume && volume.sixMonthTotal > 0
                      ? `${volume.overallSuccessRate}% 6-mo pass rate · ${volume.succeededTotal} passed · ${volume.failedTotal} failed`
                      : 'No runs recorded yet'}
                  </p>
                </div>
              </div>

              {/* Recharts Monthly Execution Volume Chart */}
              <div className="px-4 sm:px-5 py-4 border-t border-slate-200 dark:border-slate-800">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 mb-3">
                  <div>
                    <h3 className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Monthly Execution Volume (Last 6 Months)
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Succeeded vs failed execution runs aggregated across all workspace workflows
                    </p>
                  </div>
                  {volume && volume.sixMonthTotal > 0 && (
                    <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                      {volume.sixMonthTotal} total runs
                    </span>
                  )}
                </div>

                {!volume || volume.sixMonthTotal === 0 ? (
                  <div className="h-44 flex flex-col items-center justify-center text-xs sm:text-sm text-slate-500 dark:text-slate-400 text-center px-4">
                    <Activity className="w-5 h-5 mb-1.5 opacity-60" />
                    <p>
                      No executions recorded in the last 6 months. Run any workflow to track monthly volume.
                    </p>
                  </div>
                ) : (
                  <div className="h-48 w-full" data-testid="workflows-stats-chart">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={volume.series}
                        margin={{ top: 6, right: 10, left: -16, bottom: 0 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#94A3B8" opacity={0.22} />
                        <XAxis
                          dataKey="label"
                          tick={{ fontSize: 11, fill: '#64748B' }}
                          axisLine={{ stroke: '#CBD5E1', opacity: 0.4 }}
                          tickLine={false}
                        />
                        <YAxis
                          allowDecimals={false}
                          tick={{ fontSize: 11, fill: '#64748B' }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <Tooltip content={<MonthlyVolumeTooltip />} />
                        <Legend
                          wrapperStyle={{ fontSize: '11px', paddingTop: '4px' }}
                          iconSize={10}
                        />
                        <Bar
                          dataKey="succeeded"
                          stackId="monthly"
                          name="Succeeded"
                          fill="#10B981"
                          maxBarSize={36}
                        />
                        <Bar
                          dataKey="failed"
                          stackId="monthly"
                          name="Failed"
                          fill="#F43F5E"
                          radius={[3, 3, 0, 0]}
                          maxBarSize={36}
                        />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
