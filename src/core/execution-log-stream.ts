import type { ExecutionStatus, WorkflowLogEntry } from './types';

export type LogLevelFilter = 'all' | 'info' | 'warn' | 'error';

export function mergeStreamLogs(
  existing: WorkflowLogEntry[],
  incoming: WorkflowLogEntry[],
  maxItems = 300
): WorkflowLogEntry[] {
  const byId = new Map<string, WorkflowLogEntry>();
  for (const item of existing) {
    byId.set(item.id, item);
  }
  for (const item of incoming) {
    byId.set(item.id, item);
  }

  const sorted = [...byId.values()].sort((a, b) => {
    const timeDiff = Date.parse(a.created_at) - Date.parse(b.created_at);
    if (!Number.isNaN(timeDiff) && timeDiff !== 0) return timeDiff;
    return a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
  });

  if (sorted.length <= maxItems) return sorted;
  return sorted.slice(sorted.length - maxItems);
}

export function updateExecutionStatusInLogs(
  logs: WorkflowLogEntry[],
  executionId: string,
  nextStatus: ExecutionStatus
): WorkflowLogEntry[] {
  let changed = false;
  const next = logs.map((entry) => {
    if (entry.execution_id !== executionId || entry.execution_status === nextStatus) {
      return entry;
    }
    changed = true;
    return {
      ...entry,
      execution_status: nextStatus,
    };
  });
  return changed ? next : logs;
}

export function filterWorkflowLogs(
  logs: WorkflowLogEntry[],
  options: {
    level?: LogLevelFilter;
    query?: string;
    executionId?: string;
  } = {}
): WorkflowLogEntry[] {
  const level = options.level || 'all';
  const q = (options.query || '').trim().toLowerCase();
  const execFilter = options.executionId?.trim();

  return logs.filter((entry) => {
    if (level !== 'all' && entry.severity !== level) return false;
    if (execFilter && entry.execution_id !== execFilter) return false;
    if (!q) return true;
    return (
      entry.message.toLowerCase().includes(q) ||
      entry.event_type.toLowerCase().includes(q) ||
      entry.severity.toLowerCase().includes(q) ||
      entry.execution_status.toLowerCase().includes(q) ||
      entry.execution_id.toLowerCase().includes(q) ||
      (entry.node_id ? entry.node_id.toLowerCase().includes(q) : false)
    );
  });
}

export function countLogsByLevel(logs: WorkflowLogEntry[]): Record<'all' | 'info' | 'warn' | 'error', number> {
  const counts = {
    all: logs.length,
    info: 0,
    warn: 0,
    error: 0,
  };
  for (const entry of logs) {
    if (entry.severity === 'error') counts.error++;
    else if (entry.severity === 'warn') counts.warn++;
    else counts.info++;
  }
  return counts;
}

export interface ParsedSseEvent {
  event: string;
  data: string;
}

export function parseSseChunk(buffer: string): {
  events: ParsedSseEvent[];
  remainder: string;
} {
  const normalized = buffer.replace(/\r\n/g, '\n');
  const frames = normalized.split('\n\n');
  const remainder = frames.pop() ?? '';
  const events: ParsedSseEvent[] = [];

  for (const frame of frames) {
    if (!frame.trim()) continue;
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of frame.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim() || 'message';
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length > 0) {
      events.push({
        event: eventName,
        data: dataLines.join('\n'),
      });
    }
  }

  return { events, remainder };
}
