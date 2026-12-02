import { useCallback, useEffect, useState } from 'react';
import { Activity, CheckCircle2, Clock, RefreshCw, Search, XCircle } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useRouter } from '../../lib/router';
import { useAppStore } from '../../stores/useAppStore';
import { AppShell } from '../../components/layout/AppShell';

interface ExecutionRow {
  id: string;
  workflow_id: string;
  workflow_name: string;
  trigger_type: string;
  status: string;
  started_at: string | null;
  duration_ms: number | null;
  step_count: number;
  failed_node: string | null;
  error: { message: string } | null;
  created_at: string;
}

export function ExecutionsPage() {
  const { navigate } = useRouter();
  const { addToast } = useAppStore();

  const [executions, setExecutions] = useState<ExecutionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [search, setSearch] = useState('');

  const loadExecutions = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiFetch<{ executions: ExecutionRow[] }>(`/api/executions?${qs}`);
      setExecutions(res.executions);
    } catch (err) {
      addToast({ type: 'error', title: 'Failed to load executions', message: err instanceof Error ? err.message : '' });
    } finally {
      setLoading(false);
    }
  }, [statusFilter, search, addToast]);

  useEffect(() => {
    loadExecutions();
  }, [loadExecutions]);

  return (
    <AppShell
      title="Execution History"
      action={
        <button
          type="button"
          onClick={loadExecutions}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40] text-sm font-medium"
        >
          <RefreshCw className="w-4 h-4" />
          <span>Refresh</span>
        </button>
      }
    >
      <div className="space-y-5">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-[#1B2434] p-4 flex flex-col md:flex-row gap-3 md:items-center justify-between">
          <div className="relative flex-1 max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by workflow or execution ID..."
              aria-label="Search executions"
              className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-[#222E40]">
            {(['all', 'succeeded', 'failed', 'running', 'waiting', 'cancelled'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize whitespace-nowrap ${
                  statusFilter === st
                    ? 'bg-white dark:bg-[#1B2434] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-16 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#1B2434] animate-pulse" />
            ))}
          </div>
        ) : executions.length === 0 ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-[#1B2434] p-12 text-center">
            <Activity className="w-8 h-8 mx-auto text-slate-400 mb-2" />
            <h2 className="font-display text-base font-semibold">No executions found</h2>
            <p className="text-sm text-slate-500 mt-1">
              Run a workflow manually, via webhook, or via schedule to monitor step logs here.
            </p>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4">Workflow</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Trigger</th>
                  <th className="py-3 px-4">Nodes</th>
                  <th className="py-3 px-4">Duration</th>
                  <th className="py-3 px-4">Started</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {executions.map((ex) => (
                  <tr
                    key={ex.id}
                    onClick={() => navigate(`/executions/${ex.id}`)}
                    className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 cursor-pointer"
                  >
                    <td className="py-3.5 px-4">
                      <p className="font-medium text-slate-900 dark:text-slate-100">{ex.workflow_name}</p>
                      <p className="text-xs font-mono text-slate-500">{ex.id.slice(0, 13)}…</p>
                    </td>
                    <td className="py-3.5 px-4">
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-medium capitalize ${
                          ex.status === 'succeeded'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : ex.status === 'failed'
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {ex.status === 'succeeded' && <CheckCircle2 className="w-3.5 h-3.5" />}
                        {ex.status === 'failed' && <XCircle className="w-3.5 h-3.5" />}
                        {ex.status !== 'succeeded' && ex.status !== 'failed' && (
                          <Clock className="w-3.5 h-3.5" />
                        )}
                        {ex.status}
                      </span>
                      {ex.failed_node && (
                        <p className="text-[11px] text-rose-500 mt-0.5">at {ex.failed_node}</p>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-xs capitalize text-slate-600 dark:text-slate-300">
                      {ex.trigger_type}
                    </td>
                    <td className="py-3.5 px-4 text-xs tabular-nums">{ex.step_count}</td>
                    <td className="py-3.5 px-4 text-xs tabular-nums">{ex.duration_ms ?? 0}ms</td>
                    <td className="py-3.5 px-4 text-xs text-slate-500 tabular-nums">
                      {new Date(ex.started_at || ex.created_at).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </AppShell>
  );
}
