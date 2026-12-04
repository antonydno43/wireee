import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Clock,
  Compass,
  CreditCard,
  Database,
  GitBranch,
  LayoutDashboard,
  LayoutTemplate,
  LogOut,
  Menu,
  Moon,
  Plug,
  Plus,
  Play,
  Settings,
  Sun,
  Workflow,
  X,
} from 'lucide-react';
import { BRAND_CONFIG } from '../../config/brand';
import { apiFetch } from '../../lib/api';
import { useRouter } from '../../lib/router';
import { useAppStore } from '../../stores/useAppStore';
import { GlobalSearchBar } from './GlobalSearchBar';
import { NotificationCenter } from './NotificationCenter';

interface AppShellProps {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}

const NAV_ITEMS = [
  { path: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { path: '/workflows', label: 'Workflows', icon: Workflow },
  { path: '/executions', label: 'Executions', icon: Activity },
  { path: '/templates', label: 'Templates', icon: LayoutTemplate },
  { path: '/connections', label: 'Connections', icon: Plug },
  { path: '/schedules', label: 'Schedules', icon: Clock },
  { path: '/data-store', label: 'Data Store', icon: Database },
  { path: '/billing', label: 'Billing', icon: CreditCard },
  { path: '/settings', label: 'Settings', icon: Settings },
];

export function AppShell({ title, action, children }: AppShellProps) {
  const { pathname, navigate } = useRouter();
  const { user, theme, toggleTheme, logout, startTour, addToast } = useAppStore();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [workspacePaused, setWorkspacePaused] = useState(false);
  const [resumingWorkspace, setResumingWorkspace] = useState(false);

  // F15 — workspace maintenance mode state for the pause banner.
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    apiFetch<{ workspace: { paused?: boolean } }>('/api/workspace')
      .then((res) => {
        if (!cancelled) setWorkspacePaused(Boolean(res.workspace?.paused));
      })
      .catch(() => {
        // Workspace settings are optional — never block the shell on failure.
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  const handleResumeWorkspace = async () => {
    const previous = workspacePaused;
    setWorkspacePaused(false); // optimistic
    setResumingWorkspace(true);
    try {
      await apiFetch('/api/workspace/pause', {
        method: 'POST',
        body: JSON.stringify({ paused: false }),
      });
      addToast({
        type: 'success',
        title: 'Workspace resumed',
        message: 'Schedules and webhooks are active again.',
      });
    } catch (err) {
      setWorkspacePaused(previous);
      addToast({
        type: 'error',
        title: 'Could not resume workspace',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setResumingWorkspace(false);
    }
  };

  const handleNav = (path: string) => {
    setMobileMenuOpen(false);
    navigate(path);
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login', true);
  };

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between py-5 px-3">
      <div>
        <button
          type="button"
          onClick={() => handleNav('/dashboard')}
          className="flex items-center gap-2.5 px-3 py-2 w-full text-left rounded-lg hover:bg-accent-soft transition-colors"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-white shrink-0">
            <GitBranch className="w-4 h-4" />
          </span>
          <span className="font-display text-base font-bold tracking-tight text-ink whitespace-nowrap">
            {BRAND_CONFIG.name}
          </span>
        </button>

        <div className="mt-4 fs-inset px-3 py-2 rounded-lg">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Personal Workspace</p>
          <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate mt-0.5">
            {user?.workspace?.name || 'My Workspace'}
          </p>
        </div>

        <nav aria-label="Primary Navigation" className="mt-5 flex flex-col gap-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active =
              pathname === item.path ||
              (item.path !== '/dashboard' && pathname.startsWith(item.path + '/'));
            const tourId =
              item.path === '/workflows'
                ? 'nav-workflows'
                : item.path === '/connections'
                  ? 'nav-connections'
                  : undefined;
            return (
              <button
                key={item.path}
                type="button"
                data-tour={tourId}
                onClick={() => handleNav(item.path)}
                aria-current={active ? 'page' : undefined}
                className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all whitespace-nowrap ${
                  active
                    ? 'bg-accent-soft border border-accent-soft-border text-accent-ink shadow-[var(--raise-sm)]'
                    : 'border border-transparent text-slate-600 dark:text-slate-300 hover:bg-accent-soft hover:text-ink dark:hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      <div className="border-t fs-border pt-4 px-2 space-y-2">
        <button
          type="button"
          onClick={() => {
            setMobileMenuOpen(false);
            startTour(0);
          }}
          className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg border fs-border text-slate-700 dark:text-slate-200 hover:border-accent hover:text-accent transition-colors whitespace-nowrap"
        >
          <Compass className="w-3.5 h-3.5 shrink-0" />
          <span>Getting Started Tour</span>
        </button>
        <div className="px-2 py-1">
          <p className="text-xs font-medium text-slate-900 dark:text-slate-100 truncate">
            {user?.full_name}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 truncate">{user?.email}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="sidebar-theme-toggle"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            aria-pressed={theme === 'dark'}
            className="flex-1 flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded-lg border fs-border text-slate-700 dark:text-slate-200 hover:bg-accent-soft transition-colors whitespace-nowrap"
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>
          <button
            type="button"
            onClick={handleLogout}
            aria-label="Sign out"
            className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border fs-border text-slate-700 dark:text-slate-200 hover:bg-rose-50 hover:border-rose-300 hover:text-rose-600 dark:hover:bg-rose-950/50 dark:hover:text-rose-400 transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex fs-canvas text-ink">
      {/* Desktop Sidebar */}
      <aside
        data-tour="nav-sidebar"
        className="hidden lg:flex w-64 shrink-0 flex-col fs-bar !border-b-0 border-r"
        style={{ borderRight: '1px solid var(--glass-border)' }}
      >
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-sm"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside
            className="relative z-10 w-72 max-w-[85vw] h-full shadow-2xl"
            style={{
              background: 'var(--raised-bg-strong)',
              borderRight: '1px solid var(--glass-border)',
            }}
          >
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close navigation menu"
              className="absolute top-4 right-4 p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="relative z-30 fs-bar h-16 shrink-0 px-4 sm:px-6 flex items-center justify-between gap-2.5 sm:gap-4">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1 sm:flex-initial">
            <button
              type="button"
              data-tour="mobile-menu-btn"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 rounded-lg border fs-border text-slate-600 dark:text-slate-300 shrink-0"
            >
              <Menu className="w-4 h-4" />
            </button>
            <h1 className="font-display text-base sm:text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100 truncate">
              {title}
            </h1>
          </div>

          <div className="hidden sm:flex flex-1 max-w-md mx-2">
            <GlobalSearchBar />
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
            <div className="sm:hidden">
              <GlobalSearchBar />
            </div>
            <NotificationCenter />
            <button
              type="button"
              data-testid="nav-theme-toggle"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              aria-pressed={theme === 'dark'}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="p-2 rounded-lg border fs-border fs-chip text-slate-600 dark:text-slate-300 hover:border-accent hover:text-accent transition-colors shrink-0"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
            </button>
            {action || (
              <button
                type="button"
                onClick={() => navigate('/workflows?new=1')}
                aria-label="New Workflow"
                className="inline-flex items-center gap-1.5 px-3 sm:px-4 py-2 rounded-lg bg-accent hover:bg-accent-deep text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" />
                <span className="hidden sm:inline">New Workflow</span>
                <span className="sm:hidden">New</span>
              </button>
            )}
          </div>
        </header>

        {/* F15 — maintenance mode banner */}
        {workspacePaused && (
          <div
            role="status"
            data-testid="workspace-paused-banner"
            className="border-b border-amber-200 dark:border-amber-900/70 bg-amber-50 dark:bg-amber-950/40"
          >
            <div className="max-w-[1440px] mx-auto w-full px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-center sm:justify-between gap-2">
              <p className="flex items-center gap-2 text-sm font-medium text-amber-800 dark:text-amber-200">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Maintenance mode — schedules and webhooks are paused</span>
              </p>
              <button
                type="button"
                onClick={handleResumeWorkspace}
                disabled={resumingWorkspace}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-medium whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                <span>{resumingWorkspace ? 'Resuming...' : 'Resume'}</span>
              </button>
            </div>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
}
