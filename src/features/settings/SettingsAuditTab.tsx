import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw, ScrollText } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

interface AuditLogItem {
  id: string;
  action: string;
  resource_type: string;
  resource_id: string;
  metadata: Record<string, unknown> | null;
  actor_email: string;
  created_at: string;
}

const PAGE_SIZE = 50;

export function SettingsAuditTab() {
  const { addToast } = useAppStore();
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  const [actionFilter, setActionFilter] = useState('');
  const [resourceTypeFilter, setResourceTypeFilter] = useState('');
  const [sinceFilter, setSinceFilter] = useState('');
  const [appliedFilters, setAppliedFilters] = useState({ action: '', resourceType: '', since: '' });

  const loadLogs = useCallback(
    async (targetPage: number, filters: { action: string; resourceType: string; since: string }) => {
      setLoading(true);
      try {
        const params = new URLSearchParams({
          page: String(targetPage),
          pageSize: String(PAGE_SIZE),
        });
        if (filters.action.trim()) params.set('action', filters.action.trim());
        if (filters.resourceType.trim()) params.set('resource_type', filters.resourceType.trim());
        if (filters.since) params.set('since', filters.since);
        const res = await apiFetch<{
          logs: AuditLogItem[];
          page: number;
          page_size: number;
          total: number;
        }>(`/api/audit-logs?${params.toString()}`);
        setLogs(res.logs);
        setTotal(res.total);
        setPage(res.page || targetPage);
      } catch (err) {
        addToast({
          type: 'error',
          title: 'Failed to load audit log',
          message: err instanceof Error ? err.message : '',
        });
      } finally {
        setLoading(false);
      }
    },
    [addToast]
  );

  useEffect(() => {
    loadLogs(1, appliedFilters);
  }, [loadLogs, appliedFilters]);

  const handleApplyFilters = (e: React.FormEvent) => {
    e.preventDefault();
    setAppliedFilters({
      action: actionFilter,
      resourceType: resourceTypeFilter,
      since: sinceFilter,
    });
  };

  const handleResetFilters = () => {
    setActionFilter('');
    setResourceTypeFilter('');
    setSinceFilter('');
    setAppliedFilters({ action: '', resourceType: '', since: '' });
  };

  const goToPage = (next: number) => {
    loadLogs(next, appliedFilters);
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-5">
      {/* Filters */}
      <form
        onSubmit={handleApplyFilters}
        className="rounded-xl fs-panel p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end"
      >
        <div>
          <label htmlFor="audit-action" className="block text-xs font-medium mb-1">
            Action
          </label>
          <input
            id="audit-action"
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            placeholder="workflow.published"
            className="w-full px-3 py-2 text-sm rounded-lg fs-inset font-mono"
          />
        </div>
        <div>
          <label htmlFor="audit-resource" className="block text-xs font-medium mb-1">
            Resource type
          </label>
          <input
            id="audit-resource"
            value={resourceTypeFilter}
            onChange={(e) => setResourceTypeFilter(e.target.value)}
            placeholder="workflow / connection / member"
            className="w-full px-3 py-2 text-sm rounded-lg fs-inset font-mono"
          />
        </div>
        <div>
          <label htmlFor="audit-since" className="block text-xs font-medium mb-1">
            Since
          </label>
          <input
            id="audit-since"
            type="date"
            value={sinceFilter}
            onChange={(e) => setSinceFilter(e.target.value)}
            className="w-full px-3 py-2 text-sm rounded-lg fs-inset tabular-nums"
          />
        </div>
        <div className="flex gap-2">
          <button
            type="submit"
            className="flex-1 px-4 py-2 min-h-[44px] rounded-lg bg-accent hover:bg-accent-deep text-white text-sm font-medium whitespace-nowrap"
          >
            Apply Filters
          </button>
          <button
            type="button"
            onClick={handleResetFilters}
            className="px-3.5 py-2 min-h-[44px] rounded-lg border fs-border hover:border-accent text-sm font-medium whitespace-nowrap"
          >
            Reset
          </button>
        </div>
      </form>

      {/* Log table */}
      <div className="rounded-xl fs-panel overflow-x-auto">
        <div className="px-5 py-4 border-b fs-border flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ScrollText className="w-4 h-4 text-accent" />
            <h2 className="font-display text-base font-semibold">Audit Log</h2>
          </div>
          <button
            type="button"
            onClick={() => loadLogs(page, appliedFilters)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg fs-raised hover:border-accent text-xs font-medium whitespace-nowrap"
            aria-label="Refresh audit log"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        </div>

        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading audit log...</div>
        ) : logs.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">No audit entries</p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Security-relevant events (sign-ins, workflow changes, credential updates) will appear
              here.
            </p>
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-sm min-w-[760px]">
            <thead>
              <tr className="border-b fs-border text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Time</th>
                <th className="py-3 px-4">Actor</th>
                <th className="py-3 px-4">Action</th>
                <th className="py-3 px-4">Resource</th>
                <th className="py-3 px-4">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {logs.map((log) => {
                const detail = log.metadata
                  ? JSON.stringify(log.metadata)
                  : '';
                return (
                  <tr key={log.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                    <td className="py-3 px-4 text-xs text-slate-500 tabular-nums whitespace-nowrap">
                      {new Date(log.created_at).toLocaleString()}
                    </td>
                    <td className="py-3 px-4 text-xs">{log.actor_email || '—'}</td>
                    <td className="py-3 px-4">
                      <code className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                        {log.action}
                      </code>
                    </td>
                    <td className="py-3 px-4 text-xs">
                      <span className="text-slate-600 dark:text-slate-300">{log.resource_type}</span>
                      {log.resource_id && (
                        <span
                          className="block font-mono text-[10px] text-slate-400 truncate max-w-[140px]"
                          title={log.resource_id}
                        >
                          {log.resource_id}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-500">
                      {detail ? (
                        <span title={detail} className="block truncate max-w-[220px]">
                          {detail}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}

        {/* Pagination */}
        <div className="px-5 py-3 border-t fs-border flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <p className="text-xs text-slate-500 tabular-nums">
            Page {page} of {totalPages} · {total} total entr{total === 1 ? 'y' : 'ies'}
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => goToPage(page - 1)}
              className="inline-flex items-center gap-1 px-3 py-2 min-h-[44px] rounded-lg border fs-border text-xs font-medium hover:border-accent disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Previous</span>
            </button>
            <button
              type="button"
              disabled={page >= totalPages || loading}
              onClick={() => goToPage(page + 1)}
              className="inline-flex items-center gap-1 px-3 py-2 min-h-[44px] rounded-lg border fs-border text-xs font-medium hover:border-accent disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
