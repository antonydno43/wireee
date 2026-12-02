import { useCallback, useEffect, useMemo, useState } from 'react';
import { Background, Controls, ReactFlow, ReactFlowProvider } from '@xyflow/react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  Play,
  RotateCcw,
  Square,
} from 'lucide-react';
import type { ExecutionRecord, ExecutionStepRecord } from '../../core/types';
import { apiFetch } from '../../lib/api';
import { useRouter } from '../../lib/router';
import { useAppStore } from '../../stores/useAppStore';
import { AppShell } from '../../components/layout/AppShell';
import { CUSTOM_NODE_TYPES } from '../editor/CustomNodes';

export function ExecutionDetailPage({ executionId }: { executionId: string }) {
  const { navigate } = useRouter();
  const { addToast } = useAppStore();
  const [exec, setExec] = useState<ExecutionRecord | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState(false);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ execution: ExecutionRecord }>(`/api/executions/${executionId}`);
      setExec(res.execution);
      if (!selectedNodeId && res.execution.steps?.length) {
        setSelectedNodeId(res.execution.steps[0].node_id);
      }
    } catch (err) {
      addToast({ type: 'error', title: 'Failed to load execution', message: err instanceof Error ? err.message : '' });
    } finally {
      setLoading(false);
    }
  }, [executionId, addToast, selectedNodeId]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  const rfNodes = useMemo(() => {
    if (!exec?.graph_snapshot) return [];
    return exec.graph_snapshot.nodes.map((n) => {
      const step = exec.steps?.find((s) => s.node_id === n.id);
      return {
        id: n.id,
        type: n.type || 'action',
        position: n.position,
        selected: n.id === selectedNodeId,
        data: {
          ...n.data,
          execStatus: step?.status,
        },
      };
    });
  }, [exec, selectedNodeId]);

  const rfEdges = useMemo(() => {
    if (!exec?.graph_snapshot) return [];
    return exec.graph_snapshot.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      sourceHandle: e.sourceHandle || undefined,
      targetHandle: e.targetHandle || undefined,
      label: e.label,
    }));
  }, [exec]);

  const selectedStep: ExecutionStepRecord | undefined = useMemo(
    () => exec?.steps?.find((s) => s.node_id === selectedNodeId),
    [exec, selectedNodeId]
  );

  const handleAction = async (action: 'retry' | 'replay' | 'cancel') => {
    setActing(true);
    try {
      if (action === 'cancel') {
        await apiFetch(`/api/executions/${executionId}/cancel`, { method: 'POST' });
        addToast({ type: 'info', title: 'Execution cancelled' });
        loadDetail();
      } else {
        const res = await apiFetch<{ execution: ExecutionRecord }>(
          `/api/executions/${executionId}/${action}`,
          { method: 'POST' }
        );
        addToast({ type: 'success', title: action === 'retry' ? 'Execution retried' : 'Execution replayed' });
        if (action === 'replay') {
          navigate(`/executions/${res.execution.id}`);
        } else {
          setExec(res.execution);
        }
      }
    } catch (err) {
      addToast({ type: 'error', title: 'Action failed', message: err instanceof Error ? err.message : '' });
    } finally {
      setActing(false);
    }
  };

  const copyJson = (val: unknown, label: string) => {
    navigator.clipboard.writeText(JSON.stringify(val ?? {}, null, 2));
    addToast({ type: 'success', title: `${label} JSON copied` });
  };

  return (
    <AppShell
      title={exec ? `Execution · ${exec.workflow_name}` : 'Execution Inspector'}
      action={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigate('/executions')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back</span>
          </button>
          {exec && ['running', 'queued', 'waiting'].includes(exec.status) && (
            <button
              type="button"
              disabled={acting}
              onClick={() => handleAction('cancel')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-rose-600 text-white"
            >
              <Square className="w-3.5 h-3.5" />
              <span>Cancel</span>
            </button>
          )}
          {exec && (exec.status === 'failed' || exec.status === 'waiting') && (
            <button
              type="button"
              disabled={acting}
              onClick={() => handleAction('retry')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-[#2563EB] text-white"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{exec.status === 'waiting' ? 'Resume Now' : 'Retry from Failure'}</span>
            </button>
          )}
          {exec && (
            <button
              type="button"
              disabled={acting}
              onClick={() => handleAction('replay')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700"
            >
              <Play className="w-3.5 h-3.5" />
              <span>Replay</span>
            </button>
          )}
        </div>
      }
    >
      {loading || !exec ? (
        <div className="h-96 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#1B2434] animate-pulse" />
      ) : (
        <div className="space-y-5">
          {/* Summary Bar */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] p-4 flex flex-wrap items-center justify-between gap-4 text-sm">
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-1.5 font-semibold">
                {exec.status === 'succeeded' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-rose-600" />
                )}
                <span className="capitalize">{exec.status}</span>
              </div>
              <span className="text-xs text-slate-500 tabular-nums">
                Trigger: {exec.trigger_type} · Duration: {exec.duration_ms ?? 0}ms · Steps: {exec.steps?.length || 0}
              </span>
            </div>
            <button
              type="button"
              onClick={() => navigate(`/workflows/${exec.workflow_id}/editor`)}
              className="text-xs font-medium text-[#2563EB] hover:underline"
            >
              Open Workflow Editor →
            </button>
          </div>

          {exec.error && (
            <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-4 text-sm text-rose-700 dark:text-rose-300">
              <p className="font-semibold">Execution Error</p>
              <p className="mt-1 font-mono text-xs">{exec.error.message}</p>
            </div>
          )}

          {/* Graph + Step Inspector Split */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-7 h-[420px] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#1B2434] overflow-hidden">
              <ReactFlowProvider>
                <ReactFlow
                  nodes={rfNodes}
                  edges={rfEdges}
                  nodeTypes={CUSTOM_NODE_TYPES}
                  onNodeClick={(_e, n) => setSelectedNodeId(n.id)}
                  nodesDraggable={false}
                  nodesConnectable={false}
                  fitView
                >
                  <Background gap={20} size={1} />
                  <Controls showInteractive={false} />
                </ReactFlow>
              </ReactFlowProvider>
            </div>

            <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] p-4 flex flex-col max-h-[420px]">
              <h2 className="font-display text-sm font-semibold mb-3">
                {selectedStep ? `${selectedStep.node_label} (${selectedStep.status})` : 'Select a node'}
              </h2>
              {selectedStep ? (
                <div className="flex-1 overflow-y-auto space-y-3 text-xs">
                  <div className="text-slate-500 tabular-nums">
                    Type: {selectedStep.node_type} · Attempt: {selectedStep.attempt_number} · Duration: {selectedStep.duration_ms ?? 0}ms
                  </div>

                  {selectedStep.error && (
                    <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 font-mono">
                      {selectedStep.error.message}
                    </div>
                  )}

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-semibold">Input JSON</span>
                      <button
                        type="button"
                        onClick={() => copyJson(selectedStep.input_data, 'Input')}
                        className="inline-flex items-center gap-1 text-[#2563EB] hover:underline"
                      >
                        <Copy className="w-3 h-3" /> Copy
                      </button>
                    </div>
                    <pre className="p-2.5 rounded-lg bg-slate-50 dark:bg-[#111827] border border-slate-200 dark:border-slate-800 font-mono text-[11px] overflow-x-auto max-h-36">
                      {JSON.stringify(selectedStep.input_data, null, 2)}
                    </pre>
                  </div>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="font-semibold">Output JSON</span>
                      <button
                        type="button"
                        onClick={() => copyJson(selectedStep.output_data, 'Output')}
                        className="inline-flex items-center gap-1 text-[#2563EB] hover:underline"
                      >
                        <Copy className="w-3 h-3" /> Copy
                      </button>
                    </div>
                    <pre className="p-2.5 rounded-lg bg-slate-50 dark:bg-[#111827] border border-slate-200 dark:border-slate-800 font-mono text-[11px] overflow-x-auto max-h-40">
                      {JSON.stringify(selectedStep.output_data, null, 2)}
                    </pre>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-500">Click any node in the diagram to inspect its payload.</p>
              )}
            </div>
          </div>

          {/* Execution Event Timeline */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] p-5">
            <h2 className="font-display text-sm font-semibold mb-3">Execution Logs</h2>
            <div className="space-y-1.5 font-mono text-xs max-h-60 overflow-y-auto">
              {(exec.events || []).map((ev) => (
                <div key={ev.id} className="flex gap-3 py-1 border-b border-slate-100 dark:border-slate-800/60">
                  <span className="text-slate-400 shrink-0 tabular-nums">
                    {new Date(ev.created_at).toLocaleTimeString()}
                  </span>
                  <span
                    className={
                      ev.severity === 'error'
                        ? 'text-rose-600'
                        : ev.severity === 'warn'
                          ? 'text-amber-600'
                          : 'text-slate-700 dark:text-slate-300'
                    }
                  >
                    {ev.message}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
