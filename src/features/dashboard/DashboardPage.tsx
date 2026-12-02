import { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Plug,
  Plus,
  Star,
  XCircle,
} from 'lucide-react';
import { WORKFLOW_TEMPLATES } from '../../core/templates';
import { apiFetch } from '../../lib/api';
import { useRouter } from '../../lib/router';
import { useAppStore } from '../../stores/useAppStore';
import { AppShell } from '../../components/layout/AppShell';
import { DashboardStats } from './DashboardStats';
import { FeaturedTemplates } from './FeaturedTemplates';

interface DashboardData {
  metrics: {
    totalWorkflows: number;
    activeWorkflows: number;
    inactiveWorkflows: number;
    totalExecutions: number;
    successfulExecutions: number;
    failedExecutions: number;
    runningExecutions: number;
    successRate: number;
  };
  activityChart: Array<{ day: string; total?: number; succeeded: number; failed: number }>;
  recentExecutions: Array<{
    id: string;
    workflow_id: string;
    workflow_name: string;
    trigger_type: string;
    status: string;
    started_at: string | null;
    duration_ms: number | null;
  }>;
  recentWorkflows: Array<{
    id: string;
    name: string;
    status: string;
    is_favorite: number;
    updated_at: string;
  }>;
  favoriteWorkflows: Array<{ id: string; name: string; status: string }>;
  connections: Array<{
    id: string;
    provider: string;
    connection_name: string;
    connection_status: string;
  }>;
  usage: {
    execution_count: number;
    node_operation_count: number;
  };
  plan: {
    name: string;
    limits: { maxWorkflows: number; maxMonthlyExecutions: number };
  };
}

