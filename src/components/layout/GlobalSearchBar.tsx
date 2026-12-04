import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Clock,
  Plug,
  Search,
  Workflow,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useRouter } from '../../lib/router';

interface SearchWorkflowItem {
  id: string;
  name: string;
  description: string;
  status: string;
  updated_at: string;
}

interface SearchConnectionItem {
  id: string;
  provider: string;
  connection_name: string;
  connection_status: string;
  masked_hint: string;
  updated_at: string;
}

interface SearchExecutionItem {
  id: string;
  workflow_id: string;
  workflow_name: string;
  status: string;
  trigger_type: string;
  duration_ms: number | null;
  started_at: string | null;
  created_at: string;
}

interface SearchResponse {
  query: string;
  workflows: SearchWorkflowItem[];
  connections: SearchConnectionItem[];
  executions: SearchExecutionItem[];
}

interface FlatResultItem {
  key: string;
  path: string;
}

export function GlobalSearchBar() {
  const { navigate } = useRouter();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<SearchResponse | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);

  const containerRef = useRef<HTMLDivElement>(null);
  const desktopInputRef = useRef<HTMLInputElement>(null);
  const mobileInputRef = useRef<HTMLInputElement>(null);
  const listboxId = useId();

  const runSearch = useCallback(async (q: string) => {
    setLoading(true);
    try {
      const data = await apiFetch<SearchResponse>(`/api/search?q=${encodeURIComponent(q.trim())}`);
      setResults(data);
      setActiveIndex(-1);
    } catch {
      setResults({ query: q, workflows: [], connections: [], executions: [] });
    } finally {
      setLoading(false);
    }
  }, []);

  // Debounced live query when dropdown is open
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      void runSearch(query);
    }, query.trim() ? 150 : 0);
    return () => window.clearTimeout(timer);
  }, [open, query, runSearch]);

  // Close when clicking outside
  useEffect(() => {
    if (!open && !mobileExpanded) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
        setMobileExpanded(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open, mobileExpanded]);

  const flatItems: FlatResultItem[] = results
    ? [
        ...results.workflows.map((w) => ({
          key: `wf:${w.id}`,
          path: `/workflows/${w.id}/editor`,
        })),
        ...results.connections.map((c) => ({
          key: `conn:${c.id}`,
          path: '/connections',
        })),
        ...results.executions.map((ex) => ({
          key: `exec:${ex.id}`,
          path: `/executions/${ex.id}`,
        })),
      ]
    : [];

  const handleSelect = (path: string) => {
    setOpen(false);
    setMobileExpanded(false);
    setQuery('');
    navigate(path);
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      setOpen(false);
      setMobileExpanded(false);
      e.currentTarget.blur();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (flatItems.length > 0) {
        setActiveIndex((prev) => (prev + 1) % flatItems.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (flatItems.length > 0) {
        setActiveIndex((prev) => (prev <= 0 ? flatItems.length - 1 : prev - 1));
      }
      return;
    }
    if (e.key === 'Enter' && flatItems.length > 0) {
      e.preventDefault();
      const chosen = activeIndex >= 0 ? flatItems[activeIndex] : flatItems[0];
      if (chosen) handleSelect(chosen.path);
    }
  };

  const totalCount = flatItems.length;
  // Global running index across sections for keyboard navigation (activeIndex)
  const makeIndexer = (start: number) => {
    let i = start;
    return () => i++;
  };
  const wfStart = 0;
  const connStart = wfStart + (results?.workflows.length ?? 0);
  const execStart = connStart + (results?.connections.length ?? 0);
  const workflowIndex = makeIndexer(wfStart);
  const connectionIndex = makeIndexer(connStart);
  const executionIndex = makeIndexer(execStart);

  const dropdownContent = open && (
    <div
      id={listboxId}
      role="listbox"
      aria-label="Global search results"
      className="absolute left-0 right-0 sm:left-0 sm:right-auto sm:w-full sm:min-w-[360px] sm:max-w-[460px] top-full mt-2 rounded-xl fs-raised shadow-xl z-50 overflow-hidden max-h-[70vh] overflow-y-auto"
    >
      {loading && !results ? (
        <div className="px-4 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
          Searching workspace...
        </div>
      ) : totalCount === 0 ? (
        <div className="px-4 py-6 text-center text-xs text-slate-500 dark:text-slate-400">
          {query.trim()
            ? `No workflows, connections, or execution logs match "${query.trim()}".`
            : 'No workflows, connections, or execution logs yet.'}
        </div>
      ) : (
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {results && results.workflows.length > 0 && (
            <div className="p-2">
              <p className="px-2.5 py-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Workflows
              </p>
              <div className="space-y-0.5">
                {results.workflows.map((wf) => {
                  const idx = workflowIndex();
                  const selected = idx === activeIndex;
                  return (
                    <button
                      key={wf.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => handleSelect(`/workflows/${wf.id}/editor`)}
                      className={`w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg text-left transition-colors ${
                        selected
                          ? 'bg-accent-soft text-accent'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/70'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Workflow className="w-4 h-4 text-accent shrink-0" />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                            {wf.name}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums truncate">
                            {wf.status} · Updated {new Date(wf.updated_at).toLocaleDateString()}
                          </p>
                        </div>
                      </div>
                      <span className="text-xs text-slate-400 shrink-0">Editor</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {results && results.connections.length > 0 && (
            <div className="p-2">
              <p className="px-2.5 py-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Connections
              </p>
              <div className="space-y-0.5">
                {results.connections.map((conn) => {
                  const idx = connectionIndex();
                  const selected = idx === activeIndex;
                  return (
                    <button
                      key={conn.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => handleSelect('/connections')}
                      className={`w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg text-left transition-colors ${
                        selected
                          ? 'bg-accent-soft text-accent'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/70'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Plug className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                            {conn.connection_name}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                            {conn.provider} · {conn.connection_status.replace(/_/g, ' ')}
                          </p>
                        </div>
                      </div>
                      <span className="text-xs text-slate-400 shrink-0">Vault</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {results && results.executions.length > 0 && (
            <div className="p-2">
              <p className="px-2.5 py-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                Execution Logs
              </p>
              <div className="space-y-0.5">
                {results.executions.map((ex) => {
                  const idx = executionIndex();
                  const selected = idx === activeIndex;
                  return (
                    <button
                      key={ex.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => handleSelect(`/executions/${ex.id}`)}
                      className={`w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg text-left transition-colors ${
                        selected
                          ? 'bg-accent-soft text-accent'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/70'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <Activity className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                            {ex.workflow_name}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums truncate">
                            {ex.trigger_type} · {ex.duration_ms ?? 0}ms · {ex.id.slice(0, 8)}
                          </p>
                        </div>
                      </div>
                      <span
                        className={`text-xs font-medium inline-flex items-center gap-1 shrink-0 ${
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
                        <span className="capitalize">{ex.status}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div ref={containerRef} data-tour="global-search" className="relative flex items-center sm:w-full">
      {/* Desktop / Tablet inline navbar search */}
      <div className="hidden sm:flex items-center relative w-full">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
        <input
          ref={desktopInputRef}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-label="Search workflows, connections, or execution logs"
          placeholder="Search workflows, connections, logs..."
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!open) setOpen(true);
          }}
          onKeyDown={handleInputKeyDown}
          className="w-full h-9 pl-9 pr-14 text-sm rounded-lg border fs-border fs-chip text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-accent focus:bg-white dark:focus:bg-surface-2 transition-colors"
        />
        {query ? (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              desktopInputRef.current?.focus();
            }}
            aria-label="Clear search"
            className="absolute right-2.5 p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        ) : (
          <kbd className="hidden md:inline-block absolute right-2.5 text-[11px] font-mono text-slate-400 dark:text-slate-500 pointer-events-none select-none">
            ⌘K
          </kbd>
        )}
      </div>

      {/* Mobile compact trigger */}
      <button
        type="button"
        onClick={() => {
          setMobileExpanded((prev) => {
            const next = !prev;
            setOpen(next);
            if (next) {
              window.setTimeout(() => mobileInputRef.current?.focus(), 30);
            }
            return next;
          });
        }}
        aria-label="Search workspace"
        aria-expanded={mobileExpanded}
        className="sm:hidden p-2 rounded-lg border fs-border text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
      >
        <Search className="w-4 h-4" />
      </button>

      {/* Mobile expanded search bar */}
      {mobileExpanded && (
        <div className="sm:hidden fixed inset-x-0 top-16 z-40 px-4 py-3 bg-white dark:bg-surface-1 border-b fs-border shadow-lg">
          <div className="relative flex items-center">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
            <input
              ref={mobileInputRef}
              type="text"
              role="combobox"
              aria-expanded={open}
              aria-controls={listboxId}
              aria-label="Search workflows, connections, or execution logs"
              placeholder="Search workflows, connections, logs..."
              value={query}
              onFocus={() => setOpen(true)}
              onChange={(e) => {
                setQuery(e.target.value);
                if (!open) setOpen(true);
              }}
              onKeyDown={handleInputKeyDown}
              className="w-full h-10 pl-9 pr-9 text-sm rounded-lg border fs-border fs-chip text-slate-900 dark:text-slate-100 focus:outline-none focus:border-accent"
            />
            <button
              type="button"
              onClick={() => {
                setMobileExpanded(false);
                setOpen(false);
              }}
              aria-label="Close search"
              className="absolute right-2.5 p-1 text-slate-400"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="relative">{dropdownContent}</div>
        </div>
      )}

      {/* Desktop dropdown */}
      {!mobileExpanded && <div className="hidden sm:block">{dropdownContent}</div>}
    </div>
  );
}
