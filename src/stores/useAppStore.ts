import { create } from 'zustand';
import {
  applyDocumentTheme,
  getNextTheme,
  persistTheme,
  readStoredTheme,
  type ThemeMode,
} from '../core/theme';
import type { UserProfile } from '../core/types';
import { apiFetch, setAuthToken } from '../lib/api';
import { getSupabaseBrowserClient } from '../lib/supabase-browser';

export interface ToastItem {
  id: string;
  type: 'success' | 'error' | 'info';
  title: string;
  message?: string;
}

export interface ProviderStatus {
  supabase: { configured: boolean; hasServiceRole: boolean };
  supabaseAuth: { configured: boolean; signUpEmailsViaSupabase: boolean };
  postgres: { configured: boolean };
  resend: { configured: boolean; fromEmail: string | null };
  razorpay: { configured: boolean; webhookConfigured: boolean };
  googleOAuth: { configured: boolean };
  microsoftOAuth: { configured: boolean };
  slackOAuth: { configured: boolean };
  encryptionKey: { configured: boolean };
  cronSecret: { configured: boolean };
}

interface AppState {
  user: UserProfile | null;
  authChecked: boolean;
  providers: ProviderStatus | null;
  theme: ThemeMode;
  toasts: ToastItem[];
  tourOpen: boolean;
  tourStepIndex: number;
  tourSessionDismissed: boolean;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  fetchMe: () => Promise<void>;
  setUser: (user: UserProfile | null) => void;
  logout: () => Promise<void>;
  addToast: (toast: Omit<ToastItem, 'id'>) => void;
  removeToast: (id: string) => void;
  startTour: (stepIndex?: number) => void;
  setTourStep: (stepIndex: number) => void;
  closeTour: (markCompleted?: boolean) => Promise<void>;
}

const initialTheme = readStoredTheme();
applyDocumentTheme(initialTheme);

export const useAppStore = create<AppState>((set, get) => ({
  user: null,
  authChecked: false,
  providers: null,
  theme: initialTheme,
  toasts: [],
  tourOpen: false,
  tourStepIndex: 0,
  tourSessionDismissed: false,

  setTheme: (theme) => {
    applyDocumentTheme(theme);
    persistTheme(theme);
    set({ theme });
  },

  toggleTheme: () => {
    const next = getNextTheme(get().theme);
    applyDocumentTheme(next);
    persistTheme(next);
    set({ theme: next });
  },

  fetchMe: async () => {
    try {
      // In Supabase Auth mode, attach the current access token as bearer so
      // the API can resolve (and auto-provision) the linked app identity.
      const sb = getSupabaseBrowserClient();
      if (sb) {
        const { data } = await sb.auth.getSession();
        if (data.session?.access_token) {
          setAuthToken(data.session.access_token);
        }
      }
      const data = await apiFetch<{ user: UserProfile; providers: ProviderStatus }>('/api/auth/me');
      set({ user: data.user, providers: data.providers, authChecked: true });
    } catch {
      set({ user: null, authChecked: true });
    }
  },

  setUser: (user) => set({ user, authChecked: true, tourSessionDismissed: false }),

  logout: async () => {
    try {
      const sb = getSupabaseBrowserClient();
      if (sb) await sb.auth.signOut();
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // best effort — always clear local state
    } finally {
      setAuthToken(null);
      set({ user: null, tourOpen: false, tourStepIndex: 0, tourSessionDismissed: false });
    }
  },

  addToast: (toast) => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    set((s) => ({ toasts: [...s.toasts, { ...toast, id }] }));
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 4500);
  },

  removeToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  startTour: (stepIndex = 0) => {
    set({ tourOpen: true, tourStepIndex: Math.max(0, stepIndex), tourSessionDismissed: false });
  },

  setTourStep: (stepIndex) => {
    set({ tourStepIndex: Math.max(0, stepIndex) });
  },

  closeTour: async (markCompleted = true) => {
    set({ tourOpen: false, tourSessionDismissed: true });
    const currentUser = get().user;
    if (markCompleted && currentUser) {
      set({
        user: {
          ...currentUser,
          workspace: {
            ...currentUser.workspace,
            guided_tour_completed: true,
          },
        },
      });
      try {
        await apiFetch('/api/account', {
          method: 'PATCH',
          body: JSON.stringify({ guided_tour_completed: true }),
        });
      } catch {
        // Non-blocking: local session state already reflects dismissal
      }
    }
  },
}));
