import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Clock,
  Command,
  CornerDownLeft,
  CreditCard,
  LayoutDashboard,
  LayoutTemplate,
  Moon,
  Plug,
  Plus,
  Search,
  Settings,
  Sun,
  Workflow,
  X,
} from 'lucide-react';
import {
  filterCommandItems,
  GLOBAL_NAVIGATION_COMMANDS,
  type CommandPaletteItem,
} from '../../core/command-palette';
import { apiFetch } from '../../lib/api';
import { useRouter } from '../../lib/router';
import { useAppStore } from '../../stores/useAppStore';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
}

interface SearchWorkflowResult {
  id: string;
  name: string;
  status: string;
}

function renderItemIcon(item: CommandPaletteItem, theme: 'light' | 'dark') {
  if (item.category === 'Workflows') {
    return <Workflow className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />;
  }
  switch (item.id) {
    case 'nav-dashboard':
      return <LayoutDashboard className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />;
    case 'nav-workflows':
      return <Workflow className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />;
    case 'nav-executions':
      return <Activity className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />;
    case 'nav-templates':
      return <LayoutTemplate className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />;
    case 'nav-connections':
      return <Plug className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />;
    case 'nav-schedules':
      return <Clock className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />;
    case 'nav-billing':
      return <CreditCard className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />;
    case 'nav-settings':
      return <Settings className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />;
    case 'action-new-workflow':
      return <Plus className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />;
    case 'action-toggle-theme':
      return theme === 'dark' ? (
        <Sun className="w-4 h-4 text-amber-400 shrink-0" />
      ) : (
        <Moon className="w-4 h-4 text-slate-500 shrink-0" />
      );
    default:
      return <Command className="w-4 h-4 text-slate-400 shrink-0" />;
  }
}

export function CommandPalette({ open, onClose }: CommandPaletteProps) {
  const { pathname, navigate } = useRouter();
  const { theme, toggleTheme } = useAppStore();
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [workflowItems, setWorkflowItems] = useState<CommandPaletteItem[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setActiveIndex(0);
      return;
    }
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 10);
    return () => window.clearTimeout(timer);
  }, [open]);

  // Fetch matching workflows in workspace for quick jumping
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiFetch<{ workflows: SearchWorkflowResult[] }>(
          `/api/search?q=${encodeURIComponent(query.trim())}`
        );
        if (cancelled) return;
        const mapped: CommandPaletteItem[] = (res.workflows || []).slice(0, 6).map((wf) => ({
          id: `wf-${wf.id}`,
          label: wf.name,
          description: `Open workflow editor · ${wf.status}`,
          category: 'Workflows',
          path: `/workflows/${wf.id}/editor`,
          keywords: [wf.status, 'editor'],
        }));
        setWorkflowItems(mapped);
      } catch {
        if (!cancelled) setWorkflowItems([]);
      }
    }, query.trim() ? 120 : 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  const filteredItems = useMemo(() => {
    const base = filterCommandItems(GLOBAL_NAVIGATION_COMMANDS, query);
    return [...base, ...workflowItems];
  }, [query, workflowItems]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, filteredItems.length]);

  const executeItem = (item: CommandPaletteItem) => {
    onClose();
    if (item.actionId === 'toggle_theme') {
      toggleTheme();
      return;
    }
    if (item.path) {
      navigate(item.path);
    }
  };

  if (!open) return null;

  const grouped: Array<{ category: CommandPaletteItem['category']; items: CommandPaletteItem[] }> = (
    ['Pages', 'Actions', 'Workflows'] as const
  )
    .map((category) => ({
      category,
      items: filteredItems.filter((item) => item.category === category),
    }))
    .filter((group) => group.items.length > 0);

  let runningIndex = -1;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Global Command Palette"
      data-testid="command-palette"
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 bg-slate-950/50 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] shadow-2xl overflow-hidden">
        {/* Search Input Header */}
        <div className="flex items-center gap-2.5 px-3.5 py-3 border-b border-slate-200 dark:border-slate-800">
          <Search className="w-4 h-4 text-slate-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            data-testid="command-palette-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (filteredItems.length > 0) {
                  setActiveIndex((prev) => (prev + 1) % filteredItems.length);
                }
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (filteredItems.length > 0) {
                  setActiveIndex((prev) =>
                    prev <= 0 ? filteredItems.length - 1 : prev - 1
                  );
                }
              } else if (e.key === 'Enter' && filteredItems.length > 0) {
                e.preventDefault();
                const chosen = filteredItems[activeIndex] || filteredItems[0];
                if (chosen) executeItem(chosen);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder="Jump to page, workflow, or action..."
            aria-label="Command palette search"
            className="flex-1 bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Command List */}
        <div className="max-h-[55vh] overflow-y-auto p-2 space-y-3">
          {grouped.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
              No matching pages, workflows, or actions found for &ldquo;{query}&rdquo;.
            </div>
          ) : (
            grouped.map((group) => (
              <div key={group.category}>
                <p className="px-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  {group.category}
                </p>
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    runningIndex += 1;
                    const idx = runningIndex;
                    const selected = idx === activeIndex;
                    const isCurrent = Boolean(item.path && pathname === item.path);

                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`command-item-${item.id}`}
                        onMouseEnter={() => setActiveIndex(idx)}
                        onClick={() => executeItem(item)}
                        className={`w-full flex items-center justify-between gap-3 px-2.5 py-2 rounded-lg text-left transition-colors ${
                          selected
                            ? 'bg-blue-50 dark:bg-blue-950/60 text-[#2563EB] dark:text-[#60A5FA]'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {renderItemIcon(item, theme)}
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                              {item.label}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                              {item.description}
                            </p>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {isCurrent && (
                            <span className="text-[10px] font-medium uppercase tracking-wide text-emerald-600 dark:text-emerald-400">
                              Current
                            </span>
                          )}
                          {item.shortcut && (
                            <kbd className="px-1.5 py-0.5 text-[10px] font-mono rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#111827] text-slate-500 dark:text-slate-400">
                              {item.shortcut}
                            </kbd>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer Hints */}
        <div className="px-3.5 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#151C2A] flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <kbd className="px-1 py-0.5 font-mono rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434]">
                ↑↓
              </kbd>
              navigate
            </span>
            <span className="inline-flex items-center gap-1">
              <CornerDownLeft className="w-3 h-3" />
              select
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="px-1 py-0.5 font-mono rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434]">
                esc
              </kbd>
              close
            </span>
          </div>
          <span className="hidden sm:inline font-mono">⌘K / Ctrl+K</span>
        </div>
      </div>
    </div>
  );
}
