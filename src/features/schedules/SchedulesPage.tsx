import { useCallback, useEffect, useState } from 'react';
import {
  Clock,
  Copy,
  Edit3,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Server,
  Trash2,
} from 'lucide-react';
import type { ScheduleRecord, WorkflowRecord } from '../../core/types';
import { apiFetch } from '../../lib/api';
import { useRouter } from '../../lib/router';
import { useAppStore } from '../../stores/useAppStore';
import { AppShell } from '../../components/layout/AppShell';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';

const CRON_PRESETS = [
  { label: 'Every 5 minutes', cron: '*/5 * * * *' },
  { label: 'Every 15 minutes', cron: '*/15 * * * *' },
  { label: 'Hourly', cron: '0 * * * *' },
  { label: 'Daily 9:00 AM', cron: '0 9 * * *' },
  { label: 'Weekdays 9:00 AM', cron: '0 9 * * 1-5' },
  { label: 'Weekly Monday', cron: '0 9 * * 1' },
];

const TIMEZONES = [
  'Asia/Kolkata',
  'UTC',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Singapore',
  'Asia/Tokyo',
];

interface ExtendedSchedule extends ScheduleRecord {
  workflow_status?: string;
}

export function SchedulesPage() {
  const { navigate } = useRouter();
  const { user, addToast } = useAppStore();
  const [schedules, setSchedules] = useState<ExtendedSchedule[]>([]);
  const [workflows, setWorkflows] = useState<WorkflowRecord[]>([]);
  const [cronEndpoint, setCronEndpoint] = useState('/api/internal/scheduler/dispatch');
  const [cronSecretConfigured, setCronSecretConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [dispatching, setDispatching] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ExtendedSchedule | null>(null);
  const [workflowId, setWorkflowId] = useState('');
  const [cronExpr, setCronExpr] = useState('0 * * * *');
  const [timezone, setTimezone] = useState(user?.workspace?.timezone || 'Asia/Kolkata');
  const [enabled, setEnabled] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ExtendedSchedule | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [schedRes, wfRes] = await Promise.all([
        apiFetch<{
          schedules: ExtendedSchedule[];
          cronEndpoint: string;
          cronSecretConfigured: boolean;
        }>('/api/schedules'),
        apiFetch<{ workflows: WorkflowRecord[] }>('/api/workflows'),
      ]);
      setSchedules(schedRes.schedules);
      setCronEndpoint(schedRes.cronEndpoint);
      setCronSecretConfigured(schedRes.cronSecretConfigured);
      const activeList = wfRes.workflows.filter((w) => w.status !== 'archived');
      setWorkflows(activeList);
      if (!workflowId && activeList.length > 0) {
        setWorkflowId(activeList[0].id);
      }
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load schedules',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setLoading(false);
    }
  }, [addToast, workflowId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const openCreateModal = () => {
    setEditing(null);
    setWorkflowId(workflows[0]?.id || '');
    setCronExpr('0 * * * *');
    setTimezone(user?.workspace?.timezone || 'Asia/Kolkata');
    setEnabled(true);
    setModalOpen(true);
  };

  const openEditModal = (s: ExtendedSchedule) => {
    setEditing(s);
    setWorkflowId(s.workflow_id);
    setCronExpr(s.cron_expression);
    setTimezone(s.timezone || 'Asia/Kolkata');
    setEnabled(s.enabled);
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editing) {
        await apiFetch(`/api/schedules/${editing.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            cron_expression: cronExpr.trim(),
            timezone,
            enabled,
          }),
        });
        addToast({ type: 'success', title: 'Schedule updated' });
      } else {
        await apiFetch('/api/schedules', {
          method: 'POST',
          body: JSON.stringify({
            workflow_id: workflowId,
            cron_expression: cronExpr.trim(),
            timezone,
            enabled,
          }),
        });
        addToast({ type: 'success', title: 'Schedule created' });
      }
      setModalOpen(false);
      await loadData();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Could not save schedule',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setSaving(false);
    }
  };

  const toggleSchedule = async (s: ExtendedSchedule) => {
    try {
      await apiFetch(`/api/schedules/${s.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !s.enabled }),
      });
      addToast({
        type: 'info',
        title: s.enabled ? 'Schedule paused' : 'Schedule enabled',
      });
      loadData();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Update failed',
        message: err instanceof Error ? err.message : '',
      });
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    await apiFetch(`/api/schedules/${deleteTarget.id}`, { method: 'DELETE' });
    addToast({ type: 'success', title: 'Schedule removed' });
    setDeleteTarget(null);
    loadData();
  };

  const handleDispatchNow = async () => {
    setDispatching(true);
    try {
      const res = await apiFetch<{
        dispatchedCount: number;
        dispatchedIds: string[];
        resumedIds: string[];
      }>('/api/schedules/dispatch-now', { method: 'POST' });
      addToast({
        type: 'success',
        title: 'Scheduler pass complete',
        message: `${res.dispatchedCount} scheduled run(s) dispatched · ${res.resumedIds.length} delayed run(s) resumed`,
      });
      loadData();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Dispatch failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setDispatching(false);
    }
  };

  const fullDispatchUrl =
    typeof window !== 'undefined' ? `${window.location.origin}${cronEndpoint}` : cronEndpoint;

  const copyText = (value: string, label: string) => {
    navigator.clipboard?.writeText(value);
    addToast({ type: 'info', title: `${label} copied` });
  };

  return (
    <AppShell
      title="Schedules & cronjob.org Dispatcher"
      action={
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={dispatching}
            onClick={handleDispatchNow}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] hover:border-[#2563EB] text-xs font-medium whitespace-nowrap"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${dispatching ? 'animate-spin' : ''}`} />
            <span>{dispatching ? 'Dispatching...' : 'Dispatch Due Now'}</span>
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            disabled={workflows.length === 0}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#2563EB] hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-medium whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>New Schedule</span>
          </button>
        </div>
      }
    >
      <div className="space-y-6">
        {/* cronjob.org Integration Card */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] p-5">
          <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4">
            <div className="space-y-1.5 max-w-2xl">
              <div className="flex items-center gap-2">
                <Server className="w-4 h-4 text-[#2563EB]" />
                <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
                  cronjob.org Centralized Schedule Trigger
                </h2>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Configure a single recurring 1-minute job in{' '}
                <span className="font-semibold text-slate-800 dark:text-slate-200">cronjob.org</span>{' '}
                pointing to your workspace dispatcher URL. Each tick atomically claims due schedules via{' '}
                <code className="font-mono text-[11px]">schedule_dispatch_claims</code> and resumes suspended{' '}
                <code className="font-mono text-[11px]">wait_delay</code> runs with zero duplicate execution.
              </p>
            </div>

            <div className="text-xs font-medium shrink-0">
              <span className="text-slate-500 dark:text-slate-400">CRON_SECRET status: </span>
              <span
                className={
                  cronSecretConfigured
                    ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                    : 'text-amber-600 dark:text-amber-400 font-semibold'
                }
              >
                {cronSecretConfigured ? 'Configured' : 'Configuration Required'}
              </span>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-lg border border-slate-200 dark:border-slate-700/80 bg-slate-50/80 dark:bg-[#222E40] p-3">
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  1. cronjob.org Target URL (POST)
                </span>
                <button
                  type="button"
                  onClick={() => copyText(fullDispatchUrl, 'Dispatch URL')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                >
                  <Copy className="w-3 h-3" />
                  <span>Copy URL</span>
                </button>
              </div>
              <code className="block font-mono text-xs text-slate-800 dark:text-slate-200 break-all">
                {fullDispatchUrl}
              </code>
            </div>

            <div className="rounded-lg border border-slate-200 dark:border-slate-700/80 bg-slate-50/80 dark:bg-[#222E40] p-3">
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  2. Required HTTP Header
                </span>
                <button
                  type="button"
                  onClick={() => copyText('Authorization: Bearer YOUR_CRON_SECRET', 'Header template')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB] dark:text-[#60A5FA] hover:underline"
                >
                  <Copy className="w-3 h-3" />
                  <span>Copy Header</span>
                </button>
              </div>
              <code className="block font-mono text-xs text-slate-800 dark:text-slate-200">
                Authorization: Bearer &lt;CRON_SECRET&gt;
              </code>
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                Set Execution Schedule to every 1 minute (<code className="font-mono">* * * * *</code>) in cronjob.org.
              </p>
            </div>
          </div>
        </section>

        {/* Schedules Table */}
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] overflow-x-auto">
          <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h2 className="font-display text-base font-semibold">Workflow Schedules</h2>
            <span className="text-xs text-slate-500 tabular-nums">
              {schedules.length} schedule{schedules.length === 1 ? '' : 's'}
            </span>
          </div>

          {loading ? (
            <div className="p-8 text-center text-sm text-slate-500">Loading schedules...</div>
          ) : schedules.length === 0 ? (
            <div className="p-10 text-center">
              <Clock className="w-8 h-8 text-slate-400 mx-auto mb-2" />
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                No workflow schedules configured yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Add a Schedule Trigger node inside a workflow or create a schedule directly here.
              </p>
            </div>
          ) : (
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Workflow</th>
                  <th className="py-3 px-4">Cron Expression</th>
                  <th className="py-3 px-4">Timezone</th>
                  <th className="py-3 px-4">Next Run</th>
                  <th className="py-3 px-4">Last Run</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {schedules.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                    <td className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() => navigate(`/workflows/${s.workflow_id}/editor`)}
                        className="font-medium text-slate-900 dark:text-slate-100 hover:text-[#2563EB] text-left"
                      >
                        {s.workflow_name || s.workflow_id}
                      </button>
                      <p className="text-[11px] text-slate-500">
                        Workflow status: {s.workflow_status || 'draft'}
                        {s.origin !== 'manual' && (
                          <> · <span className="text-[#2563EB] dark:text-[#60A5FA]">managed by Schedule Trigger node</span></>
                        )}
                      </p>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs tabular-nums">{s.cron_expression}</td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">{s.timezone}</td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                      {s.next_run_at ? new Date(s.next_run_at).toLocaleString() : '—'}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-500 tabular-nums">
                      {s.last_run_at ? new Date(s.last_run_at).toLocaleString() : 'Never'}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`text-xs font-medium ${
                          s.enabled
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-slate-500 dark:text-slate-400'
                        }`}
                      >
                        {s.enabled ? 'Enabled' : 'Paused'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right">
                      {s.origin !== 'manual' ? (
                        <span
                          className="text-[11px] text-slate-400 dark:text-slate-500"
                          title="This schedule is owned by the workflow's Schedule Trigger node. Pause the workflow or edit the trigger in the workflow editor."
                        >
                          Edit in workflow editor
                        </span>
                      ) : (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => toggleSchedule(s)}
                            aria-label={s.enabled ? 'Pause schedule' : 'Enable schedule'}
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-[#2563EB] text-slate-600 dark:text-slate-300"
                          >
                            {s.enabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditModal(s)}
                            aria-label="Edit schedule"
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-[#2563EB] text-slate-600 dark:text-slate-300"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(s)}
                            aria-label="Delete schedule"
                            className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:text-rose-600 text-slate-600 dark:text-slate-300"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      {/* Create / Edit Modal */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
        >
          <form
            onSubmit={handleSave}
            className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#1B2434] p-6 shadow-xl space-y-4"
          >
            <h2 className="font-display text-lg font-semibold">
              {editing ? 'Edit Schedule' : 'Create Workflow Schedule'}
            </h2>

            {!editing && (
              <div>
                <label htmlFor="sched-wf" className="block text-xs font-medium mb-1">
                  Target Workflow
                </label>
                <select
                  id="sched-wf"
                  value={workflowId}
                  onChange={(e) => setWorkflowId(e.target.value)}
                  required
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
                >
                  {workflows.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name} ({w.status})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label htmlFor="sched-cron" className="block text-xs font-medium mb-1">
                Cron Expression (5-field)
              </label>
              <input
                id="sched-cron"
                required
                value={cronExpr}
                onChange={(e) => setCronExpr(e.target.value)}
                placeholder="0 * * * *"
                className="w-full px-3 py-2 font-mono text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
              />
              <div className="mt-2 flex flex-wrap gap-1.5">
                {CRON_PRESETS.map((p) => (
                  <button
                    key={p.cron}
                    type="button"
                    onClick={() => setCronExpr(p.cron)}
                    className="px-2 py-1 text-[11px] rounded border border-slate-200 dark:border-slate-700 hover:border-[#2563EB] text-slate-600 dark:text-slate-300"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label htmlFor="sched-tz" className="block text-xs font-medium mb-1">
                Timezone
              </label>
              <select
                id="sched-tz"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#222E40]"
              >
                {TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </div>

            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              <span>Enable schedule immediately</span>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="px-4 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-[#2563EB] text-white"
              >
                {saving ? 'Saving...' : editing ? 'Save Changes' : 'Create Schedule'}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete schedule?"
        description={`This removes the cron trigger for "${deleteTarget?.workflow_name || 'this workflow'}". Existing execution logs remain intact.`}
        confirmLabel="Delete Schedule"
        destructive
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </AppShell>
  );
}
