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
  const [importJson, setImportJson] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [nameOverride, setNameOverride] = useState('');
  const [targetFolderId, setTargetFolderId] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const preview = useMemo(() => parsePortableWorkflowInput(importJson), [importJson]);

  if (!open) return null;

  const readJsonFile = async (file: File) => {
    try {
      const text = await file.text();
      setFileName(file.name);
      setImportJson(text);
      const inspected = parsePortableWorkflowInput(text);
      if (inspected.ok && inspected.mode === 'single' && inspected.workflows[0]) {
        setNameOverride(inspected.workflows[0].name);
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
    setImportJson('');
    setFileName(null);
    setNameOverride('');
    setTargetFolderId('');
    setDragOver(false);
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!preview.ok) {
      addToast({
        type: 'error',
        title: 'Invalid configuration JSON',
        message: preview.errors[0] || 'Check the JSON configuration before importing.',
      });
      return;
    }

    setSubmitting(true);
    try {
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

      const res = await apiFetch<{
        id: string;
        importedCount?: number;
        setupSteps?: string[];
      }>('/api/workflows/import', {
        method: 'POST',
        body: JSON.stringify(payloadToSend),
      });

      const importedCount = res.importedCount ?? preview.workflows.length;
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
        message: err instanceof Error ? err.message : 'Unable to import workflow JSON.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const singleItem = preview.mode === 'single' ? preview.workflows[0] : null;
  const requiredProviders = Array.from(
    new Set(preview.workflows.flatMap((w) => w.requiredProviders))
  );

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
        className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] p-6 shadow-xl space-y-4"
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
              ? 'border-[#2563EB] bg-blue-50/70 dark:bg-blue-950/30'
              : 'border-slate-300 dark:border-slate-700 bg-slate-50/60 dark:bg-[#222E40]/60'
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
            <FileJson className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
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
              className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-600 bg-white dark:bg-[#1B2434] font-medium text-[#2563EB] dark:text-[#60A5FA] hover:border-[#2563EB] whitespace-nowrap"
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
              const inspected = parsePortableWorkflowInput(e.target.value);
              if (inspected.ok && inspected.mode === 'single' && inspected.workflows[0] && !nameOverride) {
                setNameOverride(inspected.workflows[0].name);
              }
            }}
            placeholder='{"schemaVersion": 1, "name": "My Workflow", "graph": {"nodes": [...], "edges": [...]}}'
            className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40] focus:outline-none focus:border-[#2563EB]"
          />
        </div>

        {/* Live Validation & Configuration Preview */}
        {importJson.trim().length > 0 && (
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
        {preview.ok && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {preview.mode === 'single' && (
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
                  placeholder={singleItem?.name || 'Imported Workflow'}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
                />
              </div>
            )}

            {folders.length > 0 && (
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
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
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
            className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            data-testid="import-submit-btn"
            disabled={submitting || !preview.ok}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-lg bg-[#2563EB] hover:bg-blue-700 disabled:opacity-50 text-white"
          >
            <Upload className="w-4 h-4" />
            <span>
              {submitting
                ? 'Importing...'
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
