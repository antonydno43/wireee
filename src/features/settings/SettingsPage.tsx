import { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  CheckCircle2,
  Copy,
  Database,
  Download,
  FolderOpen,
  KeyRound,
  Plus,
  Trash2,
  Upload,
  User,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useRouter } from '../../lib/router';
import { useAppStore } from '../../stores/useAppStore';
import { AppShell } from '../../components/layout/AppShell';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';

type TabId = 'account' | 'notifications' | 'apikeys' | 'files' | 'system';

interface ApiKeyItem {
  id: string;
  name: string;
  key_prefix: string;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

interface WorkspaceFileItem {
  id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}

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

export function SettingsPage() {
  const { navigate } = useRouter();
  const { user, providers, fetchMe, logout, addToast } = useAppStore();
  const [tab, setTab] = useState<TabId>('account');

  // Account & Workspace form
  const [fullName, setFullName] = useState(user?.full_name || '');
  const [workspaceName, setWorkspaceName] = useState(user?.workspace?.name || '');
  const [timezone, setTimezone] = useState(user?.workspace?.timezone || 'Asia/Kolkata');
  const [retentionDays, setRetentionDays] = useState(user?.workspace?.default_retention_days || 30);
  const [savingProfile, setSavingProfile] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);

  // Notifications
  const [prefs, setPrefs] = useState<NotificationPref[]>([]);
  const [deliveries, setDeliveries] = useState<NotificationDelivery[]>([]);

  // API Keys
  const [apiKeys, setApiKeys] = useState<ApiKeyItem[]>([]);
  const [newKeyName, setNewKeyName] = useState('');
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ApiKeyItem | null>(null);

