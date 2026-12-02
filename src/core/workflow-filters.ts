import type { WorkflowRecord, WorkflowStatus } from './types';

export const SUGGESTED_WORKFLOW_TAGS = [
  'Marketing',
  'Data Sync',
  'Notifications',
  'Control Flow',
  'APIs & Webhooks',
  'Scheduling',
  'Operations',
  'Billing',
] as const;

export function normalizeWorkflowTags(input: unknown): string[] {
  let raw: unknown[] = [];
  if (Array.isArray(input)) {
    raw = input;
  } else if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) raw = parsed;
      } catch {
        raw = [];
      }
    } else if (trimmed.length > 0) {
      raw = trimmed.split(',');
    }
  }

  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const clean = item.trim().slice(0, 32);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
    if (result.length >= 10) break;
  }
  return result;
}

export function getAllWorkflowTags(workflows: WorkflowRecord[]): string[] {
  const seen = new Map<string, string>();
  for (const wf of workflows) {
    for (const tag of wf.tags || []) {
      const clean = tag.trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (!seen.has(lower)) {
        seen.set(lower, clean);
      }
    }
  }
  return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
}

export interface WorkflowFilterOptions {
  query: string;
  status: 'all' | WorkflowStatus;
  tag: string;
  folderId: string;
  onlyFavorites: boolean;
  sortBy: 'updated' | 'name';
}

export function filterAndSortWorkflows(
  workflows: WorkflowRecord[],
  options: WorkflowFilterOptions
): WorkflowRecord[] {
  const q = options.query.trim().toLowerCase();
  const targetTag = options.tag.trim().toLowerCase();

  return workflows
    .filter((w) => {
      if (options.status === 'all') {
        if (w.status === 'archived') return false;
      } else if (w.status !== options.status) {
        return false;
      }

      if (options.folderId !== 'all' && w.folder_id !== options.folderId) {
        return false;
      }

      if (options.onlyFavorites && !w.is_favorite) {
        return false;
      }

      const tags = w.tags || [];
      if (targetTag && targetTag !== 'all') {
        if (!tags.some((t) => t.toLowerCase() === targetTag)) {
          return false;
        }
      }

      if (q) {
        const matchesName = w.name.toLowerCase().includes(q);
        const matchesDesc = (w.description || '').toLowerCase().includes(q);
        const matchesStatus = w.status.toLowerCase().includes(q);
        const matchesTag = tags.some((t) => t.toLowerCase().includes(q));
        if (!matchesName && !matchesDesc && !matchesStatus && !matchesTag) {
          return false;
        }
      }

      return true;
    })
    .sort((a, b) =>
      options.sortBy === 'name'
        ? a.name.localeCompare(b.name)
        : Date.parse(b.updated_at) - Date.parse(a.updated_at)
    );
}
