import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCheck,
  CheckCircle2,
  Clock,
  Info,
  Share2,
  UserPlus,
  XCircle,
} from 'lucide-react';
import { useRouter } from '../../lib/router';
import { useAppStore } from '../../stores/useAppStore';
import {
  useNotificationStore,
  type InAppNotification,
} from '../../stores/useNotificationStore';

/**
 * IN-APP NOTIFICATION CENTER (Feature F07)
 *
 * Bell button for the AppShell topbar with an unread-count badge and a
 * dropdown panel listing the latest workspace notifications. Polls every
 * 30 seconds while the user is signed in; clicking a row marks it read and
 * navigates to its deep link.
 */

function notificationVisual(type: string): {
  Icon: typeof Info;
  className: string;
} {
  switch (type) {
    case 'execution_failed':
      return { Icon: XCircle, className: 'text-rose-500 dark:text-rose-400' };
    case 'execution_succeeded':
      return { Icon: CheckCircle2, className: 'text-emerald-500 dark:text-emerald-400' };
    case 'gate_pending':
      return { Icon: Clock, className: 'text-amber-500 dark:text-amber-400' };
    case 'member_joined':
    case 'member_join':
      return { Icon: UserPlus, className: 'text-violet-500 dark:text-violet-400' };
    case 'connection_error':
      return { Icon: AlertTriangle, className: 'text-rose-500 dark:text-rose-400' };
    case 'share_created':
      return { Icon: Share2, className: 'text-teal-500 dark:text-teal-400' };
    default:
      return { Icon: Info, className: 'text-slate-400 dark:text-slate-500' };
  }
}

function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const seconds = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}

export function NotificationCenter() {
  const { user } = useAppStore();
  const { navigate } = useRouter();
  const { notifications, unreadCount, loaded, loading, fetchNotifications, markRead, markAllRead } =
    useNotificationStore();
  const [open, setOpen] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // Fetch on mount + poll every 30s while the user is logged in.
  useEffect(() => {
    if (!user) return;
    void fetchNotifications();
    const interval = window.setInterval(() => {
      void fetchNotifications();
    }, 30_000);
    return () => window.clearInterval(interval);
  }, [user, fetchNotifications]);

  // Close when clicking outside the bell/panel.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const handleToggle = () => {
    const next = !open;
    setOpen(next);
    if (next) void fetchNotifications();
  };

  const handleNotificationClick = (notification: InAppNotification) => {
    if (!notification.read_at) {
      void markRead(notification.id);
    }
    setOpen(false);
    if (notification.link) {
      // Links arrive as hash routes ('#/executions/<id>') — strip the hash.
      const target = notification.link.replace(/^#/, '');
      if (target.startsWith('/')) {
        navigate(target);
      }
    }
  };

  const handleMarkAllRead = async () => {
    if (unreadCount === 0) return;
    setMarkingAll(true);
    try {
      await markAllRead();
    } finally {
      setMarkingAll(false);
    }
  };

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        data-testid="notification-bell"
        onClick={handleToggle}
        aria-label={
          unreadCount > 0
            ? `Notifications (${unreadCount} unread)`
            : 'Notifications'
        }
        aria-haspopup="true"
        aria-expanded={open}
        title="Notifications"
        className="relative p-2 rounded-lg border fs-border fs-chip text-slate-600 dark:text-slate-300 hover:border-accent hover:text-accent transition-colors"
      >
        <Bell className="w-4 h-4" />
        {unreadCount > 0 && (
          <span
            data-testid="notification-unread-badge"
            aria-hidden="true"
            className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-white text-[10px] font-semibold leading-none flex items-center justify-center shadow-sm"
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Notifications"
          className="absolute right-0 top-full mt-2 w-[calc(100vw-2rem)] max-w-sm rounded-xl fs-panel shadow-xl z-50 overflow-hidden flex flex-col max-h-[70vh]"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2 px-4 py-3 border-b fs-border shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                Notifications
              </h2>
              {unreadCount > 0 && (
                <span className="inline-flex items-center justify-center min-w-5 h-5 px-1.5 rounded-full bg-accent-soft text-accent text-[10px] font-semibold tabular-nums">
                  {unreadCount} new
                </span>
              )}
            </div>
            <button
              type="button"
              data-testid="notification-mark-all-read"
              onClick={handleMarkAllRead}
              disabled={markingAll || unreadCount === 0}
              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 disabled:hover:bg-transparent whitespace-nowrap"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              <span>{markingAll ? 'Marking...' : 'Mark all read'}</span>
            </button>
          </div>

          {/* List */}
          <div className="overflow-y-auto flex-1">
            {!loaded && loading ? (
              <div className="px-4 py-10 text-center text-xs text-slate-500 dark:text-slate-400">
                Loading notifications...
              </div>
            ) : notifications.length === 0 ? (
              <div className="px-4 py-10 text-center">
                <Bell className="w-6 h-6 mx-auto mb-2 text-slate-300 dark:text-slate-600" />
                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                  You&rsquo;re all caught up
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Execution failures, approval gates, and connection alerts land here.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {notifications.map((n) => {
                  const { Icon, className } = notificationVisual(n.type);
                  const unread = !n.read_at;
                  return (
                    <li key={n.id}>
                      <button
                        type="button"
                        data-testid={`notification-row-${n.id}`}
                        onClick={() => handleNotificationClick(n)}
                        className={`w-full flex items-start gap-3 px-4 py-3 text-left transition-colors ${
                          unread
                            ? 'bg-accent-soft/50 hover:bg-accent-soft'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                        }`}
                      >
                        <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${className}`} />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-2">
                            <p
                              className={`text-sm truncate ${
                                unread
                                  ? 'font-semibold text-slate-900 dark:text-slate-100'
                                  : 'font-medium text-slate-700 dark:text-slate-300'
                              }`}
                            >
                              {n.title}
                            </p>
                            <span className="text-[11px] text-slate-400 dark:text-slate-500 tabular-nums shrink-0 mt-0.5">
                              {formatRelativeTime(n.created_at)}
                            </span>
                          </div>
                          {n.body && (
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 leading-relaxed break-words">
                              {n.body}
                            </p>
                          )}
                          {unread && (
                            <span className="inline-block mt-1.5 w-1.5 h-1.5 rounded-full bg-accent" aria-label="Unread" />
                          )}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