  // Files
  const [files, setFiles] = useState<WorkspaceFileItem[]>([]);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    if (user) {
      setFullName(user.full_name);
      setWorkspaceName(user.workspace.name);
      setTimezone(user.workspace.timezone || 'Asia/Kolkata');
      setRetentionDays(user.workspace.default_retention_days || 30);
    }
  }, [user]);

  const loadNotifications = useCallback(async () => {
    const res = await apiFetch<{
      preferences: NotificationPref[];
      deliveries: NotificationDelivery[];
    }>('/api/notifications');
    setPrefs(res.preferences);
    setDeliveries(res.deliveries);
  }, []);

  const loadApiKeys = useCallback(async () => {
    const res = await apiFetch<{ apiKeys: ApiKeyItem[] }>('/api/api-keys');
    setApiKeys(res.apiKeys);
  }, []);

  const loadFiles = useCallback(async () => {
    const res = await apiFetch<{ files: WorkspaceFileItem[] }>('/api/files');
    setFiles(res.files);
  }, []);

  useEffect(() => {
    if (tab === 'notifications') loadNotifications();
    if (tab === 'apikeys') loadApiKeys();
    if (tab === 'files') loadFiles();
  }, [tab, loadNotifications, loadApiKeys, loadFiles]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      await apiFetch('/api/account', {
        method: 'PATCH',
        body: JSON.stringify({
          full_name: fullName.trim(),
          workspace_name: workspaceName.trim(),
          timezone,
          default_retention_days: Number(retentionDays),
        }),
      });
      await fetchMe();
      addToast({ type: 'success', title: 'Account & workspace settings saved' });
    } catch (err) {
      addToast({ type: 'error', title: 'Update failed', message: err instanceof Error ? err.message : '' });
    } finally {
      setSavingProfile(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPassword(true);
    try {
      await apiFetch('/api/account', {
        method: 'PATCH',
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      });
      setCurrentPassword('');
      setNewPassword('');
      addToast({ type: 'success', title: 'Password updated' });
    } catch (err) {
      addToast({ type: 'error', title: 'Password change failed', message: err instanceof Error ? err.message : '' });
    } finally {
      setSavingPassword(false);
    }
  };

  const handleDeleteAccount = async () => {
    await apiFetch('/api/account', { method: 'DELETE' });
    await logout();
    navigate('/login', true);
  };

  const toggleNotificationPref = async (notificationType: string, nextVal: boolean) => {
    await apiFetch('/api/notifications/preferences', {
      method: 'PATCH',
      body: JSON.stringify({ notification_type: notificationType, enabled: nextVal }),
    });
    setPrefs((prev) =>
      prev.map((p) => (p.notification_type === notificationType ? { ...p, enabled: nextVal } : p))
    );
    addToast({ type: 'success', title: 'Notification preference updated' });
  };

  const handleCreateApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeyName.trim()) return;
    const res = await apiFetch<{ plainKey: string }>('/api/api-keys', {
      method: 'POST',
      body: JSON.stringify({ name: newKeyName.trim() }),
    });
    setRevealedKey(res.plainKey);
    setNewKeyName('');
    loadApiKeys();
  };

  const handleRevokeApiKey = async () => {
    if (!revokeTarget) return;
    await apiFetch(`/api/api-keys/${revokeTarget.id}`, { method: 'DELETE' });
    setRevokeTarget(null);
    addToast({ type: 'success', title: 'API key revoked' });
    loadApiKeys();
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const buf = await file.arrayBuffer();
      await fetch('/api/files/upload', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'x-file-name': file.name,
        },
        body: buf,
      });
      addToast({ type: 'success', title: `Uploaded ${file.name}` });
      loadFiles();
    } catch (err) {
      addToast({ type: 'error', title: 'Upload failed', message: err instanceof Error ? err.message : '' });
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleDeleteFile = async (id: string) => {
    await apiFetch(`/api/files/${id}`, { method: 'DELETE' });
    addToast({ type: 'success', title: 'File deleted' });
    loadFiles();
  };

  const tabs: Array<{ id: TabId; label: string; icon: typeof User }> = [
    { id: 'account', label: 'Account & Workspace', icon: User },
    { id: 'notifications', label: 'Notifications', icon: Bell },
    { id: 'apikeys', label: 'API Keys', icon: KeyRound },
    { id: 'files', label: 'Workspace Files', icon: FolderOpen },
    { id: 'system', label: 'Environment & Migrations', icon: Database },
  ];

  return (
    <AppShell title="Workspace Settings">
      <div className="space-y-6">
        {/* Tabs */}
        <div className="flex flex-wrap gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#2563EB] text-white'
                    : 'bg-white dark:bg-[#1B2434] border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-[#2563EB]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* Account & Workspace */}
        {tab === 'account' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <form
              onSubmit={handleSaveProfile}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] p-6 space-y-4"
            >
              <h2 className="font-display text-base font-semibold">Profile & Personal Workspace</h2>
              <div>
                <label htmlFor="acc-name" className="block text-xs font-medium mb-1">
                  Full Name
                </label>
                <input
                  id="acc-name"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
                />
              </div>
              <div>
                <label htmlFor="ws-name" className="block text-xs font-medium mb-1">
                  Workspace Name
                </label>
                <input
                  id="ws-name"
                  required
                  value={workspaceName}
                  onChange={(e) => setWorkspaceName(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ws-tz" className="block text-xs font-medium mb-1">
                    Default Timezone
                  </label>
                  <input
                    id="ws-tz"
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
                  />
                </div>
                <div>
                  <label htmlFor="ws-ret" className="block text-xs font-medium mb-1">
                    Log Retention (Days)
                  </label>
                  <input
                    id="ws-ret"
                    type="number"
                    min={1}
                    max={365}
                    value={retentionDays}
                    onChange={(e) => setRetentionDays(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40] tabular-nums"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={savingProfile}
                className="px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white text-sm font-medium"
              >
                {savingProfile ? 'Saving...' : 'Save Workspace Settings'}
              </button>
            </form>

            <div className="space-y-6">
              <form
                onSubmit={handlePasswordChange}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] p-6 space-y-4"
              >
                <h2 className="font-display text-base font-semibold">Update Password</h2>
                <div>
                  <label htmlFor="cur-pass" className="block text-xs font-medium mb-1">
                    Current Password
                  </label>
                  <input
                    id="cur-pass"
                    type="password"
                    required
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
                  />
                </div>
                <div>
                  <label htmlFor="new-pass" className="block text-xs font-medium mb-1">
                    New Password (min 8 chars)
                  </label>
                  <input
                    id="new-pass"
                    type="password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={savingPassword}
                  className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-[#2563EB] text-sm font-medium"
                >
                  {savingPassword ? 'Updating...' : 'Change Password'}
                </button>
              </form>

              <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/60 dark:bg-rose-950/20 p-5 flex items-center justify-between gap-4">
                <div>
                  <h3 className="text-sm font-semibold text-rose-800 dark:text-rose-300">
                    Delete Account & Workspace
                  </h3>
                  <p className="text-xs text-rose-700/80 dark:text-rose-400 mt-0.5">
                    Permanently deletes your workflows, encrypted connections, schedules, and execution history.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDeleteAccountOpen(true)}
                  className="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  Delete Account
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Notifications */}
        {tab === 'notifications' && (
          <div className="space-y-6">
            {!providers?.resend.configured && (
              <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 text-xs text-amber-900 dark:text-amber-200">
                <span className="font-semibold">Resend Configuration Required:</span> Set{' '}
                <code className="font-mono">RESEND_API_KEY</code> and{' '}
                <code className="font-mono">RESEND_FROM_EMAIL</code> on the server to send email alerts.
              </div>
            )}

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] divide-y divide-slate-100 dark:divide-slate-800">
              {prefs.map((p) => {
                const meta = NOTIFICATION_LABELS[p.notification_type] || {
                  title: p.notification_type,
                  desc: '',
                };
                return (
                  <div key={p.notification_type} className="p-4 flex items-center justify-between gap-4">
                    <div>
                      <p className="text-sm font-medium">{meta.title}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{meta.desc}</p>
                    </div>
                    <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
                      <input
                        type="checkbox"
                        checked={p.enabled}
                        onChange={(e) => toggleNotificationPref(p.notification_type, e.target.checked)}
                      />
                      <span>{p.enabled ? 'Enabled' : 'Muted'}</span>
                    </label>
                  </div>
                );
              })}
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] overflow-x-auto">
              <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800">
                <h3 className="font-display text-sm font-semibold">Recent Notification Deliveries</h3>
              </div>
              {deliveries.length === 0 ? (
                <p className="p-6 text-xs text-slate-500">No notification deliveries logged yet.</p>
              ) : (
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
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
        )}

        {/* API Keys */}
        {tab === 'apikeys' && (
          <div className="space-y-5">
            <form
              onSubmit={handleCreateApiKey}
              className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] p-5 flex flex-col sm:flex-row gap-3 items-end"
            >
              <div className="flex-1 w-full">
                <label htmlFor="api-key-name" className="block text-xs font-medium mb-1">
                  New Personal API Key Name
                </label>
                <input
                  id="api-key-name"
                  required
                  value={newKeyName}
                  onChange={(e) => setNewKeyName(e.target.value)}
                  placeholder="CLI Automation Token"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
                />
              </div>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white text-sm font-medium whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                <span>Generate API Key</span>
              </button>
            </form>

            {revealedKey && (
              <div className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold text-emerald-800 dark:text-emerald-300">
                    Copy your API key now — it will not be shown again
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(revealedKey);
                      addToast({ type: 'info', title: 'API key copied' });
                    }}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-800 dark:text-emerald-300 hover:underline"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy Key</span>
                  </button>
                </div>
                <code className="block font-mono text-xs bg-white/80 dark:bg-slate-900 p-2 rounded border border-emerald-200 dark:border-emerald-900 break-all">
                  {revealedKey}
                </code>
              </div>
            )}

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] overflow-x-auto">
              {apiKeys.length === 0 ? (
                <p className="p-8 text-center text-xs text-slate-500">
                  No workspace API keys generated yet.
                </p>
              ) : (
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                      <th className="py-3 px-4">Name</th>
                      <th className="py-3 px-4">Prefix</th>
                      <th className="py-3 px-4">Last Used</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {apiKeys.map((k) => (
                      <tr key={k.id}>
                        <td className="py-3 px-4 font-medium">{k.name}</td>
                        <td className="py-3 px-4 font-mono text-xs">{k.key_prefix}</td>
                        <td className="py-3 px-4 text-xs text-slate-500 tabular-nums">
                          {k.last_used_at ? new Date(k.last_used_at).toLocaleString() : 'Never'}
                        </td>
                        <td className="py-3 px-4 text-xs">
                          {k.revoked_at ? (
                            <span className="text-rose-500">Revoked</span>
                          ) : (
                            <span className="text-emerald-600 dark:text-emerald-400">Active</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {!k.revoked_at && (
                            <button
                              type="button"
                              onClick={() => setRevokeTarget(k)}
                              className="text-xs font-medium text-rose-600 hover:underline"
                            >
                              Revoke
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* Workspace Files */}
        {tab === 'files' && (
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] p-5 flex items-center justify-between gap-4">
              <div>
                <h2 className="font-display text-sm font-semibold">Workspace Storage Files</h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Private files scoped strictly to your workspace (<code className="font-mono">{user?.workspace?.id}</code>).
                </p>
              </div>
              <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap">
                <Upload className="w-3.5 h-3.5" />
                <span>{uploading ? 'Uploading...' : 'Upload File'}</span>
                <input type="file" onChange={handleFileUpload} className="hidden" />
              </label>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] overflow-x-auto">
              {files.length === 0 ? (
                <p className="p-8 text-center text-xs text-slate-500">No files uploaded yet.</p>
              ) : (
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-xs text-slate-500">
                      <th className="py-3 px-4">File Name</th>
                      <th className="py-3 px-4">Type</th>
                      <th className="py-3 px-4">Size</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {files.map((f) => (
                      <tr key={f.id}>
                        <td className="py-3 px-4 font-medium">{f.file_name}</td>
                        <td className="py-3 px-4 text-xs text-slate-500">{f.mime_type}</td>
                        <td className="py-3 px-4 text-xs tabular-nums">
                          {(f.size_bytes / 1024).toFixed(1)} KB
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex items-center gap-2">
                            <a
                              href={`/api/files/${f.id}/download`}
                              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-[#2563EB]"
                              aria-label={`Download ${f.file_name}`}
                            >
                              <Download className="w-3.5 h-3.5" />
                            </a>
                            <button
                              type="button"
                              onClick={() => handleDeleteFile(f.id)}
                              aria-label={`Delete ${f.file_name}`}
                              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:text-rose-600"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* Environment & Migrations */}
        {tab === 'system' && (
          <div className="space-y-6">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] p-5">
              <h2 className="font-display text-base font-semibold mb-3">
                Server Provider & Security Configuration Status
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                {[
                  { label: 'Supabase Database', ok: providers?.supabase.configured },
                  { label: 'Encryption Master Key', ok: providers?.encryptionKey.configured },
                  { label: 'cronjob.org Secret', ok: providers?.cronSecret.configured },
                  { label: 'Resend Email', ok: providers?.resend.configured },
                  { label: 'Razorpay Billing', ok: providers?.razorpay.configured },
                  { label: 'Google OAuth2', ok: providers?.googleOAuth.configured },
                  { label: 'Microsoft OAuth2', ok: providers?.microsoftOAuth.configured },
                  { label: 'Slack OAuth2', ok: providers?.slackOAuth.configured },
                ].map((item) => (
                  <div
                    key={item.label}
                    className="rounded-lg border border-slate-200 dark:border-slate-700/80 p-3 flex items-center justify-between"
                  >
                    <span className="font-medium">{item.label}</span>
                    <span
                      className={`inline-flex items-center gap-1 font-semibold ${
                        item.ok
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {item.ok && <CheckCircle2 className="w-3.5 h-3.5" />}
                      {item.ok ? 'Configured' : 'Pending'}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] p-5 space-y-2 text-xs text-slate-600 dark:text-slate-400">
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
                Manual Supabase Migration Instructions
              </h3>
              <p>
                Apply <code className="font-mono">supabase/migrations/0001_initial_schema.sql</code> in your Supabase SQL Editor or CLI (<code className="font-mono">supabase db push</code>). The migration provisions all tables, strict single-owner RLS policies (<code className="font-mono">is_workspace_owner</code>), the <code className="font-mono">handle_new_user()</code> trigger, and the private <code className="font-mono">workspace-files</code> storage bucket.
              </p>
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="Revoke API key?"
        description={`Any external script using "${revokeTarget?.name}" (${revokeTarget?.key_prefix}) will immediately receive 401 Unauthorized.`}
        confirmLabel="Revoke Key"
        destructive
        onConfirm={handleRevokeApiKey}
        onCancel={() => setRevokeTarget(null)}
      />

      <ConfirmDialog
        open={deleteAccountOpen}
        title="Permanently delete your account?"
        description="This immediately removes your user record, personal workspace, workflows, credentials, and execution logs. This cannot be undone."
        confirmLabel="Delete My Account"
        destructive
        onConfirm={handleDeleteAccount}
        onCancel={() => setDeleteAccountOpen(false)}
      />
    </AppShell>
  );
}
