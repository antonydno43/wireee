import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  ExternalLink,
  Info,
  Loader2,
  PauseCircle,
  Radio,
  Search,
  Trash2,
} from 'lucide-react';
import {
  countLogsByLevel,
  filterWorkflowLogs,
  mergeStreamLogs,
  parseSseChunk,
  updateExecutionStatusInLogs,
  type LogLevelFilter,
} from '../../core/execution-log-stream';
import type { ExecutionStatus, WorkflowLogEntry } from '../../core/types';
import { apiFetch, getAuthToken } from '../../lib/api';

interface LatestExecutionSummary {
  id: string;
  status: ExecutionStatus;
  trigger_type?: string;
  duration_ms?: number | null;
}

interface WorkflowLogsTabProps {
  workflowId: string;
  onSelectNode?: (nodeId: string) => void;
  onOpenExecution?: (executionId: string) => void;
  onExecutionStatusChange?: (status: {
    executionId: string;
    status: ExecutionStatus;
  }) => void;
}

type StreamConnectionState = 'connecting' | 'live' | 'reconnecting' | 'disconnected';

function formatLogTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function StatusIcon({ status }: { status: ExecutionStatus }) {
  if (status === 'succeeded') {
    return <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />;
  }
  if (status === 'failed' || status === 'timed_out') {
    return <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 shrink-0" />;
  }
  if (status === 'running' || status === 'queued') {
    return <Loader2 className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#60A5FA] animate-spin shrink-0" />;
  }
  if (status === 'waiting') {
    return <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />;
  }
  return <PauseCircle className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />;
}

function statusTextClass(status: ExecutionStatus): string {
  switch (status) {
    case 'succeeded':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'failed':
    case 'timed_out':
      return 'text-rose-700 dark:text-rose-400';
    case 'running':
    case 'queued':
      return 'text-[#2563EB] dark:text-[#60A5FA]';
    case 'waiting':
      return 'text-amber-700 dark:text-amber-400';
    default:
      return 'text-slate-600 dark:text-slate-400';
  }
}

