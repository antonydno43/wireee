import { useMemo } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity } from 'lucide-react';
import {
  buildLast7DaysStats,
  type DailyActivityInput,
  type DailySuccessRatePoint,
} from './dashboardStatsUtils';

interface DashboardStatsProps {
  activityChart: DailyActivityInput[];
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ payload: DailySuccessRatePoint }>;
}

function SuccessRateTooltip({ active, payload }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const pt = payload[0].payload;
  return (
    <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] px-3 py-2.5 shadow-lg text-xs">
      <p className="font-semibold text-slate-900 dark:text-slate-100">
        {pt.label} <span className="font-normal text-slate-500 dark:text-slate-400">({pt.day})</span>
      </p>
      <div className="mt-1.5 space-y-1 tabular-nums">
        <div className="flex items-center justify-between gap-4">
          <span className="text-slate-500 dark:text-slate-400">Success rate</span>
          <span className="font-semibold text-teal-600 dark:text-teal-400">
            {pt.successRate !== null ? `${pt.successRate}%` : 'No runs'}
          </span>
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
          <span className="text-slate-500 dark:text-slate-400">Total runs</span>
          <span className="font-semibold text-slate-900 dark:text-slate-100">{pt.total}</span>
        </div>
      </div>
    </div>
  );
}

export function DashboardStats({ activityChart }: DashboardStatsProps) {
  const summary = useMemo(() => buildLast7DaysStats(activityChart), [activityChart]);

  return (
    <section
      aria-label="Last 7 days workflow execution success rates"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-[#1B2434] p-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-4">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
            Execution Success Rate
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Last 7 days · {summary.totalRuns} total runs ({summary.succeededRuns} passed ·{' '}
            {summary.failedRuns} failed)
          </p>
        </div>
        <div className="text-left sm:text-right tabular-nums">
          <p className="text-xs text-slate-500 dark:text-slate-400">7-Day Average</p>
          <p className="font-display text-xl font-bold text-teal-600 dark:text-teal-400">
            {summary.totalRuns > 0 ? `${summary.overallSuccessRate}%` : '—'}
          </p>
        </div>
      </div>

      {summary.totalRuns === 0 ? (
        <div className="h-56 flex flex-col items-center justify-center text-sm text-slate-500 dark:text-slate-400 text-center px-4">
          <Activity className="w-6 h-6 mb-2 opacity-60" />
          <p>No executions in the last 7 days. Run a workflow to track daily success rates.</p>
        </div>
      ) : (
        <div className="h-56 w-full" data-testid="dashboard-stats-chart">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={summary.points} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
              <defs>
                <linearGradient id="successRateGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#14B8A6" stopOpacity={0.28} />
                  <stop offset="95%" stopColor="#14B8A6" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#94A3B8" opacity={0.25} />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 11, fill: '#64748B' }}
                axisLine={{ stroke: '#CBD5E1', opacity: 0.4 }}
                tickLine={false}
              />
              <YAxis
                domain={[0, 100]}
                ticks={[0, 25, 50, 75, 100]}
                tickFormatter={(v) => `${v}%`}
                tick={{ fontSize: 11, fill: '#64748B' }}
                axisLine={false}
                tickLine={false}
              />
              <Tooltip content={<SuccessRateTooltip />} />
              <Area
                type="monotone"
                dataKey="chartSuccessRate"
                name="Success Rate"
                stroke="#14B8A6"
                strokeWidth={2.5}
                fill="url(#successRateGradient)"
                dot={{ r: 3.5, fill: '#14B8A6', strokeWidth: 2, stroke: '#FFFFFF' }}
                activeDot={{ r: 5, fill: '#0D9488', strokeWidth: 2, stroke: '#FFFFFF' }}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}
