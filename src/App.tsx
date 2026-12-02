/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { RouterProvider, useRouter } from './lib/router';
import { useAppStore } from './stores/useAppStore';
import { ToastContainer } from './components/ui/ToastContainer';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { GuidedTourOverlay } from './components/tour/GuidedTourOverlay';
import { CommandPalette } from './components/layout/CommandPalette';
import { useGlobalShortcuts } from './hooks/useGlobalShortcuts';
import { AuthPages } from './components/auth/AuthPages';
import { DashboardPage } from './features/dashboard/DashboardPage';
import { WorkflowsPage } from './features/workflows/WorkflowsPage';
import { WorkflowEditorPage } from './features/editor/WorkflowEditorPage';
import { ExecutionsPage } from './features/executions/ExecutionsPage';
import { ExecutionDetailPage } from './features/executions/ExecutionDetailPage';
import { TemplatesPage } from './features/templates/TemplatesPage';
import { ConnectionsPage } from './features/connections/ConnectionsPage';
import { SchedulesPage } from './features/schedules/SchedulesPage';
import { BillingPage } from './features/billing/BillingPage';
import { SettingsPage } from './features/settings/SettingsPage';

function AppRoutes() {
  const { pathname, navigate } = useRouter();
  const { user, authChecked, fetchMe } = useAppStore();
  const [paletteOpen, setPaletteOpen] = useState(false);

  const togglePalette = useCallback(() => {
    setPaletteOpen((prev) => !prev);
  }, []);

  const closePalette = useCallback(() => {
    setPaletteOpen(false);
  }, []);

  useGlobalShortcuts({
    enabled: Boolean(user),
    paletteOpen,
    onTogglePalette: togglePalette,
    onClosePalette: closePalette,
    onNavigate: navigate,
  });

  useEffect(() => {
    fetchMe();
  }, [fetchMe]);

  const isAuthPage =
    pathname === '/' ||
    pathname === '/login' ||
    pathname === '/signup' ||
    pathname === '/forgot-password' ||
    pathname === '/reset-password';

  useEffect(() => {
    if (!authChecked) return;
    if (!user && !isAuthPage) {
      navigate('/login', true);
    } else if (user && isAuthPage) {
      navigate('/dashboard', true);
    }
  }, [authChecked, user, isAuthPage, pathname, navigate]);

  const renderPage = () => {
    if (!authChecked) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-[#F5F7FB] dark:bg-[#111827] text-slate-600 dark:text-slate-300 text-sm">
          Loading Flow Studio...
        </div>
      );
    }

    if (!user) {
      if (pathname === '/signup') return <AuthPages mode="signup" />;
      if (pathname === '/forgot-password') return <AuthPages mode="forgot" />;
      if (pathname === '/reset-password') return <AuthPages mode="reset" />;
      return <AuthPages mode="login" />;
    }

    const editorMatch = pathname.match(/^\/workflows\/([^/]+)\/editor$/);
    if (editorMatch) {
      return <WorkflowEditorPage workflowId={editorMatch[1]} />;
    }

    const execDetailMatch = pathname.match(/^\/executions\/([^/]+)$/);
    if (execDetailMatch) {
      return <ExecutionDetailPage executionId={execDetailMatch[1]} />;
    }

    if (pathname === '/workflows') return <WorkflowsPage />;
    if (pathname === '/executions') return <ExecutionsPage />;
    if (pathname === '/templates') return <TemplatesPage />;
    if (pathname === '/connections') return <ConnectionsPage />;
    if (pathname === '/schedules') return <SchedulesPage />;
    if (pathname === '/billing') return <BillingPage />;
    if (pathname === '/settings') return <SettingsPage />;

    return <DashboardPage />;
  };

  return (
    <>
      {renderPage()}
      {user && <CommandPalette open={paletteOpen} onClose={closePalette} />}
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <RouterProvider>
        <ErrorBoundary>
          <AppRoutes />
          <GuidedTourOverlay />
          <ToastContainer />
        </ErrorBoundary>
      </RouterProvider>
    </ErrorBoundary>
  );
}
