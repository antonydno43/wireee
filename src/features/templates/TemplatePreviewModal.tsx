import { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Loader2,
  Play,
  SkipForward,
  X,
} from 'lucide-react';
import { extractTemplateDefaultTriggerData } from '../../core/template-tags';
import type { TemplateDryRunResult, WorkflowTemplate } from '../../core/types';
import { apiFetch } from '../../lib/api';

interface TemplatePreviewModalProps {
  template: WorkflowTemplate;
  missingProviders: string[];
  creating: boolean;
  onClose: () => void;
  onUseTemplate: (templateId: string) => void;
}

export function TemplatePreviewModal({
  template,
  missingProviders,
  creating,
  onClose,
  onUseTemplate,
}: TemplatePreviewModalProps) {
  const [triggerJson, setTriggerJson] = useState(() =>
    JSON.stringify(extractTemplateDefaultTriggerData(template), null, 2)
  );
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [runningDryRun, setRunningDryRun] = useState(false);
  const [dryRunResult, setDryRunResult] = useState<TemplateDryRunResult | null>(null);
  const [dryRunError, setDryRunError] = useState<string | null>(null);

  useEffect(() => {
    setTriggerJson(JSON.stringify(extractTemplateDefaultTriggerData(template), null, 2));
    setJsonError(null);
    setDryRunResult(null);
    setDryRunError(null);
  }, [template]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleTestRun = async () => {
    let parsedTrigger: unknown;
    try {
      parsedTrigger = triggerJson.trim() ? JSON.parse(triggerJson) : {};
      setJsonError(null);
    } catch {
      setJsonError('Sample trigger input must be valid JSON.');
      return;
    }

    setRunningDryRun(true);
    setDryRunError(null);
    try {
      const res = await apiFetch<{ dryRun: TemplateDryRunResult }>(
        `/api/templates/${template.id}/test-run`,
        {
          method: 'POST',
          body: JSON.stringify({ triggerData: parsedTrigger }),
        }
      );
      setDryRunResult(res.dryRun);
    } catch (err) {
      setDryRunError(err instanceof Error ? err.message : 'Dry-run execution failed.');
    } finally {
      setRunningDryRun(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="template-preview-title"
      data-testid="template-preview-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-4 shrink-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <span>{template.category}</span>
              <span>·</span>
              <span className="tabular-nums">{template.graph.nodes.length} nodes</span>
              <span>·</span>
              <span className="tabular-nums">{template.graph.edges.length} connections</span>
            </div>
            <h2
              id="template-preview-title"
              className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100 mt-1"
            >
              {template.name}
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
              {template.description}
            </p>
            <div className="flex flex-wrap items-center gap-1.5 mt-2.5">
              {template.tags.map((tag) => (
                <span
                  key={tag}
                  className="px-2 py-0.5 text-[11px] font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#222E40] text-slate-700 dark:text-slate-300"
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close template preview"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {missingProviders.length > 0 && (
            <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                Live execution requires configuring: <strong>{missingProviders.join(', ')}</strong>. Dry-run Test Run simulates all steps safely without credentials.
              </span>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Left: Flow Nodes & Sample Input */}
            <div className="space-y-4">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
                  Workflow Structure ({template.graph.nodes.length} Steps)
                </h3>
                <ol className="space-y-2">
                  {template.graph.nodes.map((node, index) => (
                    <li
                      key={node.id}
                      className="rounded-lg border border-slate-200 dark:border-slate-700/80 bg-slate-50/60 dark:bg-[#111827]/60 px-3 py-2 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="w-5 h-5 rounded-md bg-blue-50 dark:bg-blue-950/60 text-[#2563EB] dark:text-[#60A5FA] font-semibold text-[11px] flex items-center justify-center shrink-0 tabular-nums">
                          {index + 1}
                        </span>
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900 dark:text-slate-100 truncate">
                            {node.data.label}
                          </p>
                          <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                            {node.data.nodeType}
                          </p>
                        </div>
                      </div>
                      <span className="text-[11px] text-slate-400 capitalize shrink-0">
                        {node.type}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>

              <div>
                <label
                  htmlFor="template-dry-run-input"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5"
                >
                  Simulated Trigger Input (JSON)
                </label>
                <textarea
                  id="template-dry-run-input"
                  rows={5}
                  value={triggerJson}
                  onChange={(e) => {
                    setTriggerJson(e.target.value);
                    if (jsonError) setJsonError(null);
                  }}
                  className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#2563EB]"
                />
                {jsonError && (
                  <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">{jsonError}</p>
                )}
              </div>
            </div>

            {/* Right: Dry-Run Simulation Output */}
            <div className="space-y-3" data-testid="template-dry-run-panel">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Dry-Run Simulated Output
                </h3>
                {dryRunResult && (
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    {dryRunResult.duration_ms}ms · No database writes
                  </span>
                )}
              </div>

              {dryRunError && (
                <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/30 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{dryRunError}</span>
                </div>
              )}

              {!dryRunResult && !runningDryRun && !dryRunError && (
                <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 p-6 text-center space-y-2">
                  <Play className="w-5 h-5 mx-auto text-[#2563EB] dark:text-[#60A5FA]" />
                  <p className="text-xs font-medium text-slate-700 dark:text-slate-200">
                    Preview simulated execution before creating a workflow
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Click <strong>Test Run</strong> below to run transformations and routing branches in dry-run mode.
                  </p>
                </div>
              )}

              {runningDryRun && (
                <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-6 text-center text-xs text-slate-500 dark:text-slate-400 flex items-center justify-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
                  <span>Running dry-run simulation...</span>
                </div>
              )}

              {dryRunResult && !runningDryRun && (
                <div data-testid="template-dry-run-output" className="space-y-3">
                  <div
                    className={`rounded-lg border px-3 py-2 flex items-center justify-between text-xs ${
                      dryRunResult.status === 'succeeded'
                        ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300'
                        : 'border-rose-200 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/30 text-rose-800 dark:text-rose-300'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5 font-semibold">
                      {dryRunResult.status === 'succeeded' ? (
                        <CheckCircle2 className="w-4 h-4" />
                      ) : (
                        <AlertCircle className="w-4 h-4" />
                      )}
                      <span>
                        {dryRunResult.status === 'succeeded'
                          ? 'Dry Run Succeeded'
                          : 'Dry Run Failed'}
                      </span>
                    </span>
                    <span className="tabular-nums">
                      {dryRunResult.steps.length} step(s) traced
                    </span>
                  </div>

                  {dryRunResult.error && (
                    <p className="text-xs text-rose-600 dark:text-rose-400">
                      {dryRunResult.error}
                    </p>
                  )}

                  <div className="space-y-2 max-h-56 overflow-y-auto pr-0.5">
                    {dryRunResult.steps.map((step) => (
                      <div
                        key={step.node_id}
                        className="rounded-lg border border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-[#111827] p-2.5 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {step.node_label}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 text-[11px] font-medium shrink-0 ${
                              step.status === 'succeeded'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : step.status === 'skipped'
                                  ? 'text-slate-400'
                                  : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {step.status === 'skipped' && <SkipForward className="w-3 h-3" />}
                            <span className="capitalize">
                              {step.status}
                              {step.simulated && step.status === 'succeeded' ? ' (simulated)' : ''}
                            </span>
                          </span>
                        </div>
                        {step.status !== 'skipped' && (
                          <pre className="font-mono text-[11px] text-slate-700 dark:text-slate-300 overflow-x-auto max-h-28 whitespace-pre-wrap break-all">
                            {JSON.stringify(step.output_data ?? {}, null, 2)}
                          </pre>
                        )}
                      </div>
                    ))}
                  </div>

                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                      Final Simulated Output
                    </p>
                    <pre
                      data-testid="template-dry-run-final-output"
                      className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#111827] font-mono text-[11px] text-slate-800 dark:text-slate-200 overflow-x-auto max-h-36 whitespace-pre-wrap break-all"
                    >
                      {JSON.stringify(dryRunResult.finalOutput ?? {}, null, 2)}
                    </pre>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#111827]/60 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <button
            type="button"
            data-testid="template-test-run-btn"
            onClick={handleTestRun}
            disabled={runningDryRun || creating}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-[#2563EB] text-[#2563EB] dark:text-[#60A5FA] hover:bg-blue-50/70 dark:hover:bg-blue-950/40 disabled:opacity-60 text-xs font-semibold transition-colors"
          >
            {runningDryRun ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5" />
            )}
            <span>{runningDryRun ? 'Running Test...' : 'Test Run'}</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="template-use-btn"
              disabled={creating}
              onClick={() => onUseTemplate(template.id)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors"
            >
              {creating ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Creating...</span>
                </>
              ) : (
                <>
                  <span>Use Template</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
