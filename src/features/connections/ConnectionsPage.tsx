import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
} from 'lucide-react';
import type { ConnectionProvider, ConnectionRecord } from '../../core/types';
import { apiFetch } from '../../lib/api';
import { useAppStore, type ProviderStatus } from '../../stores/useAppStore';
import { AppShell } from '../../components/layout/AppShell';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';

const PROVIDER_CARDS: Array<{
  id: ConnectionProvider;
  name: string;
  description: string;
  authMode: 'oauth' | 'secret';
  fields: Array<{ key: string; label: string; type: 'text' | 'password'; placeholder: string }>;
}> = [
  {
    id: 'http_bearer',
    name: 'HTTP Bearer Token',
    description: 'Attach an encrypted Bearer token to HTTP Request nodes.',
    authMode: 'secret',
    fields: [{ key: 'token', label: 'Bearer Token', type: 'password', placeholder: 'sk_live_...' }],
  },
  {
    id: 'http_api_key',
    name: 'HTTP API Key',
    description: 'Inject a custom API Key header into outbound HTTP calls.',
    authMode: 'secret',
    fields: [
      { key: 'headerName', label: 'Header Name', type: 'text', placeholder: 'x-api-key' },
      { key: 'apiKey', label: 'API Key Secret', type: 'password', placeholder: 'Secret value' },
    ],
  },
  {
    id: 'resend',
    name: 'Resend Email',
    description: 'Send transactional HTML & text emails from workflows.',
    authMode: 'secret',
    fields: [
      { key: 'apiKey', label: 'Resend API Key', type: 'password', placeholder: 're_...' },
      { key: 'fromEmail', label: 'Verified From Email', type: 'text', placeholder: 'Flow Studio <ops@yourdomain.com>' },
    ],
  },
  {
    id: 'supabase',
    name: 'Customer Supabase',
    description: 'Connect your own Supabase project URL and service/anon key.',
    authMode: 'secret',
    fields: [
      { key: 'url', label: 'Supabase Project URL', type: 'text', placeholder: 'https://xyz.supabase.co' },
      { key: 'apiKey', label: 'Supabase API Key', type: 'password', placeholder: 'sb_secret_...' },
    ],
  },
  {
    id: 'slack',
    name: 'Slack',
    description: 'Send channel notifications via Bot Token, Webhook URL, or OAuth2.',
    authMode: 'secret',
    fields: [
      { key: 'botToken', label: 'Bot Token (xoxb-...) or leave empty for Webhook', type: 'password', placeholder: 'xoxb-...' },
      { key: 'webhookUrl', label: 'Incoming Webhook URL (optional)', type: 'password', placeholder: 'https://hooks.slack.com/services/...' },
    ],
  },
  {
    id: 'discord',
    name: 'Discord Webhook',
    description: 'Post workflow updates to Discord channels.',
    authMode: 'secret',
    fields: [
      { key: 'webhookUrl', label: 'Discord Webhook URL', type: 'password', placeholder: 'https://discord.com/api/webhooks/...' },
    ],
  },
  {
    id: 'google',
    name: 'Google Workspace (Sheets & Gmail)',
    description: 'Authorize Google Sheets and Gmail via Google OAuth2 popup.',
    authMode: 'oauth',
    fields: [],
  },
  {
    id: 'microsoft',
    name: 'Microsoft 365 (Outlook, Excel, SharePoint)',
    description: 'Authorize Microsoft Graph APIs via OAuth2 popup.',
    authMode: 'oauth',
    fields: [],
  },
];