export function DashboardPage() {
  const { navigate } = useRouter();
  const { addToast } = useAppStore();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [creatingTemplateId, setCreatingTemplateId] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<DashboardData>('/api/dashboard')
      .then(setData)
      .catch((err) => {
        addToast({ type: 'error', title: 'Failed to load dashboard', message: err.message });
      })
      .finally(() => setLoading(false));
  }, [addToast]);

  const handleCreateFromTemplate = async (templateId?: string) => {
    if (creating || creatingTemplateId) return;
    if (templateId) {
      setCreatingTemplateId(templateId);
    } else {
      setCreating(true);
    }
    try {
      const tpl = WORKFLOW_TEMPLATES.find((t) => t.id === templateId);
      const res = await apiFetch<{ id: string }>('/api/workflows', {
        method: 'POST',
        body: JSON.stringify({
          name: tpl ? tpl.name : 'Untitled Automation',
          description: tpl ? tpl.description : '',
          tags: tpl ? tpl.tags : [],
          graph: tpl?.graph,
        }),
      });
      if (tpl) {
        addToast({ type: 'success', title: `Created "${tpl.name}"` });
      }
      navigate(`/workflows/${res.id}/editor`);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Could not create workflow',
        message: err instanceof Error ? err.message : 'Unknown error',
      });
    } finally {
      setCreating(false);
      setCreatingTemplateId(null);
    }
  };

  return (
    <AppShell
      title="Dashboard"
      action={
        <button
          type="button"
          onClick={() => handleCreateFromTemplate()}
          disabled={creating}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white text-sm font-medium whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>{creating ? 'Creating...' : 'Create Workflow'}</span>
        </button>
      }
    >
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 rounded-xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-[#1B2434] animate-pulse" />
          ))}
        </div>
      ) : data ? (
        <div className="space-y-6">
          {/* KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-[#1B2434] p-5">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Workflows</p>
              <div className="mt-2 flex items-baseline justify-between">
                <p className="text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                  {data.metrics.totalWorkflows}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {data.metrics.activeWorkflows} active · {data.metrics.inactiveWorkflows} inactive
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-[#1B2434] p-5">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Total Executions</p>
              <div className="mt-2 flex items-baseline justify-between">
                <p className="text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                  {data.metrics.totalExecutions}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {data.metrics.runningExecutions} running/waiting
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-[#1B2434] p-5">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Success Rate</p>
              <div className="mt-2 flex items-baseline justify-between">
                <p className="text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                  {data.metrics.successRate}%
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {data.metrics.successfulExecutions} passed · {data.metrics.failedExecutions} failed
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-[#1B2434] p-5">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Monthly Usage ({data.plan.name})
              </p>
              <div className="mt-2 flex items-baseline justify-between">
                <p className="text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                  {data.usage.execution_count}
                  <span className="text-sm font-normal text-slate-500"> / {data.plan.limits.maxMonthlyExecutions}</span>
                </p>
                <button
                  type="button"
                  onClick={() => navigate('/billing')}
                  className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                >
                  Plan details
                </button>
              </div>
            </div>
          </div>

          {/* Empty state starter banner if zero workflows */}
          {data.metrics.totalWorkflows === 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#1B2434] p-6">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
                    Start your first automation workflow
                  </h2>
                  <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
                    Build from a blank canvas or launch a pre-wired template ready for live execution.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {WORKFLOW_TEMPLATES.slice(0, 3).map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => handleCreateFromTemplate(tpl.id)}
                      className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:border-[#2563EB] hover:text-[#2563EB] transition-colors"
                    >
                      Use: {tpl.name}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Chart & Connection Health */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2">
              <DashboardStats activityChart={data.activityChart} />
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-[#1B2434] p-5 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between mb-4">
                  <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                    Connection Health
                  </h2>
                  <button
                    type="button"
                    onClick={() => navigate('/connections')}
                    className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                  >
                    Manage
                  </button>
                </div>
                {data.connections.length === 0 ? (
                  <div className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">
                    <Plug className="w-6 h-6 mx-auto mb-2 opacity-60" />
                    <p>No external connections saved yet.</p>
                  </div>
                ) : (
                  <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                    {data.connections.slice(0, 5).map((c) => (
                      <li key={c.id} className="py-2.5 flex items-center justify-between gap-2 text-sm">
                        <div className="min-w-0">
                          <p className="font-medium text-slate-900 dark:text-slate-100 truncate">
                            {c.connection_name}
                          </p>
                          <p className="text-xs text-slate-500 dark:text-slate-400">{c.provider}</p>
                        </div>
                        <span
                          className={`text-xs font-medium inline-flex items-center gap-1 shrink-0 ${
                            c.connection_status === 'connected'
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-amber-600 dark:text-amber-400'
                          }`}
                        >
                          {c.connection_status === 'connected' ? (
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          ) : (
                            <XCircle className="w-3.5 h-3.5" />
                          )}
                          {c.connection_status === 'connected' ? 'Connected' : 'Setup Needed'}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {data.favoriteWorkflows.length > 0 && (
                <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mb-2">
                    Favorite Workflows
                  </p>
                  <div className="space-y-1.5">
                    {data.favoriteWorkflows.slice(0, 3).map((fw) => (
                      <button
                        key={fw.id}
                        type="button"
                        onClick={() => navigate(`/workflows/${fw.id}/editor`)}
                        className="w-full flex items-center justify-between text-left text-sm py-1 hover:text-[#2563EB]"
                      >
                        <span className="flex items-center gap-1.5 truncate">
                          <Star className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                          <span className="truncate">{fw.name}</span>
                        </span>
                        <ArrowUpRight className="w-3.5 h-3.5 shrink-0 opacity-60" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Recent Workflows & Recent Executions */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-[#1B2434] p-5">
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-display text-base font-semibold">Recently Modified Workflows</h2>
                <button
                  type="button"
                  onClick={() => navigate('/workflows')}
                  className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                >
                  View all
                </button>
              </div>
              {data.recentWorkflows.length === 0 ? (
                <p className="text-sm text-slate-500 py-6 text-center">No workflows yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.recentWorkflows.map((wf) => (
                    <div key={wf.id} className="py-3 flex items-center justify-between gap-3">
                      <button
                        type="button"
                        onClick={() => navigate(`/workflows/${wf.id}/editor`)}
                        className="text-left min-w-0 flex-1 group"
                      >
                        <p className="text-sm font-medium text-slate-900 dark:text-slate-100 group-hover:text-[#2563EB] truncate">
                          {wf.name}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                          {wf.status} · Updated {new Date(wf.updated_at).toLocaleDateString()}
                        </p>
                      </button>
                      <button
                        type="button"
                        onClick={() => navigate(`/workflows/${wf.id}/editor`)}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                      >
                        Open Editor
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-[#1B2434] p-5">
              <div className="flex items-center justify-between mb-4">
                <h2 className="font-display text-base font-semibold">Recent Executions</h2>
                <button
                  type="button"
                  onClick={() => navigate('/executions')}
                  className="text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                >
                  View all
                </button>
              </div>
              {data.recentExecutions.length === 0 ? (
                <p className="text-sm text-slate-500 py-6 text-center">No executions recorded yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.recentExecutions.map((ex) => (
                    <button
                      key={ex.id}
                      type="button"
                      onClick={() => navigate(`/executions/${ex.id}`)}
                      className="w-full py-3 flex items-center justify-between gap-3 text-left hover:bg-slate-50/70 dark:hover:bg-slate-800/40 px-2 rounded-lg transition-colors"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                          {ex.workflow_name}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                          {ex.trigger_type} · {ex.duration_ms ?? 0}ms
                        </p>
                      </div>
                      <span
                        className={`text-xs font-medium inline-flex items-center gap-1 shrink-0 ${
                          ex.status === 'succeeded'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : ex.status === 'failed'
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {ex.status === 'succeeded' && <CheckCircle2 className="w-3.5 h-3.5" />}
                        {ex.status === 'failed' && <XCircle className="w-3.5 h-3.5" />}
                        {ex.status !== 'succeeded' && ex.status !== 'failed' && (
                          <Clock className="w-3.5 h-3.5" />
                        )}
                        <span className="capitalize">{ex.status}</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Featured Templates Section */}
          <FeaturedTemplates
            connections={data.connections}
            creatingTemplateId={creatingTemplateId}
            onSelectTemplate={(tplId) => handleCreateFromTemplate(tplId)}
            onBrowseAll={() => navigate('/templates')}
          />
        </div>
      ) : null}
    </AppShell>
  );
}
