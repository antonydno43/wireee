import { useCallback, useEffect, useState } from 'react';
import { Check, Plus, Trash2, X } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';

interface VariableItem {
  id: string;
  name: string;
  masked_hint: string;
  is_secret: boolean;
  created_at: string;
  updated_at: string;
}

const VARIABLE_NAME_PATTERN = /^[A-Z][A-Z0-9_]{1,49}$/;

export function SettingsVariablesTab() {
  const { addToast } = useAppStore();
  const [variables, setVariables] = useState<VariableItem[]>([]);
  const [loading, setLoading] = useState(true);

  const [newName, setNewName] = useState('');
  const [newValue, setNewValue] = useState('');
  const [newIsSecret, setNewIsSecret] = useState(true);
  const [adding, setAdding] = useState(false);
  const [nameError, setNameError] = useState('');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<VariableItem | null>(null);
  const [_deleting, setDeleting] = useState(false);

  const loadVariables = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ variables: VariableItem[] }>('/api/variables');
      setVariables(res.variables);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load variables',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    loadVariables();
  }, [loadVariables]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    if (!VARIABLE_NAME_PATTERN.test(name)) {
      setNameError('Names must be 2–50 chars, uppercase letters, digits and underscores (e.g. API_TOKEN).');
      return;
    }
    if (!newValue) {
      addToast({ type: 'error', title: 'A value is required' });
      return;
    }
    setAdding(true);
    setNameError('');
    try {
      await apiFetch('/api/variables', {
        method: 'POST',
        body: JSON.stringify({ name, value: newValue, isSecret: newIsSecret }),
      });
      setNewName('');
      setNewValue('');
      setNewIsSecret(true);
      addToast({ type: 'success', title: `Variable ${name} saved` });
      loadVariables();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Could not save variable',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setAdding(false);
    }
  };

  const startEdit = (v: VariableItem) => {
    setEditingId(v.id);
    setEditValue('');
  };

  const handleSaveEdit = async (v: VariableItem) => {
    if (!editValue) {
      addToast({ type: 'error', title: 'A value is required' });
      return;
    }
    setSavingEdit(true);
    try {
      await apiFetch(`/api/variables/${v.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ value: editValue }),
      });
      setEditingId(null);
      setEditValue('');
      addToast({ type: 'success', title: `Variable ${v.name} updated` });
      loadVariables();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Could not update variable',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/variables/${deleteTarget.id}`, { method: 'DELETE' });
      setDeleteTarget(null);
      addToast({ type: 'success', title: 'Variable deleted' });
      loadVariables();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Delete failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Add form */}
      <form onSubmit={handleAdd} className="rounded-xl fs-panel p-5 space-y-4">
        <h2 className="font-display text-base font-semibold">Workspace Variables</h2>
        <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end">
          <div className="sm:w-56">
            <label htmlFor="var-name" className="block text-xs font-medium mb-1">
              Name
            </label>
            <input
              id="var-name"
              required
              value={newName}
              onChange={(e) => {
                setNewName(e.target.value.toUpperCase());
                setNameError('');
              }}
              placeholder="API_TOKEN"
              pattern="[A-Z][A-Z0-9_]{1,49}"
              title="2–50 characters: uppercase letters, digits, underscores; must start with a letter"
              className="w-full px-3 py-2 text-sm rounded-lg fs-inset font-mono uppercase"
            />
          </div>
          <div className="flex-1">
            <label htmlFor="var-value" className="block text-xs font-medium mb-1">
              Value
            </label>
            <input
              id="var-value"
              required
              value={newValue}
              onChange={(e) => setNewValue(e.target.value)}
              placeholder="Stored encrypted — masked after saving"
              className="w-full px-3 py-2 text-sm rounded-lg fs-inset"
            />
          </div>
          <button
            type="submit"
            disabled={adding}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 min-h-[44px] rounded-lg bg-accent hover:bg-accent-deep disabled:opacity-60 text-white text-sm font-medium whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>{adding ? 'Saving...' : 'Add Variable'}</span>
          </button>
        </div>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <label className="inline-flex items-center gap-2 text-xs font-medium cursor-pointer">
            <input
              type="checkbox"
              checked={newIsSecret}
              onChange={(e) => setNewIsSecret(e.target.checked)}
              className="min-h-[16px] min-w-[16px]"
            />
            <span>Store as secret (encrypted, values are never shown again)</span>
          </label>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Use in expressions as <code className="font-mono">{`{{env.NAME}`}</code>
          </p>
        </div>
        {nameError && <p className="text-xs text-rose-600">{nameError}</p>}
      </form>

      {/* Variables table */}
      <div className="rounded-xl fs-panel overflow-x-auto">
        <div className="px-5 py-4 border-b fs-border flex items-center justify-between">
          <h2 className="font-display text-base font-semibold">Configured Variables</h2>
          <span className="text-xs text-slate-500 tabular-nums">
            {variables.length} variable{variables.length === 1 ? '' : 's'}
          </span>
        </div>
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading variables...</div>
        ) : variables.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
              No workspace variables yet
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 max-w-md mx-auto">
              Add API keys and configuration values once, then reference them in any node
              expression as <code className="font-mono">{`{{env.NAME}}`}</code>. Secrets are
              encrypted at rest and masked everywhere in the UI.
            </p>
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-sm min-w-[720px]">
            <thead>
              <tr className="border-b fs-border text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Name</th>
                <th className="py-3 px-4">Value</th>
                <th className="py-3 px-4">Type</th>
                <th className="py-3 px-4">Updated</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {variables.map((v) => (
                <tr key={v.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                  <td className="py-3 px-4 font-mono text-xs font-semibold">{v.name}</td>
                  <td className="py-3 px-4 text-xs font-mono text-slate-500">
                    {editingId === v.id ? (
                      <div className="flex flex-col sm:flex-row sm:items-center gap-2 min-w-[260px]">
                        <input
                          aria-label={`New value for ${v.name}`}
                          value={editValue}
                          onChange={(e) => setEditValue(e.target.value)}
                          placeholder="New value (write-only)"
                          className="w-full px-3 py-2 text-xs rounded-lg fs-inset font-mono"
                        />
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleSaveEdit(v)}
                            disabled={savingEdit}
                            aria-label={`Save new value for ${v.name}`}
                            className="p-2 rounded-lg bg-accent hover:bg-accent-deep text-white"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(null);
                              setEditValue('');
                            }}
                            aria-label="Cancel value edit"
                            className="p-2 rounded-lg border fs-border hover:border-accent"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ) : (
                      v.masked_hint || <span className="text-slate-400">— set —</span>
                    )}
                  </td>
                  <td className="py-3 px-4">
                    {v.is_secret ? (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-[11px] font-semibold text-rose-700 dark:text-rose-400">
                        Secret
                      </span>
                    ) : (
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full border fs-border bg-slate-50 dark:bg-slate-800 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                        Plain
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-500 tabular-nums">
                    {new Date(v.updated_at).toLocaleDateString()}
                  </td>
                  <td className="py-3 px-4 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => startEdit(v)}
                        className="text-xs font-medium text-accent hover:underline whitespace-nowrap"
                      >
                        Update Value
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(v)}
                        aria-label={`Delete variable ${v.name}`}
                        className="p-2 rounded-lg border fs-border hover:text-rose-600"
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

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete this variable?"
        description={`Nodes and expressions referencing {{env.${deleteTarget?.name || 'NAME'}}} will start failing after this variable is removed. This cannot be undone.`}
        confirmLabel="Delete Variable"
        destructive
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
