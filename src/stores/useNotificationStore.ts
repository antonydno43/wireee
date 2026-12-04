import { create } from 'zustand';
import { apiFetch } from '../lib/api';

/**
 * IN-APP NOTIFICATION CENTER (Feature F07)
 *
 * Workspace-scoped notifications (execution failures, approval gates, member
 * joins, connection errors, shares, system notices). The AppShell bell and any
 * future toast bridges share this store so unread state stays consistent.
 */

export type InAppNotificationType =
  | 'execution_failed'
  | 'execution_succeeded'
  | 'gate_pending'
  | 'member_joined'
  | 'member_join'
  | 'connection_error'
  | 'share_created'
  | 'system';

export interface InAppNotification {
  id: string;
  type: InAppNotificationType | string;
  title: string;
  body: string;
  link: string;
  read_at: string | null;
  created_at: string;
}

interface NotificationState {
  notifications: InAppNotification[];
  unreadCount: number;
  loaded: boolean;
  loading: boolean;
  fetchNotifications: () => Promise<void>;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
}

export const useNotificationStore = create<NotificationState>((set, get) => ({
  notifications: [],
  unreadCount: 0,
  loaded: false,
  loading: false,

  fetchNotifications: async () => {
    if (get().loading) return;
    set({ loading: true });
    try {
      const data = await apiFetch<{ notifications: InAppNotification[]; unread_count: number }>(
        '/api/in-app-notifications?limit=30&unread_only=0'
      );
      set({
        notifications: Array.isArray(data.notifications) ? data.notifications : [],
        unreadCount: Number(data.unread_count) || 0,
        loaded: true,
      });
    } catch {
      // Polling must never crash the shell — keep the previous snapshot.
    } finally {
      set({ loading: false });
    }
  },

  markRead: async (id) => {
    const { notifications, unreadCount } = get();
    const target = notifications.find((n) => n.id === id);
    if (!target || target.read_at) return;
    // Optimistic: flip locally, reconcile on the next poll if the call fails.
    set({
      notifications: notifications.map((n) =>
        n.id === id ? { ...n, read_at: new Date().toISOString() } : n
      ),
      unreadCount: Math.max(0, unreadCount - 1),
    });
    try {
      await apiFetch(`/api/in-app-notifications/${encodeURIComponent(id)}/read`, {
        method: 'POST',
      });
    } catch {
      // Non-blocking: next poll re-syncs read state from the server.
    }
  },

  markAllRead: async () => {
    const { notifications, unreadCount } = get();
    if (unreadCount === 0) return;
    const nowIso = new Date().toISOString();
    set({
      notifications: notifications.map((n) => (n.read_at ? n : { ...n, read_at: nowIso })),
      unreadCount: 0,
    });
    try {
      await apiFetch('/api/in-app-notifications/read-all', { method: 'POST' });
    } catch {
      // Non-blocking: next poll re-syncs read state from the server.
    }
  },
}));
