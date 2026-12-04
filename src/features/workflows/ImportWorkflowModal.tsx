import { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileJson,
  Upload,
  X,
} from 'lucide-react';
import { parsePortableWorkflowInput } from '../../core/workflow-portability';
import { apiFetch } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

type ImportSource = 'flowstudio' | 'n8n';

interface N8nPreviewResult {
  ok: boolean;
  name: string;
  nodeCount: number;
  connectionCount: number;
  errors: string[];
}

/** F11 — light client-side inspection of a pasted n8n workflow export. */
function inspectN8nExport(rawText: string): N8nPreviewResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, name: '', nodeCount: 0, connectionCount: 0, errors: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      name: '',
      nodeCount: 0,
      connectionCount: 0,
      errors: ['Invalid JSON syntax. Please check braces, quotes, and commas.'],
    };
  }

  // Some n8n export formats wrap workflows in an array — take the first entry.
  const candidate = Array.isArray(parsed) ? parsed[0] : parsed;
  if (
    !candidate ||
    typeof candidate !== 'object' ||
    !Array.isArray((candidate as Record<string, unknown>).nodes)
  ) {
    return {
      ok: false,
      name: '',
      nodeCount: 0,
      connectionCount: 0,
      errors: ['Invalid n8n workflow export: expected an object with a "nodes" array.'],
    };
  }

  const obj = candidate as Record<string, unknown>;
  const connections =
    obj.connections && typeof obj.connections === 'object'
      ? Object.keys(obj.connections as Record<string, unknown>).length
      : 0;
  return {
    ok: true,
    name: typeof obj.name === 'string' ? obj.name.trim().slice(0, 120) : '',
    nodeCount: (obj.nodes as unknown[]).length,
    connectionCount: connections,
    errors: [],
  };
}

interface FolderOption {
  id: string;
  name: string;
}

interface ImportWorkflowModalProps {
  open: boolean;
  folders: FolderOption[];
  onClose: () => void;
  onImported: (res: { id: string; importedCount: number; setupSteps: string[] }) => void;
}

