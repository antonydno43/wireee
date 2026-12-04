import { useCallback, useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

interface NotificationPref {
  notification_type: string;
  enabled: boolean;
}

interface NotificationDelivery {
  id: string;
  notification_type: string;
  recipient_email: string;
  subject: string;
  status: string;
  error_message: string | null;
  created_at: string;
}

const NOTIFICATION_LABELS: Record<string, { title: string; desc: string }> = {
  execution_failed: {
    title: 'Workflow Execution Failed',
    desc: 'Send an alert email via Resend when a published or scheduled execution fails.',
  },
  execution_succeeded: {
    title: 'Workflow Execution Succeeded',
    desc: 'Send a confirmation summary email after every successful workflow run.',
  },
  integration_auth_expired: {
    title: 'Integration Auth Expired',
    desc: 'Notify when an OAuth2 token or API credential fails validation.',
  },
  usage_limit_reached: {
    title: 'Plan Usage Thresholds',
    desc: 'Notify when monthly execution quota approaches or reaches plan limits.',
  },
  billing_status_changed: {
    title: 'Billing & Account Security',
    desc: 'Password reset instructions and subscription status updates.',
  },
};

export function SettingsNotificationsTab() {
  const { providers, addToast } = useAppStore();
  const [prefs, setPrefs] = useState<NotificationPref[]>([]);
  const [deliveries, setDeliveries] = useState<NotificationDelivery[]>([]);

  const loadNotifications = useCallback(async () => {
    try {
      const res = await apiFetch<{
        preferences: NotificationPref[];
        deliveries: NotificationDelivery[];
      }>('/api/notifications');
      setPrefs(res.preferences);
      setDeliveries(res.deliveries);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load notification settings',
        message: err instanceof Error ? err.message : '',
      });
    }
  }, [addToast]);

  useEffect(() => {
    loadNotifications();
  }, [loadNotifications]);

  const toggleNotificationPref = async (notificationType: string, nextVal: boolean) => {
    try {
      await apiFetch('/api/notifications/preferences', {
        method: 'PATCH',
        body: JSON.stringify({ notification_type: notificationType, enabled: nextVal }),
      });
      setPrefs((prev) =>
        prev.map((p) =>
          p.notification_type === notificationType ? { ...p, enabled: nextVal } : p
        )
      );
      addToast({ type: 'success', title: 'Notification preference updated' });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Update failed',
        message: err instanceof Error ? err.message : '',
      });
    }
  };

  return (
    <div className="space-y-6">
      {!providers?.resend.configured && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 text-xs text-amber-900 dark:text-amber-200">
          <span className="font-semibold">Resend Configuration Required:</span> Set{' '}
          <code className="font-mono">RESEND_API_KEY</code> and{' '}
          <code className="font-mono">RESEND_FROM_EMAIL</code> on the server to send email alerts.
        </div>
      )}

      <div className="rounded-xl fs-panel divide-y divide-slate-100 dark:divide-slate-800">
        <div className="px-5 py-4 flex items-center gap-2 border-b fs-border">
          <Bell className="w-4 h-4 text-accent" />
          <h2 className="font-display text-base font-semibold">Email Notification Preferences</h2>
        </div>
        {prefs.length === 0 ? (
          <p className="p-6 text-xs text-slate-500">Loading notification preferences...</p>
        ) : (
          prefs.map((p) => {
            const meta = NOTIFICATION_LABELS[p.notification_type] || {
              title: p.notification_type,
              desc: '',
            };
            return (
              <div
                key={p.notification_type}
                className="p-4 flex items-center justify-between gap-4"
              >
                <div>
                  <p className="text-sm font-medium">{meta.title}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{meta.desc}</p>
                </div>
                <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={p.enabled}
                    onChange={(e) =>
                      toggleNotificationPref(p.notification_type, e.target.checked)
                    }
                  />
                  <span>{p.enabled ? 'Enabled' : 'Muted'}</span>
                </label>
              </div>
            );
          })
        )}
      </div>

      <div className="rounded-xl fs-panel overflow-x-auto">
        <div className="px-5 py-3 border-b fs-border">
          <h3 className="font-display text-sm font-semibold">Recent Notification Deliveries</h3>
        </div>
        {deliveries.length === 0 ? (
          <p className="p-6 text-xs text-slate-500">No notification deliveries logged yet.</p>
        ) : (
          <table className="w-full text-left border-collapse text-xs min-w-[560px]">
            <thead>
              <tr className="border-b fs-border text-slate-500">
                <th className="py-2.5 px-4">Type</th>
                <th className="py-2.5 px-4">Subject</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {deliveries.map((d) => (
                <tr key={d.id}>
                  <td className="py-2.5 px-4 font-mono">{d.notification_type}</td>
                  <td className="py-2.5 px-4">{d.subject}</td>
                  <td className="py-2.5 px-4">{d.status}</td>
                  <td className="py-2.5 px-4 tabular-nums">
                    {new Date(d.created_at).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
