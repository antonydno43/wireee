import { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  Braces,
  CheckCircle2,
  Copy,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import { resolveTemplateString } from '../../core/expression-engine';
import type { ExecutionRecord, WorkflowEdge, WorkflowNode } from '../../core/types';
import { useAppStore } from '../../stores/useAppStore';
import {
  buildVariableInspectorState,
  type OutputDataSource,
} from './variableInspectorUtils';

interface VariableInspectorPanelProps {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  selectedNodeId: string | null;
  previousSelectedNodeId: string | null;
  lastExecution: ExecutionRecord | null;
  nodeTestOutputs: Record<string, unknown>;
  variables: Record<string, unknown>;
  onSelectNode: (nodeId: string) => void;
  onClose: () => void;
}

const SOURCE_LABELS: Record<OutputDataSource, string> = {
  live_execution: 'Live execution',
  node_test: 'Node test',
  sample_preview: 'Sample preview',
};

const RELATION_LABELS = {
  previous_selection: 'Previously selected',
  upstream_node: 'Upstream node',
  trigger_fallback: 'Trigger node',
} as const;

function formatValue(val: unknown): string {
  if (val === undefined) return 'undefined';
  if (val === null) return 'null';
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export function VariableInspectorPanel({
  nodes,
  edges,
  selectedNodeId,
  previousSelectedNodeId,
  lastExecution,
  nodeTestOutputs,
  variables,
  onSelectNode,
  onClose,
}: VariableInspectorPanelProps) {
  const { addToast } = useAppStore();
  const [sandboxExpr, setSandboxExpr] = useState('');
  const [outputTab, setOutputTab] = useState<'previous' | 'trigger'>('previous');

  const inspectorState = useMemo(
    () =>
      buildVariableInspectorState({
        nodes,
        edges,
        selectedNodeId,
        previousSelectedNodeId,
        lastExecution,
        nodeTestOutputs,
        variables,
      }),
    [
      nodes,
      edges,
      selectedNodeId,
      previousSelectedNodeId,
      lastExecution,
      nodeTestOutputs,
      variables,
    ]
  );

  const selectedNode = useMemo(
    () => (selectedNodeId ? nodes.find((n) => n.id === selectedNodeId) || null : null),
    [nodes, selectedNodeId]
  );

  const sandboxResult = useMemo(() => {
    const trimmed = sandboxExpr.trim();
    if (!trimmed) return null;
    const normalized = trimmed.includes('{{') ? trimmed : `{{${trimmed}}}`;
    return resolveTemplateString(normalized, inspectorState.scope);
  }, [sandboxExpr, inspectorState.scope]);

  const handleCopyToken = (tokenPath: string) => {
    const expr = `{{${tokenPath}}}`;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(expr).catch(() => {});
    }
    addToast({ type: 'success', title: `Copied ${expr}` });
  };

  const activeDataSource =
    outputTab === 'previous' && inspectorState.inspectedPrevious
      ? inspectorState.inspectedPrevious
      : null;

  const activeFields =
    outputTab === 'previous' && activeDataSource
      ? activeDataSource.fields
      : inspectorState.triggerData.fields;

  const activeJson =
    outputTab === 'previous' && activeDataSource
      ? activeDataSource.output
      : inspectorState.triggerData.output;

  return (
    <div
      data-testid="variable-inspector-panel"
      className="flex flex-col h-full bg-white/95 dark:bg-[#1B2434]/95"
    >
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Braces className="w-4 h-4 text-[#2563EB] dark:text-[#60A5FA] shrink-0" />
          <div className="min-w-0">
            <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
              Variable Inspector
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {selectedNode ? selectedNode.data.label : 'No node selected'}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close variable inspector"
          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800">
        {/* Section 1: Real-Time Mapped Expressions */}
        <section className="p-4 space-y-2.5" aria-label="Mapped expressions">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Mapped Expressions
            </h3>
            {selectedNode && (
              <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {inspectorState.evaluatedExpressions.length} active
              </span>
            )}
          </div>

          {!selectedNode ? (
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              Select a node on the canvas to evaluate its mapped <code className="font-mono">{'{{...}}'}</code> expressions in real time.
            </p>
          ) : inspectorState.evaluatedExpressions.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-200 dark:border-slate-700 p-3 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              No <code className="font-mono text-slate-700 dark:text-slate-200">{'{{...}}'}</code> expressions configured on{' '}
              <span className="font-medium text-slate-700 dark:text-slate-200">
                {selectedNode.data.label}
              </span>
              . Click any expression token below to copy and map it.
            </div>
          ) : (
            <div className="space-y-2">
              {inspectorState.evaluatedExpressions.map((entry) => {
                const hasErrors = entry.errors.length > 0;
                const hasWarnings = entry.warnings.length > 0;
                return (
                  <div
                    key={entry.fieldPath}
                    data-testid={`evaluated-expr-${entry.fieldKey}`}
                    className={`rounded-lg border p-2.5 space-y-1.5 ${
                      hasErrors
                        ? 'border-rose-200 dark:border-rose-800 bg-rose-50/50 dark:bg-rose-950/30'
                        : 'border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-[#111827]/70'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-medium text-slate-700 dark:text-slate-200 truncate">
                        {entry.fieldLabel}
                      </span>
                      {hasErrors ? (
                        <AlertCircle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                      ) : hasWarnings ? (
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      )}
                    </div>

                    <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 break-all">
                      {entry.template}
                    </div>

                    <div className="pt-1 border-t border-slate-200/70 dark:border-slate-800">
                      {hasErrors ? (
                        <p className="text-[11px] text-rose-600 dark:text-rose-400">
                          {entry.errors[0]}
                        </p>
                      ) : (
                        <>
                          <div className="font-mono text-xs text-emerald-700 dark:text-emerald-400 break-all">
                            {formatValue(entry.value)}
                          </div>
                          {hasWarnings && (
                            <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                              {entry.warnings[0].message}
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Section 2: Live Expression Sandbox */}
        <section className="p-4 space-y-2" aria-label="Expression sandbox">
          <div className="flex items-center gap-1.5">
            <Terminal className="w-3.5 h-3.5 text-slate-400" />
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Live Expression Evaluator
            </h3>
          </div>
          <div className="relative">
            <input
              type="text"
              aria-label="Live expression evaluator"
              value={sandboxExpr}
              onChange={(e) => setSandboxExpr(e.target.value)}
              placeholder="{{trigger.body.amount * 2}}"
              className="w-full pr-7 pl-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#2563EB]"
            />
            {sandboxExpr && (
              <button
                type="button"
                onClick={() => setSandboxExpr('')}
                aria-label="Clear expression evaluator"
                className="absolute right-2 top-1.5 p-0.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {sandboxResult && (
            <div
              data-testid="sandbox-eval-output"
              className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#111827] px-2.5 py-2 text-xs font-mono break-all"
            >
              {sandboxResult.errors.length > 0 ? (
                <span className="text-rose-600 dark:text-rose-400">
                  {sandboxResult.errors[0]}
                </span>
              ) : (
                <span className="text-emerald-700 dark:text-emerald-400">
                  {formatValue(sandboxResult.value)}
                </span>
              )}
            </div>
          )}
        </section>

        {/* Section 3: Previous Selected Node Output */}
        <section className="p-4 space-y-3" aria-label="Previous node output">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Node Output Data
            </h3>
            <div
              role="tablist"
              aria-label="Output source"
              className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-50 dark:bg-[#111827]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={outputTab === 'previous'}
                onClick={() => setOutputTab('previous')}
                className={`px-2 py-0.5 text-[11px] font-medium rounded-md transition-colors ${
                  outputTab === 'previous'
                    ? 'bg-white dark:bg-[#222E40] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                Previous Node
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={outputTab === 'trigger'}
                onClick={() => setOutputTab('trigger')}
                className={`px-2 py-0.5 text-[11px] font-medium rounded-md transition-colors ${
                  outputTab === 'trigger'
                    ? 'bg-white dark:bg-[#222E40] text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                Trigger
              </button>
            </div>
          </div>

          {outputTab === 'previous' && activeDataSource ? (
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="min-w-0">
                <button
                  type="button"
                  onClick={() => onSelectNode(activeDataSource.node.id)}
                  className="inline-flex items-center gap-1 font-semibold text-slate-900 dark:text-slate-100 hover:text-[#2563EB] dark:hover:text-[#60A5FA] truncate max-w-full"
                  title="Jump to this node"
                >
                  <span className="truncate">{activeDataSource.node.data.label}</span>
                  <ArrowUpRight className="w-3 h-3 shrink-0" />
                </button>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {RELATION_LABELS[activeDataSource.relation]} · {SOURCE_LABELS[activeDataSource.source]}
                </p>
              </div>
            </div>
          ) : (
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              Trigger Payload · {SOURCE_LABELS[inspectorState.triggerData.source]}
            </div>
          )}

          {/* Clickable Field Paths */}
          {activeFields.length > 0 && (
            <div className="space-y-1">
              <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1">
                <Sparkles className="w-3 h-3 text-[#2563EB] dark:text-[#60A5FA]" />
                Click any path to copy expression
              </p>
              <div className="max-h-40 overflow-y-auto space-y-1 pr-0.5">
                {activeFields.map((field) => (
                  <button
                    key={field.path}
                    type="button"
                    onClick={() => handleCopyToken(field.path)}
                    className="w-full flex items-center justify-between gap-2 text-left px-2 py-1.5 rounded-md border border-slate-200/70 dark:border-slate-700/70 hover:border-[#2563EB] bg-slate-50/50 dark:bg-[#111827]/50 text-[11px] group"
                  >
                    <div className="min-w-0">
                      <code className="block font-mono text-[#2563EB] dark:text-[#60A5FA] truncate">
                        {`{{${field.path}}}`}
                      </code>
                      <span className="block text-[10px] text-slate-500 dark:text-slate-400 truncate">
                        {field.preview}
                      </span>
                    </div>
                    <Copy className="w-3 h-3 text-slate-400 group-hover:text-[#2563EB] shrink-0" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Raw JSON Output */}
          <div className="space-y-1">
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              JSON Output
            </p>
            <pre
              data-testid="previous-node-json"
              className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#111827] font-mono text-[11px] text-slate-800 dark:text-slate-200 overflow-x-auto max-h-56 whitespace-pre-wrap break-all"
            >
              {JSON.stringify(activeJson ?? {}, null, 2)}
            </pre>
          </div>
        </section>
      </div>
    </div>
  );
}