export function WorkflowLogsTab({
  workflowId,
  onSelectNode,
  onOpenExecution,
  onExecutionStatusChange,
}: WorkflowLogsTabProps) {
  const [logs, setLogs] = useState<WorkflowLogEntry[]>([]);
  const [latestExecution, setLatestExecution] = useState<LatestExecutionSummary | null>(null);
  const [connectionState, setConnectionState] = useState<StreamConnectionState>('connecting');
  const [levelFilter, setLevelFilter] = useState<LogLevelFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [clearedBeforeIso, setClearedBeforeIso] = useState<string | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const onExecutionStatusChangeRef = useRef(onExecutionStatusChange);
  onExecutionStatusChangeRef.current = onExecutionStatusChange;

  useEffect(() => {
    setLogs([]);
    setLatestExecution(null);
    setClearedBeforeIso(null);
    setConnectionState('connecting');

    let cancelled = false;
    let activeController: AbortController | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    const handleParsedEvent = (eventName: string, rawData: string) => {
      if (cancelled) return;
      try {
        const parsed = JSON.parse(rawData) as Record<string, unknown>;
        if (eventName === 'snapshot') {
          const snapshotLogs = Array.isArray(parsed.logs)
            ? (parsed.logs as WorkflowLogEntry[])
            : [];
          setLogs((prev) => mergeStreamLogs(prev, snapshotLogs, 300));
          if (parsed.latestExecution) {
            setLatestExecution(parsed.latestExecution as LatestExecutionSummary);
          }
        } else if (eventName === 'log') {
          const entry = parsed as unknown as WorkflowLogEntry;
          setLogs((prev) => mergeStreamLogs(prev, [entry], 300));
          setLatestExecution((prev) => ({
            id: entry.execution_id,
            status: entry.execution_status,
            trigger_type: entry.trigger_type ?? prev?.trigger_type,
            duration_ms: prev?.id === entry.execution_id ? prev.duration_ms : null,
          }));
        } else if (eventName === 'status') {
          const statusPayload = parsed as {
            executionId: string;
            status: ExecutionStatus;
            triggerType?: string;
            durationMs?: number | null;
          };
          setLogs((prev) =>
            updateExecutionStatusInLogs(prev, statusPayload.executionId, statusPayload.status)
          );
          setLatestExecution({
            id: statusPayload.executionId,
            status: statusPayload.status,
            trigger_type: statusPayload.triggerType,
            duration_ms: statusPayload.durationMs ?? null,
          });
          onExecutionStatusChangeRef.current?.({
            executionId: statusPayload.executionId,
            status: statusPayload.status,
          });
        }
      } catch {
        // Ignore malformed frame
      }
    };

    const connectStream = async () => {
      if (cancelled) return;
      activeController = new AbortController();
      setConnectionState(attempt === 0 ? 'connecting' : 'reconnecting');

      try {
        const headers = new Headers();
        const token = getAuthToken();
        if (token) {
          headers.set('Authorization', `Bearer ${token}`);
        }
        headers.set('Accept', 'text/event-stream');

        const resp = await fetch(`/api/workflows/${workflowId}/logs/stream`, {
          method: 'GET',
          headers,
          credentials: 'include',
          signal: activeController.signal,
        });

        if (!resp.ok || !resp.body) {
          // Fallback snapshot fetch before retry
          try {
            const snap = await apiFetch<{
              logs: WorkflowLogEntry[];
              latestExecution: LatestExecutionSummary | null;
            }>(`/api/workflows/${workflowId}/logs`);
            if (!cancelled) {
              setLogs((prev) => mergeStreamLogs(prev, snap.logs || [], 300));
              setLatestExecution(snap.latestExecution || null);
            }
          } catch {
            // ignore
          }
          throw new Error(`Stream returned ${resp.status}`);
        }

        if (cancelled) return;
        attempt = 0;
        setConnectionState('live');

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (!cancelled) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const { events, remainder } = parseSseChunk(buffer);
          buffer = remainder;
          for (const ev of events) {
            handleParsedEvent(ev.event, ev.data);
          }
        }

        if (!cancelled) {
          attempt += 1;
          setConnectionState('reconnecting');
          reconnectTimer = window.setTimeout(connectStream, Math.min(1000 * attempt, 5000));
        }
      } catch {
        if (cancelled || activeController?.signal.aborted) return;
        attempt += 1;
        setConnectionState(attempt > 3 ? 'disconnected' : 'reconnecting');
        reconnectTimer = window.setTimeout(connectStream, Math.min(1000 * attempt, 5000));
      }
    };

    connectStream();

    return () => {
      cancelled = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      activeController?.abort();
    };
  }, [workflowId]);

  const visibleBaseLogs = useMemo(() => {
    if (!clearedBeforeIso) return logs;
    return logs.filter((entry) => entry.created_at > clearedBeforeIso);
  }, [logs, clearedBeforeIso]);

  const levelCounts = useMemo(() => countLogsByLevel(visibleBaseLogs), [visibleBaseLogs]);

  const filteredLogs = useMemo(
    () =>
      filterWorkflowLogs(visibleBaseLogs, {
        level: levelFilter,
        query: searchQuery,
      }),
    [visibleBaseLogs, levelFilter, searchQuery]
  );

  useEffect(() => {
    if (!autoScroll || !scrollContainerRef.current) return;
    scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
  }, [filteredLogs.length, autoScroll]);

  const handleClearView = useCallback(() => {
    setClearedBeforeIso(new Date().toISOString());
  }, []);

  return (
    <div className="flex flex-col h-full min-h-0" data-testid="workflow-logs-tab">
      {/* Logs Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 mb-2 border-b border-slate-200 dark:border-slate-800 shrink-0">
        <div className="flex flex-wrap items-center gap-3">
          {/* Stream Status Indicator */}
          <div
            data-testid="logs-stream-status"
            className="inline-flex items-center gap-1.5 text-xs font-medium"
          >
            <span
              className={`w-2 h-2 rounded-sm ${
                connectionState === 'live'
                  ? 'bg-emerald-500 animate-pulse'
                  : connectionState === 'disconnected'
                    ? 'bg-rose-500'
                    : 'bg-amber-500 animate-pulse'
              }`}
            />
            <Radio className="w-3.5 h-3.5 text-slate-400" />
            <span
              className={
                connectionState === 'live'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : connectionState === 'disconnected'
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-amber-600 dark:text-amber-400'
              }
            >
              {connectionState === 'live'
                ? 'Live stream'
                : connectionState === 'connecting'
                  ? 'Connecting stream...'
                  : connectionState === 'reconnecting'
                    ? 'Reconnecting...'
                    : 'Stream paused'}
            </span>
          </div>

          {/* Latest Execution Status Indicator */}
          {latestExecution && (
            <div
              data-testid="logs-latest-execution-status"
              className="inline-flex items-center gap-1.5 text-xs border-l border-slate-200 dark:border-slate-700 pl-3"
            >
              <StatusIcon status={latestExecution.status} />
              <span className="text-slate-500 dark:text-slate-400">Latest run:</span>
              <span className={`font-semibold capitalize ${statusTextClass(latestExecution.status)}`}>
                {latestExecution.status}
              </span>
              {latestExecution.duration_ms !== null && latestExecution.duration_ms !== undefined && (
                <span className="text-slate-400 tabular-nums">· {latestExecution.duration_ms}ms</span>
              )}
              {onOpenExecution && (
                <button
                  type="button"
                  onClick={() => onOpenExecution(latestExecution.id)}
                  className="inline-flex items-center gap-1 text-[#2563EB] dark:text-[#60A5FA] hover:underline ml-1"
                  title="Inspect latest execution"
                >
                  <span className="font-mono text-[11px]">{latestExecution.id.slice(0, 8)}</span>
                  <ExternalLink className="w-3 h-3" />
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Level Filter Segmented Buttons */}
          <div
            role="group"
            aria-label="Filter logs by level"
            className="inline-flex items-center rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#111827] p-0.5"
          >
            {(['all', 'info', 'warn', 'error'] as const).map((lvl) => (
              <button
                key={lvl}
                type="button"
                data-testid={`logs-level-${lvl}`}
                onClick={() => setLevelFilter(lvl)}
                className={`px-1.5 py-0.5 text-[11px] font-medium rounded uppercase tracking-wide transition-colors tabular-nums ${
                  levelFilter === lvl
                    ? 'bg-white dark:bg-[#222E40] text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                {lvl} ({levelCounts[lvl]})
              </button>
            ))}
          </div>

          {/* Search input */}
          <div className="relative">
            <Search className="w-3 h-3 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter logs..."
              aria-label="Filter execution logs"
              className="w-28 sm:w-36 pl-6 pr-2 py-1 text-[11px] rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] focus:outline-none focus:border-[#2563EB]"
            />
          </div>

          <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
              className="rounded border-slate-300 dark:border-slate-600"
            />
            <span>Auto-scroll</span>
          </label>

          {clearedBeforeIso ? (
            <button
              type="button"
              onClick={() => setClearedBeforeIso(null)}
              className="px-2 py-1 text-[11px] font-medium rounded-md border border-slate-200 dark:border-slate-700 text-[#2563EB] dark:text-[#60A5FA] hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Show history
            </button>
          ) : (
            <button
              type="button"
              onClick={handleClearView}
              disabled={visibleBaseLogs.length === 0}
              title="Clear current log view"
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] rounded-md border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
            >
              <Trash2 className="w-3 h-3" />
              <span>Clear</span>
            </button>
          )}
        </div>
      </div>

      {/* Stream Log Lines */}
      <div
        ref={scrollContainerRef}
        className="flex-1 min-h-0 overflow-y-auto space-y-1 font-mono text-[11px] pr-1"
      >
        {filteredLogs.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center py-6 font-sans text-xs text-slate-500 dark:text-slate-400">
            <p>
              {visibleBaseLogs.length === 0
                ? 'No execution stream logs yet. Click "Test Workflow" or trigger a webhook to watch live execution events.'
                : 'No logs match the selected log level or filter.'}
            </p>
          </div>
        ) : (
          filteredLogs.map((ev) => {
            const levelClass =
              ev.severity === 'error'
                ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800/70'
                : ev.severity === 'warn'
                  ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/70'
                  : 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800/70';

            return (
              <div
                key={ev.id}
                data-testid="workflow-log-row"
                className="flex flex-wrap sm:flex-nowrap items-start gap-2 px-2 py-1 rounded hover:bg-slate-50 dark:hover:bg-slate-800/60 border border-transparent hover:border-slate-200/70 dark:hover:border-slate-700/70"
              >
                {/* Timestamp */}
                <span
                  title={ev.created_at}
                  className="text-slate-400 dark:text-slate-500 shrink-0 tabular-nums select-all"
                >
                  {formatLogTimestamp(ev.created_at)}
                </span>

                {/* Log Level */}
                <span
                  className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded border text-[10px] font-semibold uppercase tracking-wider shrink-0 ${levelClass}`}
                >
                  {ev.severity === 'error' ? (
                    <AlertCircle className="w-2.5 h-2.5" />
                  ) : ev.severity === 'warn' ? (
                    <AlertTriangle className="w-2.5 h-2.5" />
                  ) : (
                    <Info className="w-2.5 h-2.5" />
                  )}
                  {ev.severity}
                </span>

                {/* Execution Status Indicator */}
                <span
                  className={`inline-flex items-center gap-1 shrink-0 font-sans text-[11px] font-medium capitalize ${statusTextClass(
                    ev.execution_status
                  )}`}
                  title={`Execution ${ev.execution_id} (${ev.execution_status})`}
                >
                  <StatusIcon status={ev.execution_status} />
                  <span>{ev.execution_status}</span>
                </span>

                {/* Node ID / Event Type */}
                {ev.node_id && (
                  <button
                    type="button"
                    onClick={() => onSelectNode?.(ev.node_id!)}
                    className="text-[10px] px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:text-[#2563EB] shrink-0"
                    title="Focus node in editor"
                  >
                    {ev.node_id}
                  </button>
                )}

                {/* Message */}
                <span
                  className={`flex-1 min-w-[200px] break-words ${
                    ev.severity === 'error'
                      ? 'text-rose-700 dark:text-rose-300'
                      : ev.severity === 'warn'
                        ? 'text-amber-700 dark:text-amber-300'
                        : 'text-slate-800 dark:text-slate-200'
                  }`}
                >
                  {ev.message}
                </span>

                <span className="text-[10px] text-slate-400 dark:text-slate-500 shrink-0 hidden md:inline">
                  {ev.event_type}
                </span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
