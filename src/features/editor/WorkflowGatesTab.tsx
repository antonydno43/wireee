import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

/**
 * APPROVAL GATES PANEL (Feature: Approval Gates)
 *
 * Bottom-tab panel of the workflow editor: lists the pending approval gates
 * of the current workflow, lets logged-in users approve/reject inline
 * (POST /api/gates/:id/decide) and shows recently decided gates faded.
 * Approvers without an account use the emailed token links (GateDecisionPage).
 */

interface GateRecord {
  id: string;
  execution_id: string;
  workflow_id: string;
  workflow_name: string;
  node_id: string;
  node_label: string;
  status: 'pending' | 'approved' | 'rejected';
  approver_email: string;
  note: string;
  created_at: string;
  decided_at: string | null;
}

interface DecidedGateEntry {
  gate: GateRecord;
  decision: 'approve' | 'reject';
  decidedAt: string;
}

interface WorkflowGatesTabProps {
  workflowId: string;
  onSelectNode?: (nodeId: string) => void;
  onOpenExecution?: (executionId: string) => void;
}

export function WorkflowGatesTab({
  workflowId,
  onSelectNode,
  onOpenExecution,
}: WorkflowGatesTabProps) {
  const { addToast } = useAppStore();
  const [gates, setGates] = useState<GateRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [decisionNotes, setDecisionNotes] = useState<Record<string, string>>({});
  const [decidedRecent, setDecidedRecent] = useState<DecidedGateEntry[]>([]);

  const loadGates = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiFetch<{ gates: GateRecord[] }>('/api/gates?status=pending');
      setGates((data.gates || []).filter((g) => g.workflow_id === workflowId));
    } catch {
      setGates([]);
    } finally {
      setLoading(false);
    }
  }, [workflowId]);

  useEffect(() => {
    loadGates();
  }, [loadGates]);

  const decide = async (gate: GateRecord, decision: 'approve' | 'reject') => {
    setDecidingId(gate.id);
    try {
      const note = (decisionNotes[gate.id] || '').trim();
      const res = await apiFetch<{ ok: boolean; execution_status: string }>(
        `/api/gates/${encodeURIComponent(gate.id)}/decide`,
        {
          method: 'POST',
          body: JSON.stringify({ decision, note: note || undefined }),
        }
      );
      addToast({
        type: decision === 'approve' ? 'success' : 'info',
        title:
          decision === 'approve'
            ? 'Gate approved — workflow resumed'
            : 'Gate rejected — run cancelled',
        message: `Execution ${res.execution_status || 'updated'}`,
      });
      setGates((prev) => prev.filter((g) => g.id !== gate.id));
      setDecidedRecent((prev) =>
        [
          { gate, decision, decidedAt: new Date().toISOString() },
          ...prev.filter((d) => d.gate.id !== gate.id),
        ].slice(0, 5)
      );
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Gate decision failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setDecidingId(null);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0" data-testid="workflow-gates-tab">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-2 pb-2.5 mb-2 border-b fs-border shrink-0">
        <div className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">
          <Clock className="w-3.5 h-3.5 text-amber-500" />
          <span>
            Pending approval gates
            {gates.length > 0 && (
              <span className="ml-1.5 px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 tabular-nums">
                {gates.length}
              </span>
            )}
          </span>
        </div>
        <button
          type="button"
          onClick={loadGates}
          aria-label="Refresh approval gates"
          title="Refresh gates"
          className="inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-medium rounded-md border fs-border text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <RefreshCw className="w-3 h-3" />
          <span>Refresh</span>
        </button>
      </div>

      {/* Pending Gates */}
      <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-1">
        {loading ? (
          <div className="h-full flex items-center justify-center text-xs text-slate-500 dark:text-slate-400">
            <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            Loading approval gates...
          </div>
        ) : gates.length === 0 && decidedRecent.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center py-6 text-xs text-slate-500 dark:text-slate-400">
            <Clock className="w-6 h-6 mb-2 text-amber-400" />
            <p>
              No pending approval gates. Add an Approval Gate node to pause runs for manual
              sign-off.
            </p>
          </div>
        ) : (
          <>
            {gates.map((gate) => {
              const isDeciding = decidingId === gate.id;
              return (
                <div
                  key={gate.id}
                  data-testid={`gate-card-${gate.id}`}
                  className="rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50/60 dark:bg-amber-950/25 p-2.5 space-y-2"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <button
                        type="button"
                        onClick={() => onSelectNode?.(gate.node_id)}
                        className="text-left text-xs font-semibold text-slate-900 dark:text-slate-100 hover:text-accent truncate"
                        title="Focus gate node on canvas"
                      >
                        {gate.node_label || 'Approval Gate'}
                      </button>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        Waiting for <span className="font-medium">{gate.approver_email || '—'}</span>
                        {gate.note ? ` · “${gate.note}”` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="tabular-nums">{new Date(gate.created_at).toLocaleString()}</span>
                      <button
                        type="button"
                        onClick={() => onOpenExecution?.(gate.execution_id)}
                        className="inline-flex items-center gap-1 text-accent hover:underline"
                        title="Open execution inspector"
                      >
                        <span className="font-mono">{gate.execution_id.slice(0, 8)}</span>
                        <ExternalLink className="w-3 h-3" />
                      </button>
                    </div>
                  </div>

                  <input
                    type="text"
                    value={decisionNotes[gate.id] || ''}
                    onChange={(e) =>
                      setDecisionNotes((prev) => ({ ...prev, [gate.id]: e.target.value }))
                    }
                    placeholder="Optional note for the execution log…"
                    aria-label={`Decision note for ${gate.node_label || 'gate'}`}
                    className="w-full px-2.5 py-1.5 text-[11px] rounded-md fs-inset"
                  />

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={decidingId !== null}
                      onClick={() => decide(gate, 'approve')}
                      data-testid={`gate-approve-${gate.id}`}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-11 px-3 py-1.5 text-xs font-semibold rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{isDeciding ? 'Deciding...' : 'Approve'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={decidingId !== null}
                      onClick={() => decide(gate, 'reject')}
                      data-testid={`gate-reject-${gate.id}`}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 min-h-11 px-3 py-1.5 text-xs font-semibold rounded-md border border-rose-300 dark:border-rose-700 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 disabled:opacity-60"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>Reject</span>
                    </button>
                  </div>
                </div>
              );
            })}

            {decidedRecent.length > 0 && (
              <div className="pt-2 space-y-1.5 opacity-55" data-testid="gates-recently-decided">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
                  Recently decided
                </p>
                {decidedRecent.map(({ gate, decision }) => (
                  <div
                    key={gate.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border fs-border px-2.5 py-1.5 text-[11px]"
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      {decision === 'approve' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                      )}
                      <span className="font-medium truncate">{gate.node_label || 'Approval Gate'}</span>
                    </span>
                    <span className="text-slate-400 shrink-0">
                      {decision === 'approve' ? 'Approved' : 'Rejected'} ·{' '}
                      {new Date(gate.created_at).toLocaleTimeString()}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
