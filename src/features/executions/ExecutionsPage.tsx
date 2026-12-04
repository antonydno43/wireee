import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  RefreshCw,
  Search,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useRouter } from '../../lib/router';
import { useAppStore } from '../../stores/useAppStore';
import { AppShell } from '../../components/layout/AppShell';

/**
 * E1 — server-side pagination + filters for the execution history list.
 *
 * Status, workflow, and search inputs map onto GET /api/executions query
 * params; the response carries page/page_size/total plus status_counts for
 * the summary chips rendered above the table.
 */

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

interface WorkflowOption {
  id: string;
  name: string;
}

const EXECUTIONS_PAGE_SIZE = 50;

const STATUS_CHIP_ORDER = ['succeeded', 'failed', 'running', 'waiting', 'cancelled', 'queued'] as const;

const STATUS_CHIP_STYLES: Record<string, string> = {
  succeeded: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300',
  failed: 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300',
  running: 'bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300',
  waiting: 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300',
  cancelled: 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300',
  queued: 'bg-violet-50 dark:bg-violet-950/40 text-violet-700 dark:text-violet-300',
};

export function ExecutionsPage() {
  const { navigate } = useRouter();
  const { addToast } = useAppStore();

  const [executions, setExecutions] = useState<ExecutionRow[]>([]);
  const [statusCounts, setStatusCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [workflowFilter, setWorkflowFilter] = useState<string>('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [workflows, setWorkflows] = useState<WorkflowOption[]>([]);

  // E1 — debounce the search input (300ms) before querying the server.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setSearch(searchInput);
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Workflow filter options (full workspace list; no pagination params).
  useEffect(() => {
    apiFetch<{ workflows: WorkflowOption[] }>('/api/workflows')
      .then((res) => setWorkflows(res.workflows || []))
      .catch(() => {});
  }, []);

  const loadExecutions = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      qs.set('page', String(page));
      qs.set('pageSize', String(EXECUTIONS_PAGE_SIZE));
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (workflowFilter !== 'all') qs.set('workflow_id', workflowFilter);
      if (search.trim()) qs.set('search', search.trim());
      const res = await apiFetch<{
        executions: ExecutionRow[];
        page?: number;
        page_size?: number;
        total?: number;
        status_counts?: Record<string, number>;
      }>(`/api/executions?${qs.toString()}`);
      setExecutions(res.executions);
      setTotal(typeof res.total === 'number' && res.total >= 0 ? res.total : res.executions.length);
      setStatusCounts(res.status_counts || {});
      // Follow server-side page clamping (e.g. after retention purges).
      if (typeof res.page === 'number' && res.page >= 1 && res.page !== page) {
        setPage(res.page);
      }
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load executions',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setLoading(false);
    }
  }, [page, statusFilter, workflowFilter, search, addToast]);

  useEffect(() => {
    loadExecutions();
  }, [loadExecutions]);

  const totalPages = Math.max(1, Math.ceil(total / EXECUTIONS_PAGE_SIZE));

  const statusChips = STATUS_CHIP_ORDER.filter((st) => Number(statusCounts[st]) > 0);

  const handleRefresh = () => {
    void loadExecutions();
  };

  return (
    <AppShell
      title="Execution History"
      action={
        <button
          type="button"
          onClick={handleRefresh}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg fs-inset text-sm font-medium"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      }
    >
      <div className="space-y-5">
        {/* E1 — filters row */}
        <div className="rounded-xl fs-panel p-4 flex flex-col md:flex-row gap-3 md:items-center justify-between">
          <div className="relative flex-1 max-w-sm min-w-[220px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search by workflow or execution ID..."
              aria-label="Search executions"
              className="w-full pl-9 pr-3 py-2 text-sm rounded-lg fs-inset"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by execution status"
              data-testid="executions-status-filter"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 text-xs font-medium rounded-lg fs-inset"
            >
              <option value="all">All Statuses</option>
              <option value="succeeded">Succeeded</option>
              <option value="failed">Failed</option>
              <option value="running">Running</option>
              <option value="waiting">Waiting</option>
              <option value="cancelled">Cancelled</option>
            </select>

            <select
              aria-label="Filter by workflow"
              data-testid="executions-workflow-filter"
              value={workflowFilter}
              onChange={(e) => {
                setWorkflowFilter(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 text-xs font-medium rounded-lg fs-inset max-w-[220px] truncate"
            >
              <option value="all">All Workflows</option>
              {workflows.map((wf) => (
                <option key={wf.id} value={wf.id}>
                  {wf.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* E1 — status count chips */}
        {statusChips.length > 0 && (
          <div
            className="flex flex-wrap items-center gap-1.5"
            data-testid="executions-status-counts"
            aria-label="Execution status counts"
          >
            {statusChips.map((st) => (
              <span
                key={st}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium capitalize whitespace-nowrap ${
                  STATUS_CHIP_STYLES[st] || 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                {st} <span className="tabular-nums font-semibold">{statusCounts[st]}</span>
              </span>
            ))}
          </div>
        )}

        {loading ? (
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-16 rounded-xl border fs-border bg-white dark:bg-surface-1 animate-pulse" />
            ))}
          </div>
        ) : executions.length === 0 ? (
          <div className="rounded-xl fs-panel p-12 text-center">
            <Activity className="w-8 h-8 mx-auto text-slate-400 mb-2" />
            <h2 className="font-display text-base font-semibold">No executions found</h2>
            <p className="text-sm text-slate-500 mt-1">
              {statusFilter !== 'all' || workflowFilter !== 'all' || search.trim()
                ? 'Try clearing the filters or searching for a different workflow.'
                : 'Run a workflow manually, via webhook, or via schedule to monitor step logs here.'}
            </p>
          </div>
        ) : (
          <div className="rounded-xl fs-panel overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b fs-border text-xs font-medium text-slate-500 dark:text-slate-400">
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

        {/* E1 — server-side pagination footer */}
        {!loading && (total > 0 || page > 1) && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl fs-panel px-4 py-3">
            <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums" data-testid="executions-total-count">
              {total} execution{total === 1 ? '' : 's'} total
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="executions-prev-page"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1 || loading}
                aria-label="Previous page"
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border fs-border hover:border-accent hover:text-accent disabled:opacity-40 disabled:hover:border-inherit disabled:hover:text-inherit whitespace-nowrap"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Prev</span>
              </button>
              <span
                className="text-xs text-slate-500 dark:text-slate-400 tabular-nums"
                data-testid="executions-page-indicator"
              >
                Page {page} of {totalPages}
              </span>
              <button
                type="button"
                data-testid="executions-next-page"
                onClick={() => setPage((p) => p + 1)}
                disabled={page >= totalPages || loading}
                aria-label="Next page"
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border fs-border hover:border-accent hover:text-accent disabled:opacity-40 disabled:hover:border-inherit disabled:hover:text-inherit whitespace-nowrap"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
