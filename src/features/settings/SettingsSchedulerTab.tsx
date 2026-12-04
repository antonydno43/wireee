import { useCallback, useEffect, useState } from 'react';
import { Copy, RefreshCw, Server } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

interface SchedulerRun {
  id: string;
  ran_at: string;
  claimed: number;
  dispatched: number;
  resumed: number;
  queued_started: number;
  connections_tested: number;
  purged: number;
  duration_ms: number;
  errors: string;
}

interface SchedulerStatus {
  runs: SchedulerRun[];
  stats: {
    due_now: number;
    waiting_now: number;
    queued_now: number;
    last_run: string | null;
  };
  cron_hint: string;
}

const CRON_INSTRUCTION =
  'POST /api/internal/scheduler/dispatch with Authorization: Bearer <CRON_SECRET> every minute via cronjob.org';

export function SettingsSchedulerTab() {
  const { addToast } = useAppStore();
  const [status, setStatus] = useState<SchedulerStatus | null>(null);
  const [loading, setLoading] = useState(true);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<SchedulerStatus>('/api/scheduler/status');
      setStatus(res);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load scheduler status',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const copyText = (value: string, label: string) => {
    navigator.clipboard?.writeText(value);
    addToast({ type: 'info', title: `${label} copied` });
  };

  const stats = status?.stats;
  const statCards = [
    {
      label: 'Due now',
      value: stats ? String(stats.due_now) : '—',
      hint: 'Schedules whose next run time has passed',
    },
    {
      label: 'Waiting runs',
      value: stats ? String(stats.waiting_now) : '—',
      hint: 'Executions parked at wait_delay / approval gates',
    },
    {
      label: 'Queued runs',
      value: stats ? String(stats.queued_now) : '—',
      hint: 'Executions queued by per-workflow concurrency limits',
    },
    {
      label: 'Last dispatcher pass',
      value: stats?.last_run ? new Date(stats.last_run).toLocaleString() : 'Never',
      hint: 'Most recent scheduler tick recorded',
    },
  ];

  return (
    <div className="space-y-5">
      {/* Health chips */}
      <div className="rounded-xl fs-panel p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Server className="w-4 h-4 text-accent" />
            <h2 className="font-display text-base font-semibold">Scheduler Health</h2>
          </div>
          <button
            type="button"
            onClick={loadStatus}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg fs-raised hover:border-accent text-xs font-medium whitespace-nowrap"
            aria-label="Refresh scheduler status"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
          </button>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {statCards.map((card) => (
            <div key={card.label} className="rounded-lg fs-inset p-3">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                {card.label}
              </p>
              <p className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100 tabular-nums truncate">
                {loading && !stats ? '…' : card.value}
              </p>
              <p className="mt-1 text-[10px] text-slate-400 leading-snug">{card.hint}</p>
            </div>
          ))}
        </div>
      </div>

      {/* cronjob.org wiring */}
      <div className="rounded-xl fs-panel p-5 space-y-3">
        <h2 className="font-display text-base font-semibold">Keep the Dispatcher Running</h2>
        <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed max-w-2xl">
          Create a recurring job (every 1 minute) in{' '}
          <span className="font-semibold text-slate-800 dark:text-slate-200">cronjob.org</span>{' '}
          that calls the internal dispatcher endpoint with the CRON_SECRET header. Each pass claims
          due schedules, resumes waiting runs, drains concurrency queues, auto-tests connections,
          and purges expired executions.
        </p>
        <div className="rounded-lg fs-inset p-3">
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Cron job instruction
            </span>
            <button
              type="button"
              onClick={() => copyText(CRON_INSTRUCTION, 'Cron instruction')}
              className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
            >
              <Copy className="w-3 h-3" />
              <span>Copy</span>
            </button>
          </div>
          <code className="block font-mono text-xs text-slate-800 dark:text-slate-200 break-words">
            POST /api/internal/scheduler/dispatch with Authorization: Bearer &lt;CRON_SECRET&gt;
            every minute via cronjob.org
          </code>
          {status?.cron_hint && (
            <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">{status.cron_hint}</p>
          )}
        </div>
      </div>

      {/* Recent runs */}
      <div className="rounded-xl fs-panel overflow-x-auto">
        <div className="px-5 py-4 border-b fs-border flex items-center justify-between">
          <h2 className="font-display text-base font-semibold">Last Scheduler Runs</h2>
          <span className="text-xs text-slate-500 tabular-nums">
            {status ? `${status.runs.length} run${status.runs.length === 1 ? '' : 's'}` : ''}
          </span>
        </div>
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading scheduler runs...</div>
        ) : !status || status.runs.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
              No scheduler runs recorded yet
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Runs appear here as soon as the cronjob.org dispatcher endpoint starts ticking.
            </p>
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-sm min-w-[820px]">
            <thead>
              <tr className="border-b fs-border text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Ran At</th>
                <th className="py-3 px-4 text-right">Claimed</th>
                <th className="py-3 px-4 text-right">Dispatched</th>
                <th className="py-3 px-4 text-right">Resumed</th>
                <th className="py-3 px-4 text-right">Queued Started</th>
                <th className="py-3 px-4 text-right">Connections Tested</th>
                <th className="py-3 px-4 text-right">Purged</th>
                <th className="py-3 px-4 text-right">Duration</th>
                <th className="py-3 px-4">Errors</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {status.runs.map((run) => (
                <tr
                  key={run.id}
                  className={run.errors ? '' : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/30'}
                >
                  <td className="py-3 px-4 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                    {new Date(run.ran_at).toLocaleString()}
                  </td>
                  <td className="py-3 px-4 text-xs text-right tabular-nums">{run.claimed}</td>
                  <td className="py-3 px-4 text-xs text-right tabular-nums">{run.dispatched}</td>
                  <td className="py-3 px-4 text-xs text-right tabular-nums">{run.resumed}</td>
                  <td className="py-3 px-4 text-xs text-right tabular-nums">
                    {run.queued_started}
                  </td>
                  <td className="py-3 px-4 text-xs text-right tabular-nums">
                    {run.connections_tested}
                  </td>
                  <td className="py-3 px-4 text-xs text-right tabular-nums">{run.purged}</td>
                  <td className="py-3 px-4 text-xs text-right tabular-nums whitespace-nowrap">
                    {run.duration_ms >= 1000
                      ? `${(run.duration_ms / 1000).toFixed(1)}s`
                      : `${run.duration_ms}ms`}
                  </td>
                  <td className="py-3 px-4 text-xs">
                    {run.errors ? (
                      <span
                        className="block text-rose-600 dark:text-rose-400 truncate max-w-[220px]"
                        title={run.errors}
                      >
                        {run.errors}
                      </span>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
