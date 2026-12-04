import { useCallback, useEffect, useState } from 'react';
import { Download, Pause, Play, Trash2, Upload } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

interface WorkspaceInfo {
  id: string;
  name: string;
  timezone: string;
  default_retention_days: number;
  paused: boolean;
  guided_tour_completed: boolean;
  created_at: string;
  updated_at: string;
}

interface WorkspaceFileItem {
  id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  created_at: string;
}

export function SettingsDataTab() {
  const { user, addToast } = useAppStore();
  const [workspace, setWorkspace] = useState<WorkspaceInfo | null>(null);
  const [retentionDays, setRetentionDays] = useState<number | ''>(
    user?.workspace?.default_retention_days || 30
  );
  const [loadingWorkspace, setLoadingWorkspace] = useState(true);
  const [savingRetention, setSavingRetention] = useState(false);
  const [togglingPause, setTogglingPause] = useState(false);

  const [files, setFiles] = useState<WorkspaceFileItem[]>([]);
  const [uploading, setUploading] = useState(false);

  const loadWorkspace = useCallback(async () => {
    setLoadingWorkspace(true);
    try {
      const res = await apiFetch<{ workspace: WorkspaceInfo }>('/api/workspace');
      setWorkspace(res.workspace);
      setRetentionDays(res.workspace.default_retention_days || 30);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load workspace settings',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setLoadingWorkspace(false);
    }
  }, [addToast]);

  const loadFiles = useCallback(async () => {
    try {
      const res = await apiFetch<{ files: WorkspaceFileItem[] }>('/api/files');
      setFiles(res.files);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load files',
        message: err instanceof Error ? err.message : '',
      });
    }
  }, [addToast]);

  useEffect(() => {
    loadWorkspace();
    loadFiles();
  }, [loadWorkspace, loadFiles]);

  const handleSaveRetention = async (e: React.FormEvent) => {
    e.preventDefault();
    const days = Number(retentionDays);
    if (!Number.isFinite(days) || days < 1 || days > 3650) {
      addToast({ type: 'error', title: 'Retention must be between 1 and 3650 days' });
      return;
    }
    setSavingRetention(true);
    try {
      await apiFetch('/api/account', {
        method: 'PATCH',
        body: JSON.stringify({ retentionDays: days }),
      });
      addToast({ type: 'success', title: `Retention set to ${days} days` });
      loadWorkspace();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Could not save retention',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setSavingRetention(false);
    }
  };

  const handleTogglePause = async () => {
    if (!workspace) return;
    const next = !workspace.paused;
    setTogglingPause(true);
    try {
      const res = await apiFetch<{ workspace: WorkspaceInfo }>('/api/workspace/pause', {
        method: 'POST',
        body: JSON.stringify({ paused: next }),
      });
      setWorkspace(res.workspace);
      addToast({
        type: next ? 'info' : 'success',
        title: next ? 'Workspace paused' : 'Workspace resumed',
        message: next
          ? 'Scheduled runs and webhook triggers are halted.'
          : 'Schedules and webhooks are active again.',
      });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Pause toggle failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setTogglingPause(false);
    }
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
      addToast({
        type: 'error',
        title: 'Upload failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleDeleteFile = async (id: string) => {
    try {
      await apiFetch(`/api/files/${id}`, { method: 'DELETE' });
      addToast({ type: 'success', title: 'File deleted' });
      loadFiles();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Delete failed',
        message: err instanceof Error ? err.message : '',
      });
    }
  };

  return (
    <div className="space-y-6">
      {/* Retention */}
      <form onSubmit={handleSaveRetention} className="rounded-xl fs-panel p-5 space-y-4">
        <h2 className="font-display text-base font-semibold">Execution Retention</h2>
        <div className="flex flex-col sm:flex-row sm:items-end gap-3">
          <div className="sm:w-48">
            <label htmlFor="retention-days" className="block text-xs font-medium mb-1">
              Keep execution logs for (days)
            </label>
            <input
              id="retention-days"
              type="number"
              min={1}
              max={3650}
              required
              value={retentionDays}
              onChange={(e) => setRetentionDays(e.target.value === '' ? '' : Number(e.target.value))}
              className="w-full px-3 py-2 text-sm rounded-lg fs-inset tabular-nums"
            />
          </div>
          <button
            type="submit"
            disabled={savingRetention || loadingWorkspace}
            className="px-4 py-2 min-h-[44px] rounded-lg bg-accent hover:bg-accent-deep disabled:opacity-60 text-white text-sm font-medium whitespace-nowrap"
          >
            {savingRetention ? 'Saving...' : 'Save Retention'}
          </button>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed max-w-2xl">
          The scheduler dispatcher automatically purges finished execution logs older than this
          window (1–3650 days) and cleans up expired workspace files. Running and waiting
          executions are never purged. Current setting:{' '}
          <span className="font-semibold text-slate-700 dark:text-slate-200">
            {workspace ? `${workspace.default_retention_days} days` : '…'}
          </span>
          .
        </p>
      </form>

      {/* Global pause */}
      <div
        className={`rounded-xl border p-5 space-y-4 ${
          workspace?.paused
            ? 'border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30'
            : 'fs-panel'
        }`}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              {workspace?.paused ? (
                <Pause className="w-4 h-4 text-amber-600 dark:text-amber-400" />
              ) : (
                <Play className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              )}
              <h2 className="font-display text-base font-semibold">Workspace Pause / Maintenance Mode</h2>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed max-w-2xl">
              While paused, <span className="font-semibold">scheduled workflows do not run</span>{' '}
              and <span className="font-semibold">webhook triggers return 503</span> to callers.
              Manual runs from the UI remain allowed. Schedules and webhooks resume automatically
              the moment the workspace is unpaused.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={Boolean(workspace?.paused)}
            aria-label="Pause workspace"
            disabled={togglingPause || loadingWorkspace}
            onClick={handleTogglePause}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
              workspace?.paused ? 'bg-amber-500' : 'bg-slate-300 dark:bg-slate-600'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                workspace?.paused ? 'translate-x-[22px]' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>
        {workspace?.paused && (
          <p className="text-xs font-semibold text-amber-700 dark:text-amber-400">
            This workspace is currently paused — schedules and webhooks are halted.
          </p>
        )}
      </div>

      {/* Workspace files (existing storage manager) */}
      <div className="space-y-4">
        <div className="rounded-xl fs-panel p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-sm font-semibold">Workspace Storage Files</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Private files scoped strictly to your workspace (
              <code className="font-mono">{user?.workspace?.id}</code>).
            </p>
          </div>
          <label className="inline-flex items-center gap-2 px-4 py-2 min-h-[44px] rounded-lg bg-accent hover:bg-accent-deep text-white text-xs font-semibold cursor-pointer whitespace-nowrap shrink-0">
            <Upload className="w-3.5 h-3.5" />
            <span>{uploading ? 'Uploading...' : 'Upload File'}</span>
            <input type="file" onChange={handleFileUpload} className="hidden" />
          </label>
        </div>

        <div className="rounded-xl fs-panel overflow-x-auto">
          {files.length === 0 ? (
            <p className="p-8 text-center text-xs text-slate-500">No files uploaded yet.</p>
          ) : (
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b fs-border text-xs text-slate-500">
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
                          className="p-2 rounded-lg border fs-border hover:border-accent"
                          aria-label={`Download ${f.file_name}`}
                        >
                          <Download className="w-3.5 h-3.5" />
                        </a>
                        <button
                          type="button"
                          onClick={() => handleDeleteFile(f.id)}
                          aria-label={`Delete ${f.file_name}`}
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
      </div>
    </div>
  );
}
