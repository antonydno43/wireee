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
import { DataStorePage } from './features/datastore/DataStorePage';
import { ShareViewPage } from './features/share/ShareViewPage';
import { GateDecisionPage } from './features/gates/GateDecisionPage';
import { getSupabaseBrowserClient } from './lib/supabase-browser';
import { setAuthToken } from './lib/api';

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

  // Supabase Auth mode: keep the bearer token in sync with session refreshes.
  useEffect(() => {
    const sb = getSupabaseBrowserClient();
    if (!sb) return;
    const { data } = sb.auth.onAuthStateChange((event, session) => {
      if (session?.access_token) {
        setAuthToken(session.access_token);
      } else if (event === 'SIGNED_OUT') {
        setAuthToken(null);
      }
    });
    return () => data.subscription.unsubscribe();
  }, []);

  const isPublicSharePage = pathname.startsWith('/share/');
  const isPublicGatePage = pathname.startsWith('/gate/');
  const isPublicPage = isPublicSharePage || isPublicGatePage;

  const isAuthPage =
    pathname === '/' ||
    pathname === '/login' ||
    pathname === '/signup' ||
    pathname === '/forgot-password' ||
    pathname === '/reset-password';

  useEffect(() => {
    if (!authChecked) return;
    if (isPublicPage) return;
    if (!user && !isAuthPage) {
      navigate('/login', true);
    } else if (user && isAuthPage) {
      navigate('/dashboard', true);
    }
  }, [authChecked, user, isAuthPage, isPublicPage, pathname, navigate]);

  const renderPage = () => {
    if (isPublicSharePage) {
      return <ShareViewPage shareToken={pathname.slice('/share/'.length)} />;
    }

    if (isPublicGatePage) {
      const [token, ...rest] = pathname.slice('/gate/'.length).split('/');
      void rest;
      return <GateDecisionPage rawToken={token} />;
    }

    if (!authChecked) {
      return (
        <div className="min-h-screen flex items-center justify-center fs-canvas text-slate-600 dark:text-slate-300 text-sm">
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
    if (pathname === '/data-store') return <DataStorePage />;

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
