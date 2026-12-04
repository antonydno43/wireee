export type CommandCategory = 'Pages' | 'Actions' | 'Workflows';

export interface CommandPaletteItem {
  id: string;
  label: string;
  description: string;
  category: CommandCategory;
  path?: string;
  actionId?: 'toggle_theme' | 'start_tour';
  keywords?: string[];
  shortcut?: string;
}

export const GLOBAL_NAVIGATION_COMMANDS: CommandPaletteItem[] = [
  {
    id: 'nav-dashboard',
    label: 'Dashboard',
    description: 'Overview metrics, recent runs, and 7-day reliability chart',
    category: 'Pages',
    path: '/dashboard',
    keywords: ['home', 'overview', 'stats', 'analytics'],
    shortcut: 'G D',
  },
  {
    id: 'nav-workflows',
    label: 'Workflows',
    description: 'Browse, search, filter, and manage automation workflows',
    category: 'Pages',
    path: '/workflows',
    keywords: ['flows', 'automations', 'pipelines'],
    shortcut: 'G W',
  },
  {
    id: 'nav-executions',
    label: 'Executions',
    description: 'Inspect run history, statuses, and execution logs',
    category: 'Pages',
    path: '/executions',
    keywords: ['runs', 'history', 'logs', 'jobs'],
    shortcut: 'G E',
  },
  {
    id: 'nav-templates',
    label: 'Templates',
    description: 'Start from prebuilt workflow blueprints and dry-runs',
    category: 'Pages',
    path: '/templates',
    keywords: ['blueprints', 'examples', 'starter'],
    shortcut: 'G T',
  },
  {
    id: 'nav-connections',
    label: 'Connections',
    description: 'Manage encrypted API keys, OAuth credentials, and webhooks',
    category: 'Pages',
    path: '/connections',
    keywords: ['credentials', 'vault', 'oauth', 'secrets', 'integrations'],
    shortcut: 'G C',
  },
  {
    id: 'nav-schedules',
    label: 'Schedules',
    description: 'Configure recurring cron triggers and dispatch intervals',
    category: 'Pages',
    path: '/schedules',
    keywords: ['cron', 'timers', 'recurring'],
    shortcut: 'G S',
  },
  {
    id: 'nav-billing',
    label: 'Billing',
    description: 'View monthly execution usage and workspace subscription plan',
    category: 'Pages',
    path: '/billing',
    keywords: ['plan', 'usage', 'subscription', 'quota'],
    shortcut: 'G B',
  },
  {
    id: 'nav-settings',
    label: 'Settings',
    description: 'Workspace profile, timezone, API keys, and notifications',
    category: 'Pages',
    path: '/settings',
    keywords: ['preferences', 'account', 'api keys', 'timezone'],
  },
  {
    id: 'action-new-workflow',
    label: 'Create New Workflow',
    description: 'Open workflow builder with a fresh manual trigger canvas',
    category: 'Actions',
    path: '/workflows?new=1',
    keywords: ['create', 'add', 'build', 'new flow'],
  },
  {
    id: 'action-toggle-theme',
    label: 'Toggle Color Theme',
    description: 'Switch between light and dark interface appearance',
    category: 'Actions',
    actionId: 'toggle_theme',
    keywords: ['dark', 'light', 'mode', 'appearance'],
  },
  {
    id: 'action-go-data-store',
    label: 'Go to Data Store',
    description: 'Browse saved data tables and appended workflow rows',
    category: 'Actions',
    path: '/data-store',
    keywords: ['data', 'store', 'rows', 'tables', 'database', 'storage'],
  },
  {
    id: 'action-go-trash',
    label: 'Go to Trash',
    description: 'Restore or permanently delete soft-deleted workflows',
    category: 'Actions',
    path: '/workflows?view=trash',
    keywords: ['trash', 'deleted', 'bin', 'restore', 'purge', 'recycle'],
  },
];

export const NAVIGATION_CHORD_MAP: Record<string, string> = {
  d: '/dashboard',
  w: '/workflows',
  e: '/executions',
  t: '/templates',
  c: '/connections',
  s: '/schedules',
  b: '/billing',
};

export function matchNavigationChord(firstKey: string, secondKey: string): string | null {
  if (firstKey.toLowerCase() !== 'g') return null;
  const target = NAVIGATION_CHORD_MAP[secondKey.toLowerCase()];
  return target ?? null;
}

export function filterCommandItems(
  items: CommandPaletteItem[],
  rawQuery: string
): CommandPaletteItem[] {
  const tokens = rawQuery
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  if (tokens.length === 0) return items;

  return items.filter((item) => {
    const haystack = [
      item.label,
      item.description,
      item.category,
      item.path || '',
      ...(item.keywords || []),
    ]
      .join(' ')
      .toLowerCase();

    return tokens.every((tok) => haystack.includes(tok));
  });
}

export function shouldIgnoreShortcutTarget(
  target: { tagName?: string; isContentEditable?: boolean } | null
): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName || '').toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}
