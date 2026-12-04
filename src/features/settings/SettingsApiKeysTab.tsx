import { useCallback, useEffect, useState } from 'react';
import { Copy, KeyRound, Plus } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';

interface ApiKeyItem {
  id: string;
  name: string;
  key_prefix: string;
  last_used_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export function SettingsApiKeysTab() {
  const { addToast } = useAppStore();
  const [apiKeys, setApiKeys] = useState<ApiKeyItem[]>([]);
  const [newKeyName, setNewKeyName] = useState('');
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ApiKeyItem | null>(null);
  const [creating, setCreating] = useState(false);

  const loadApiKeys = useCallback(async () => {
    try {
      const res = await apiFetch<{ apiKeys: ApiKeyItem[] }>('/api/api-keys');
      setApiKeys(res.apiKeys);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load API keys',
        message: err instanceof Error ? err.message : '',
      });
    }
  }, [addToast]);

  useEffect(() => {
    loadApiKeys();
  }, [loadApiKeys]);

  const handleCreateApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeyName.trim()) return;
    setCreating(true);
    try {
      const res = await apiFetch<{ plainKey: string }>('/api/api-keys', {
        method: 'POST',
        body: JSON.stringify({ name: newKeyName.trim() }),
      });
      setRevealedKey(res.plainKey);
      setNewKeyName('');
      loadApiKeys();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Could not create API key',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setCreating(false);
    }
  };

  const handleRevokeApiKey = async () => {
    if (!revokeTarget) return;
    try {
      await apiFetch(`/api/api-keys/${revokeTarget.id}`, { method: 'DELETE' });
      setRevokeTarget(null);
      addToast({ type: 'success', title: 'API key revoked' });
      loadApiKeys();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Revoke failed',
        message: err instanceof Error ? err.message : '',
      });
    }
  };

  return (
    <div className="space-y-5">
      <form
        onSubmit={handleCreateApiKey}
        className="rounded-xl fs-panel p-5 flex flex-col sm:flex-row gap-3 items-stretch sm:items-end"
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
            className="w-full px-3 py-2 text-sm rounded-lg fs-inset"
          />
        </div>
        <button
          type="submit"
          disabled={creating}
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 min-h-[44px] rounded-lg bg-accent hover:bg-accent-deep disabled:opacity-60 text-white text-sm font-medium whitespace-nowrap"
        >
          <Plus className="w-4 h-4" />
          <span>{creating ? 'Generating...' : 'Generate API Key'}</span>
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

      <div className="rounded-xl fs-panel overflow-x-auto">
        <div className="px-5 py-4 border-b fs-border flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-accent" />
          <h2 className="font-display text-base font-semibold">Personal API Keys</h2>
        </div>
        {apiKeys.length === 0 ? (
          <p className="p-8 text-center text-xs text-slate-500">
            No workspace API keys generated yet.
          </p>
        ) : (
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b fs-border text-xs text-slate-500">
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

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        title="Revoke API key?"
        description={`Any external script using "${revokeTarget?.name}" (${revokeTarget?.key_prefix}) will immediately receive 401 Unauthorized.`}
        confirmLabel="Revoke Key"
        destructive
        onConfirm={handleRevokeApiKey}
        onCancel={() => setRevokeTarget(null)}
      />
    </div>
  );
}