export function ImportWorkflowModal({
  open,
  folders,
  onClose,
  onImported,
}: ImportWorkflowModalProps) {
  const { addToast } = useAppStore();
  const [source, setSource] = useState<ImportSource>('flowstudio');
  const [importJson, setImportJson] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [nameOverride, setNameOverride] = useState('');
  const [targetFolderId, setTargetFolderId] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const preview = useMemo(() => parsePortableWorkflowInput(importJson), [importJson]);
  const n8nPreview = useMemo(() => inspectN8nExport(importJson), [importJson]);

  if (!open) return null;

  const switchSource = (next: ImportSource) => {
    if (next === source) return;
    setSource(next);
    setNameOverride('');
    if (next === 'n8n' && n8nPreview.ok && n8nPreview.name) {
      setNameOverride(n8nPreview.name);
    }
    if (next === 'flowstudio' && preview.ok && preview.mode === 'single' && preview.workflows[0]) {
      setNameOverride(preview.workflows[0].name);
    }
  };

  const readJsonFile = async (file: File) => {
    try {
      const text = await file.text();
      setFileName(file.name);
      setImportJson(text);
      const inspected = parsePortableWorkflowInput(text);
      if (source === 'flowstudio' && inspected.ok && inspected.mode === 'single' && inspected.workflows[0]) {
        setNameOverride(inspected.workflows[0].name);
      } else if (source === 'n8n') {
        const n8n = inspectN8nExport(text);
        if (n8n.ok && n8n.name) setNameOverride(n8n.name);
      } else {
        setNameOverride('');
      }
    } catch {
      addToast({
        type: 'error',
        title: 'Could not read file',
        message: 'Select a valid UTF-8 JSON file.',
      });
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      readJsonFile(file);
    }
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      readJsonFile(file);
    }
  };

  const handleClose = () => {
    setSource('flowstudio');
    setImportJson('');
    setFileName(null);
    setNameOverride('');
    setTargetFolderId('');
    setDragOver(false);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (source === 'n8n') {
      if (!n8nPreview.ok) {
        addToast({
          type: 'error',
          title: 'Invalid n8n workflow export.',
          message:
            n8nPreview.errors[0] ||
            'Paste an n8n workflow export containing a "nodes" array and a "connections" object.',
        });
        return;
      }
    } else if (!preview.ok) {
      addToast({
        type: 'error',
        title: 'Invalid configuration JSON',
        message: preview.errors[0] || 'Check the JSON configuration before importing.',
      });
      return;
    }

    setSubmitting(true);
    try {
      let res: { id: string; importedCount?: number; setupSteps?: string[] };
      if (source === 'n8n') {
        // F11 — n8n import: the server converts nodes/connections to Flow Studio types.
        const data = JSON.parse(importJson) as Record<string, unknown>;
        res = await apiFetch<{ id: string; importedCount?: number; setupSteps?: string[]}>(
          '/api/workflows/import',
          {
            method: 'POST',
            body: JSON.stringify({
              source: 'n8n',
              name: nameOverride.trim() || undefined,
              data,
            }),
          }
        );
      } else {
        const parsedPayload = JSON.parse(importJson) as Record<string, unknown>;
        const payloadToSend =
          preview.mode === 'single'
            ? {
                ...parsedPayload,
                name: nameOverride.trim() || preview.workflows[0]?.name || 'Imported Workflow',
                folder_id: targetFolderId || null,
              }
            : {
                ...parsedPayload,
                folder_id: targetFolderId || null,
              };

        res = await apiFetch<{
          id: string;
          importedCount?: number;
          setupSteps?: string[];
        }>('/api/workflows/import', {
          method: 'POST',
          body: JSON.stringify(payloadToSend),
        });
      }

      const importedCount = res.importedCount ?? (source === 'n8n' ? 1 : preview.workflows.length);
      handleClose();
      onImported({
        id: res.id,
        importedCount,
        setupSteps: res.setupSteps || [],
      });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Import failed',
        message:
          err instanceof Error && err.message
            ? err.message
            : 'Unable to import workflow JSON.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const singleItem =
    source === 'flowstudio' && preview.mode === 'single' ? preview.workflows[0] : null;
  const requiredProviders =
    source === 'flowstudio'
      ? Array.from(new Set(preview.workflows.flatMap((w) => w.requiredProviders)))
      : [];
  const previewOk = source === 'n8n' ? n8nPreview.ok : preview.ok;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-workflow-modal-title"
      data-testid="import-workflow-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-xl fs-raised p-6 shadow-xl space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2
              id="import-workflow-modal-title"
              className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100"
            >
              Import Workflow Configuration
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Upload a .flowstudio.json file, workspace backup bundle, or paste configuration JSON below.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close import modal"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* F11 — Import source toggle */}
        <div
          role="group"
          aria-label="Import source"
          data-testid="import-source-toggle"
          className="inline-flex items-center rounded-lg border fs-border bg-slate-50 dark:bg-surface-0 p-0.5"
        >
          {(
            [
              { value: 'flowstudio', label: 'Flow Studio JSON' },
              { value: 'n8n', label: 'n8n export' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => switchSource(opt.value)}
              aria-pressed={source === opt.value}
              data-testid={`import-source-${opt.value}`}
              className={`flex-1 min-h-11 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                source === opt.value
                  ? 'bg-white dark:bg-surface-2 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        {source === 'n8n' && (
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Paste an n8n workflow export ({'{"nodes": [...], "connections": {...}}'}). Node types are
            mapped to Flow Studio equivalents; unsupported types become annotation nodes.
          </p>
        )}

        {/* File Dropzone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          className={`rounded-lg border border-dashed p-4 text-center transition-colors ${
            dragOver
              ? 'border-accent bg-accent-soft dark:bg-accent-soft'
              : 'border-slate-300 dark:border-slate-700 bg-slate-50/60 dark:bg-surface-2/60'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            data-testid="import-file-input"
            onChange={handleFileChange}
            className="sr-only"
            aria-label="Upload workflow JSON file"
          />
          <div className="flex flex-col sm:flex-row items-center justify-center gap-2 text-xs text-slate-600 dark:text-slate-300">
            <FileJson className="w-4 h-4 text-accent shrink-0" />
            <span>
              {fileName ? (
                <>
                  Loaded <span className="font-medium text-slate-900 dark:text-slate-100">{fileName}</span>
                </>
              ) : (
                'Drop a .json workflow file here or'
              )}
            </span>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-600 bg-white dark:bg-surface-1 font-medium text-accent hover:border-accent whitespace-nowrap"
            >
              Choose JSON file
            </button>
          </div>
        </div>

        {/* Raw JSON Textarea */}
        <div>
          <label
            htmlFor="import-json-textarea"
            className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
          >
            JSON Configuration
          </label>
          <textarea
            id="import-json-textarea"
            data-testid="import-json-textarea"
            required
            rows={6}
            value={importJson}
            onChange={(e) => {
              setImportJson(e.target.value);
              if (source === 'n8n') {
                const n8n = inspectN8nExport(e.target.value);
                if (n8n.ok && n8n.name && !nameOverride) {
                  setNameOverride(n8n.name);
                }
              } else {
                const inspected = parsePortableWorkflowInput(e.target.value);
                if (inspected.ok && inspected.mode === 'single' && inspected.workflows[0] && !nameOverride) {
                  setNameOverride(inspected.workflows[0].name);
                }
              }
            }}
            placeholder={
              source === 'n8n'
                ? '{"name": "My n8n workflow", "nodes": [...], "connections": {...}}'
                : '{"schemaVersion": 1, "name": "My Workflow", "graph": {"nodes": [...], "edges": [...]}}'
            }
            className="w-full px-3 py-2 text-xs font-mono rounded-lg fs-inset focus:outline-none focus:border-accent"
          />
        </div>

        {/* Live Validation & Configuration Preview */}
        {importJson.trim().length > 0 && source === 'n8n' && (
          <div
            data-testid="import-preview-box"
            className={`rounded-lg border p-3 text-xs space-y-2 ${
              n8nPreview.ok
                ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/20'
                : 'border-rose-200 dark:border-rose-900/60 bg-rose-50/60 dark:bg-rose-950/20'
            }`}
          >
            {!n8nPreview.ok ? (
              <div className="flex items-start gap-2 text-rose-700 dark:text-rose-300">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-medium">Invalid n8n workflow export.</p>
                  {n8nPreview.errors.map((err, i) => (
                    <p key={i}>{err}</p>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-1 text-slate-700 dark:text-slate-200">
                <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>n8n workflow export detected</span>
                </span>
                <p className="tabular-nums text-slate-600 dark:text-slate-300">
                  {n8nPreview.nodeCount} nodes · {n8nPreview.connectionCount} connected sources
                  {n8nPreview.name ? ` · “${n8nPreview.name}”` : ''}
                </p>
              </div>
            )}
          </div>
        )}

        {/* Live Validation & Configuration Preview */}
        {importJson.trim().length > 0 && source === 'flowstudio' && (
          <div
            data-testid="import-preview-box"
            className={`rounded-lg border p-3 text-xs space-y-2 ${
              preview.ok
                ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/60 dark:bg-emerald-950/20'
                : 'border-rose-200 dark:border-rose-900/60 bg-rose-50/60 dark:bg-rose-950/20'
            }`}
          >
            {!preview.ok ? (
              <div className="flex items-start gap-2 text-rose-700 dark:text-rose-300">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-medium">Configuration check failed</p>
                  {preview.errors.map((err, i) => (
                    <p key={i}>{err}</p>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-2 text-slate-700 dark:text-slate-200">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>
                      {preview.mode === 'bundle'
                        ? `Backup bundle ready (${preview.workflows.length} workflows)`
                        : 'Valid workflow configuration'}
                    </span>
                  </span>
                  {singleItem && (
                    <span className="tabular-nums text-slate-500 dark:text-slate-400">
                      {singleItem.nodeCount} nodes · {singleItem.edgeCount} edges
                    </span>
                  )}
                </div>

                {singleItem ? (
                  <div className="text-slate-600 dark:text-slate-300 space-y-1">
                    {singleItem.triggerLabels.length > 0 && (
                      <p>Triggers: {singleItem.triggerLabels.join(', ')}</p>
                    )}
                    {singleItem.tags.length > 0 && (
                      <p>Tags: {singleItem.tags.join(', ')}</p>
                    )}
                  </div>
                ) : (
                  <ul className="max-h-24 overflow-y-auto divide-y divide-slate-200/70 dark:divide-slate-700/60">
                    {preview.workflows.map((wf, idx) => (
                      <li key={idx} className="py-1 flex items-center justify-between gap-2 tabular-nums">
                        <span className="truncate font-medium">{wf.name}</span>
                        <span className="text-slate-500 dark:text-slate-400 shrink-0">
                          {wf.nodeCount} nodes
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                {requiredProviders.length > 0 && (
                  <p className="text-amber-700 dark:text-amber-300">
                    Credential references are stripped for security. After import, reconnect:{' '}
                    {requiredProviders.join(', ')}.
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {/* Custom Name & Target Folder */}
        {previewOk && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {(preview.mode === 'single' || source === 'n8n') && (
              <div>
                <label
                  htmlFor="import-wf-name"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
                >
                  Imported Workflow Name
                </label>
                <input
                  id="import-wf-name"
                  data-testid="import-name-input"
                  type="text"
                  value={nameOverride}
                  onChange={(e) => setNameOverride(e.target.value)}
                  placeholder={
                    source === 'n8n'
                      ? n8nPreview.name || 'Imported n8n Workflow'
                      : singleItem?.name || 'Imported Workflow'
                  }
                  className="w-full px-3 py-2 text-xs rounded-lg fs-inset"
                />
              </div>
            )}

            {source === 'flowstudio' && folders.length > 0 && (
              <div className={preview.mode === 'bundle' ? 'sm:col-span-2' : ''}>
                <label
                  htmlFor="import-wf-folder"
                  className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1"
                >
                  Destination Folder (Optional)
                </label>
                <select
                  id="import-wf-folder"
                  value={targetFolderId}
                  onChange={(e) => setTargetFolderId(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg fs-inset"
                >
                  <option value="">No Folder</option>
                  {folders.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={handleClose}
            className="px-4 py-2 text-sm font-medium rounded-lg border fs-border hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            data-testid="import-submit-btn"
            disabled={submitting || !previewOk || (source === 'n8n' && !n8nPreview.ok)}
            className="inline-flex items-center gap-1.5 px-4 py-2 min-h-11 text-sm font-medium rounded-lg bg-accent hover:bg-accent-deep disabled:opacity-50 text-white"
          >
            <Upload className="w-4 h-4" />
            <span>
              {submitting
                ? 'Importing...'
                : source === 'n8n'
                  ? 'Import n8n Workflow'
                : preview.mode === 'bundle' && preview.workflows.length > 1
                  ? `Import ${preview.workflows.length} Workflows`
                  : 'Validate & Import'}
            </span>
          </button>
        </div>
      </form>
    </div>
  );
}
