import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { useRouter } from '../../lib/router';

/**
 * PUBLIC APPROVAL GATE DECISION VIEW (Feature: Approval Gates)
 *
 * Reached via the approve/reject links in the gate email:
 * `/#/gate/<raw-token>?action=approve|reject`. No login required —
 * the token IS the authorization. Logged-in users can also decide
 * from the Gates panel in the editor/execution views.
 */

interface GateInfo {
  gateId: string;
  workflow_name: string;
  node_label: string;
  approver_email: string;
  note: string;
  status: string;
  execution_status: string;
}

export function GateDecisionPage({ rawToken }: { rawToken: string }) {
  const { navigate } = useRouter();
  const [gate, setGate] = useState<GateInfo | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [decided, setDecided] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await apiFetch<{ gate: GateInfo }>(
          `/api/gates/${encodeURIComponent(rawToken)}/info`
        );
        if (!cancelled) setGate(data.gate);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'This approval link is invalid.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [rawToken]);

  const decide = async (decision: 'approve' | 'reject') => {
    setSubmitting(true);
    setError('');
    try {
      const res = await apiFetch<{ ok: boolean; execution_status: string }>(
        `/api/gates/${encodeURIComponent(rawToken)}/decide`,
        {
          method: 'POST',
          body: JSON.stringify({ decision }),
        }
      );
      setDecided(decision);
      if (res.ok) {
        setTimeout(() => navigate('/login', true), 2500);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Decision failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fs-canvas min-h-screen text-ink">
      <div className="mx-auto max-w-lg px-4 py-12">
        <div className="fs-panel p-6 sm:p-8">
          <p className="text-xs font-semibold uppercase tracking-widest text-amber-600 dark:text-amber-400">
            Flow Studio — Approval Gate
          </p>

          {loading && <p className="mt-6 text-sm text-slate-500 dark:text-slate-400">Loading gate...</p>}

          {error && (
            <div className="mt-6">
              <h1 className="text-xl font-semibold">Link unavailable</h1>
              <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{error}</p>
            </div>
          )}

          {gate && !decided && (
            <>
              <h1 className="mt-3 text-2xl font-bold font-display">{gate.node_label}</h1>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                Workflow: <span className="font-semibold">{gate.workflow_name}</span>
              </p>
              {gate.note && (
                <p className="fs-chip mt-4 p-3 text-sm">“{gate.note}”</p>
              )}
              <p className="mt-4 text-sm">
                {gate.status === 'pending'
                  ? 'This workflow run is paused and waiting for your decision.'
                  : `This gate was already ${gate.status}.`}
              </p>
              {gate.status === 'pending' && (
                <div className="mt-6 grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => decide('approve')}
                    className="fs-raised rounded-xl px-4 py-2.5 text-sm font-semibold text-emerald-700 dark:text-emerald-300"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => decide('reject')}
                    className="fs-raised rounded-xl px-4 py-2.5 text-sm font-semibold text-rose-700 dark:text-rose-300"
                  >
                    Reject
                  </button>
                </div>
              )}
            </>
          )}

          {decided && (
            <div className="mt-6">
              <h1 className="text-xl font-semibold">
                {decided === 'approve' ? 'Approved — workflow resuming' : 'Rejected — run cancelled'}
              </h1>
              <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
                You can close this window now.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
