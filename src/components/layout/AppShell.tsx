import React, { useState } from 'react';
import {
  Activity,
  Clock,
  Compass,
  CreditCard,
  GitBranch,
  LayoutDashboard,
  LayoutTemplate,
  LogOut,
  Menu,
  Moon,
  Plug,
  Plus,
  Settings,
  Sun,
  Workflow,
  X,
} from 'lucide-react';
import { BRAND_CONFIG } from '../../config/brand';
import { useRouter } from '../../lib/router';
import { useAppStore } from '../../stores/useAppStore';
import { GlobalSearchBar } from './GlobalSearchBar';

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
  { path: '/billing', label: 'Billing', icon: CreditCard },
  { path: '/settings', label: 'Settings', icon: Settings },
];

export function AppShell({ title, action, children }: AppShellProps) {
  const { pathname, navigate } = useRouter();
  const { user, theme, toggleTheme, logout, startTour } = useAppStore();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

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
          className="flex items-center gap-2.5 px-3 py-2 w-full text-left rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#2563EB] text-white shrink-0">
            <GitBranch className="w-4 h-4" />
          </span>
          <span className="font-display text-base font-bold tracking-tight text-[#202A3B] dark:text-[#F3F4F6] whitespace-nowrap">
            {BRAND_CONFIG.name}
          </span>
        </button>

        <div className="mt-4 px-3 py-2 rounded-lg bg-slate-100/80 dark:bg-[#222E40] border border-slate-200/80 dark:border-slate-700/70">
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
                className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 dark:bg-blue-950/60 text-[#2563EB] dark:text-[#60A5FA]'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      <div className="border-t border-slate-200 dark:border-slate-800 pt-4 px-2 space-y-2">
        <button
          type="button"
          onClick={() => {
            setMobileMenuOpen(false);
            startTour(0);
          }}
          className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-[#2563EB] hover:text-[#2563EB] dark:hover:text-[#60A5FA] transition-colors whitespace-nowrap"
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
            className="flex-1 flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            {theme === 'dark' ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>
          <button
            type="button"
            onClick={handleLogout}
            aria-label="Sign out"
            className="flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50 dark:hover:text-rose-400 whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#F5F7FB] dark:bg-[#111827] text-[#202A3B] dark:text-[#F3F4F6]">
      {/* Desktop Sidebar */}
      <aside
        data-tour="nav-sidebar"
        className="hidden lg:flex w-64 shrink-0 flex-col border-r border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434]/95 backdrop-blur-md"
      >
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/50"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[85vw] bg-white dark:bg-[#1B2434] h-full shadow-xl">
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
        <header className="relative z-30 h-16 shrink-0 border-b border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-[#1B2434]/85 backdrop-blur-md px-4 sm:px-6 flex items-center justify-between gap-2.5 sm:gap-4">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1 sm:flex-initial">
            <button
              type="button"
              data-tour="mobile-menu-btn"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 shrink-0"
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
            <button
              type="button"
              data-testid="nav-theme-toggle"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              aria-pressed={theme === 'dark'}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40] text-slate-600 dark:text-slate-300 hover:border-[#2563EB] hover:text-[#2563EB] dark:hover:text-[#60A5FA] transition-colors shrink-0"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
            </button>
            {action || (
              <button
                type="button"
                onClick={() => navigate('/workflows?new=1')}
                aria-label="New Workflow"
                className="inline-flex items-center gap-1.5 px-3 sm:px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" />
                <span className="hidden sm:inline">New Workflow</span>
                <span className="sm:hidden">New</span>
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
}
