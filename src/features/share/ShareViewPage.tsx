import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import type { WorkflowGraph } from '../../core/types';
import { useRouter } from '../../lib/router';

/**
 * PUBLIC SHARING LINK VIEW (Feature: Public Sharing Links)
 *
 * Read-only, link-accessible workflow snapshot view. Anyone with the share
 * token can view the workflow graph + (optionally) execution stats — no
 * account, no login. Shares are created from the editor's Share modal
 * (POST /api/workflows/:id/share) and can be revoked anytime.
 */

interface SharePayload {
  share: {
    token: string;
    workflow_name: string;
    description: string;
    created_at: string;
    allow_execution_stats: boolean;
  };
  graph: WorkflowGraph;
  stats: { total: number; succeeded: number; failed: number } | null;
}

export function ShareViewPage({ shareToken }: { shareToken: string }) {
  const { navigate } = useRouter();
  const [data, setData] = useState<SharePayload | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const payload = await apiFetch<SharePayload>(`/api/shares/${encodeURIComponent(shareToken)}`);
        if (!cancelled) setData(payload);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : 'This share link is invalid or revoked.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [shareToken]);

  return (
    <div className="fs-canvas min-h-screen text-ink">
      <div className="mx-auto max-w-4xl px-4 sm:px-6 py-10">
        <div className="fs-panel p-6 sm:p-8">
          <p className="text-xs font-semibold uppercase tracking-widest text-emerald-700 dark:text-emerald-400">
            Flow Studio — Shared Workflow
          </p>

          {loading && <p className="mt-6 text-sm text-slate-500 dark:text-slate-400">Loading shared workflow...</p>}

          {error && (
            <div className="mt-6">
              <h1 className="text-xl font-semibold">Link unavailable</h1>
              <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{error}</p>
            </div>
          )}

          {data && (
            <>
              <h1 className="mt-3 text-2xl font-bold font-display">{data.share.workflow_name}</h1>
              {data.share.description && (
                <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{data.share.description}</p>
              )}
              <pre className="fs-inset mt-6 max-h-[60vh] overflow-auto rounded-xl p-4 text-xs leading-relaxed">
                {JSON.stringify(data.graph, null, 2)}
              </pre>
              {data.stats && (
                <div className="mt-6 grid grid-cols-3 gap-3 text-center">
                  <div className="fs-chip p-3">
                    <p className="text-lg font-bold">{data.stats.total}</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">Runs</p>
                  </div>
                  <div className="fs-chip p-3">
                    <p className="text-lg font-bold text-emerald-600 dark:text-emerald-400">{data.stats.succeeded}</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">Succeeded</p>
                  </div>
                  <div className="fs-chip p-3">
                    <p className="text-lg font-bold text-rose-600 dark:text-rose-400">{data.stats.failed}</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">Failed</p>
                  </div>
                </div>
              )}
            </>
          )}

          <div className="mt-8 flex items-center gap-3">
            <button
              type="button"
              onClick={() => navigate('/login', true)}
              className="fs-raised rounded-xl px-4 py-2 text-sm font-semibold"
            >
              Build your own for free
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