export function ConnectionsPage() {
  const { addToast } = useAppStore();
  const [connections, setConnections] = useState<ConnectionRecord[]>([]);
  const [providers, setProviders] = useState<ProviderStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [modalProvider, setModalProvider] = useState<(typeof PROVIDER_CARDS)[number] | null>(null);
  const [connName, setConnName] = useState('');
  const [credsInput, setCredsInput] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ConnectionRecord | null>(null);

  const loadConnections = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ connections: ConnectionRecord[]; providers: ProviderStatus }>(
        '/api/connections'
      );
      setConnections(res.connections);
      setProviders(res.providers);
    } catch (err) {
      addToast({ type: 'error', title: 'Failed to load connections', message: err instanceof Error ? err.message : '' });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    loadConnections();
  }, [loadConnections]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        addToast({ type: 'success', title: `Connected ${event.data.provider}` });
        loadConnections();
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [addToast, loadConnections]);

  const handleSaveSecretConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!modalProvider) return;
    setSaving(true);
    try {
      const res = await apiFetch<{ connection: ConnectionRecord }>('/api/connections', {
        method: 'POST',
        body: JSON.stringify({
          provider: modalProvider.id,
          connection_name: connName.trim() || modalProvider.name,
          credentials: credsInput,
          testOnSave: true,
        }),
      });
      setModalProvider(null);
      setConnName('');
      setCredsInput({});
      addToast({
        type: res.connection.connection_status === 'connected' ? 'success' : 'info',
        title:
          res.connection.connection_status === 'connected'
            ? 'Connection encrypted & verified'
            : 'Connection encrypted (verification notice)',
        message: res.connection.last_error || undefined,
      });
      loadConnections();
    } catch (err) {
      addToast({ type: 'error', title: 'Save failed', message: err instanceof Error ? err.message : '' });
    } finally {
      setSaving(false);
    }
  };

  const handleOAuthPopup = async (providerId: string) => {
    try {
      const res = await apiFetch<{ url: string }>(`/api/oauth/${providerId}/url`);
      const w = window.open(res.url, 'oauth_popup', 'width=600,height=700');
      if (!w) {
        addToast({ type: 'error', title: 'Popup blocked', message: 'Allow popups to authorize OAuth2.' });
      }
    } catch (err) {
      addToast({
        type: 'error',
        title: 'OAuth Configuration Required',
        message: err instanceof Error ? err.message : '',
      });
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>(`/api/connections/${id}/test`, {
        method: 'POST',
      });
      addToast({
        type: res.ok ? 'success' : 'error',
        title: res.ok ? 'Connection verified' : 'Connection check failed',
        message: res.message,
      });
      loadConnections();
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    await apiFetch(`/api/connections/${deleteTarget.id}`, { method: 'DELETE' });
    addToast({ type: 'success', title: 'Connection deleted' });
    setDeleteTarget(null);
    loadConnections();
  };

  return (
    <AppShell title="Encrypted Connections Vault">
      <div className="space-y-6">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-[#1B2434] p-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Shield className="w-5 h-5 text-[#2563EB] shrink-0" />
            <div>
              <p className="text-sm font-semibold">AES-256-GCM Server-Side Encryption</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Credentials are encrypted at rest and decrypted only inside the server execution runtime. Decrypted secrets are never returned to the browser.
              </p>
            </div>
          </div>
        </div>

        {/* Add New Connection Catalog */}
        <div>
          <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">
            Add Integration Connection
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {PROVIDER_CARDS.map((p) => {
              const oauthReady =
                p.id === 'google'
                  ? providers?.googleOAuth.configured
                  : p.id === 'microsoft'
                    ? providers?.microsoftOAuth.configured
                    : true;
              return (
                <div
                  key={p.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] p-4 flex flex-col justify-between gap-3"
                >
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{p.name}</h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{p.description}</p>
                  </div>
                  {p.authMode === 'oauth' ? (
                    <button
                      type="button"
                      onClick={() => handleOAuthPopup(p.id)}
                      className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-[#2563EB] text-xs font-medium"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>{oauthReady ? 'Connect OAuth2' : 'Configuration Required'}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setModalProvider(p);
                        setConnName(p.name);
                        setCredsInput({});
                      }}
                      className="inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-medium"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Connection</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Saved Connections Table */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] overflow-x-auto">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
            <h2 className="font-display text-base font-semibold">Saved Workspace Connections</h2>
          </div>
          {loading ? (
            <div className="p-8 text-center text-sm text-slate-500">Loading connections...</div>
          ) : connections.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              <KeyRound className="w-7 h-7 mx-auto mb-2 opacity-60" />
              No connections stored yet. Choose an integration above to add your first credential.
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Name</th>
                  <th className="py-3 px-4">Provider</th>
                  <th className="py-3 px-4">Masked Hint</th>
                  <th className="py-3 px-4">Health</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {connections.map((c) => (
                  <tr key={c.id}>
                    <td className="py-3 px-4 font-medium">{c.connection_name}</td>
                    <td className="py-3 px-4 text-xs text-slate-500">{c.provider}</td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-500">{c.masked_hint}</td>
                    <td className="py-3 px-4">
                      <span
                        className={`inline-flex items-center gap-1 text-xs font-medium ${
                          c.connection_status === 'connected'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {c.connection_status === 'connected' ? (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        ) : (
                          <AlertCircle className="w-3.5 h-3.5" />
                        )}
                        {c.connection_status}
                      </span>
                      {c.last_error && (
                        <p className="text-[11px] text-rose-500 mt-0.5 max-w-xs truncate">{c.last_error}</p>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          disabled={testingId === c.id}
                          onClick={() => handleTest(c.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:border-[#2563EB]"
                        >
                          <RefreshCw className={`w-3 h-3 ${testingId === c.id ? 'animate-spin' : ''}`} />
                          <span>Test</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(c)}
                          aria-label={`Delete ${c.connection_name}`}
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

      {/* Add Secret Connection Modal */}
      {modalProvider && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form
            onSubmit={handleSaveSecretConnection}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] p-6 shadow-xl space-y-4"
          >
            <h2 className="font-display text-lg font-semibold">Connect {modalProvider.name}</h2>
            <div>
              <label htmlFor="conn-name" className="block text-xs font-medium mb-1">
                Connection Name
              </label>
              <input
                id="conn-name"
                required
                value={connName}
                onChange={(e) => setConnName(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
              />
            </div>

            {modalProvider.fields.map((f) => (
              <div key={f.key}>
                <label htmlFor={`cred-${f.key}`} className="block text-xs font-medium mb-1">
                  {f.label}
                </label>
                <input
                  id={`cred-${f.key}`}
                  type={f.type}
                  value={credsInput[f.key] || ''}
                  onChange={(e) => setCredsInput((p) => ({ ...p, [f.key]: e.target.value }))}
                  placeholder={f.placeholder}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
                />
              </div>
            ))}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setModalProvider(null)}
                className="px-4 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-[#2563EB] text-white"
              >
                {saving ? 'Encrypting & Testing...' : 'Encrypt & Save'}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete connection?"
        description={`Workflows referencing "${deleteTarget?.connection_name}" will fail until reassigned.`}
        confirmLabel="Delete Connection"
        destructive
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </AppShell>
  );
}
