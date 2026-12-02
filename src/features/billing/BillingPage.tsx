import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, CreditCard, ShieldCheck } from 'lucide-react';
import type { PlanDefinition } from '../../config/brand';
import { apiFetch } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';
import { AppShell } from '../../components/layout/AppShell';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';

interface BillingPayload {
  plans: PlanDefinition[];
  currentPlan: PlanDefinition;
  subscription: {
    plan_id: 'free' | 'starter' | 'pro';
    status: string;
    current_period_start: string;
    current_period_end: string;
    subscription_reference: string | null;
  };
  usage: {
    billing_period_start: string;
    billing_period_end: string;
    execution_count: number;
    node_operation_count: number;
    storage_bytes: number;
  };
  razorpayConfigured: boolean;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

function loadRazorpayScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export function BillingPage() {
  const { user, addToast } = useAppStore();
  const [data, setData] = useState<BillingPayload | null>(null);
  const [workflowCount, setWorkflowCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [processingPlan, setProcessingPlan] = useState<string | null>(null);
  const [cancelModalOpen, setCancelModalOpen] = useState(false);

  const loadBilling = useCallback(async () => {
    setLoading(true);
    try {
      const [bRes, wRes] = await Promise.all([
        apiFetch<BillingPayload>('/api/billing'),
        apiFetch<{ workflows: Array<{ status: string }> }>('/api/workflows'),
      ]);
      setData(bRes);
      setWorkflowCount(wRes.workflows.filter((w) => w.status !== 'archived').length);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load billing status',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    loadBilling();
  }, [loadBilling]);

  const handleSubscribe = async (planId: 'starter' | 'pro') => {
    setProcessingPlan(planId);
    try {
      const session = await apiFetch<{
        subscriptionId: string;
        keyId: string;
        planId: 'starter' | 'pro';
        amountInr: number;
      }>('/api/billing/subscribe', {
        method: 'POST',
        body: JSON.stringify({ planId }),
      });

      const loaded = await loadRazorpayScript();
      if (!loaded || !window.Razorpay) {
        addToast({
          type: 'error',
          title: 'Razorpay Checkout unavailable',
          message: 'Could not load Razorpay Checkout script.',
        });
        return;
      }

      const rzp = new window.Razorpay({
        key: session.keyId,
        subscription_id: session.subscriptionId,
        name: 'Flow Studio',
        description: `${planId.toUpperCase()} Plan Monthly Subscription`,
        prefill: {
          name: user?.full_name || '',
          email: user?.email || '',
        },
        handler: async (resp: {
          razorpay_payment_id: string;
          razorpay_subscription_id: string;
          razorpay_signature: string;
        }) => {
          await apiFetch('/api/billing/verify', {
            method: 'POST',
            body: JSON.stringify({
              planId,
              ...resp,
            }),
          });
          addToast({ type: 'success', title: `Upgraded to ${planId.toUpperCase()} plan` });
          loadBilling();
        },
      });
      rzp.open();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Subscription checkout failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setProcessingPlan(null);
    }
  };

  const handleCancelSubscription = async () => {
    await apiFetch('/api/billing/cancel', { method: 'POST' });
    setCancelModalOpen(false);
    addToast({ type: 'info', title: 'Subscription reverted to Free plan' });
    loadBilling();
  };

  const execLimit = data?.currentPlan.limits.maxMonthlyExecutions || 250;
  const execCount = data?.usage.execution_count || 0;
  const execPct = Math.min(100, Math.round((execCount / execLimit) * 100));

  const wfLimit = data?.currentPlan.limits.maxWorkflows || 5;
  const wfPct = Math.min(100, Math.round((workflowCount / wfLimit) * 100));

  return (
    <AppShell title="Billing & Usage">
      {loading || !data ? (
        <div className="p-8 text-center text-sm text-slate-500">Loading billing details...</div>
      ) : (
        <div className="space-y-6">
          {!data.razorpayConfigured && (
            <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/40 p-4 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="text-xs text-amber-900 dark:text-amber-200 space-y-1">
                <p className="font-semibold text-sm">Razorpay Configuration Required for Live Checkout</p>
                <p>
                  Paid upgrades use live Razorpay subscription verification. Set{' '}
                  <code className="font-mono">RAZORPAY_KEY_ID</code>,{' '}
                  <code className="font-mono">RAZORPAY_KEY_SECRET</code>,{' '}
                  <code className="font-mono">RAZORPAY_STARTER_PLAN_ID</code>, and{' '}
                  <code className="font-mono">RAZORPAY_PRO_PLAN_ID</code> in your server environment to enable checkout.
                </p>
              </div>
            </div>
          )}

          {/* Current Subscription & Usage */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] p-5 flex flex-col justify-between">
              <div>
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Current Workspace Plan</p>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="font-display text-2xl font-bold text-slate-900 dark:text-slate-100">
                    {data.currentPlan.name}
                  </span>
                  <span className="text-xs text-emerald-600 dark:text-emerald-400 font-medium capitalize">
                    {data.subscription.status}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  Period: {data.usage.billing_period_start.slice(0, 10)} to{' '}
                  {data.usage.billing_period_end.slice(0, 10)}
                </p>
              </div>
              {data.currentPlan.id !== 'free' && (
                <button
                  type="button"
                  onClick={() => setCancelModalOpen(true)}
                  className="mt-4 text-xs font-medium text-rose-600 hover:underline text-left"
                >
                  Downgrade to Free Plan
                </button>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] p-5">
              <div className="flex items-center justify-between text-xs font-medium mb-2">
                <span className="text-slate-500 dark:text-slate-400">Monthly Executions</span>
                <span className="tabular-nums font-semibold">
                  {execCount.toLocaleString()} / {execLimit.toLocaleString()}
                </span>
              </div>
              <div className="h-2.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className={`h-full rounded-full ${execPct > 85 ? 'bg-rose-500' : 'bg-[#2563EB]'}`}
                  style={{ width: `${execPct}%` }}
                />
              </div>
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {data.usage.node_operation_count.toLocaleString()} node operations executed this period
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#1B2434] p-5">
              <div className="flex items-center justify-between text-xs font-medium mb-2">
                <span className="text-slate-500 dark:text-slate-400">Workflows Capacity</span>
                <span className="tabular-nums font-semibold">
                  {workflowCount} / {wfLimit}
                </span>
              </div>
              <div className="h-2.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div className="h-full rounded-full bg-[#6757D9]" style={{ width: `${wfPct}%` }} />
              </div>
              <p className="mt-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                Retention: {data.currentPlan.limits.retentionDays} days · Min schedule:{' '}
                {data.currentPlan.limits.minScheduleMinutes}m
              </p>
            </div>
          </div>

          {/* Plans Grid */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
            {data.plans.map((plan) => {
              const isCurrent = data.currentPlan.id === plan.id;
              return (
                <div
                  key={plan.id}
                  className={`rounded-xl border p-6 flex flex-col justify-between bg-white/90 dark:bg-[#1B2434] ${
                    isCurrent
                      ? 'border-[#2563EB] ring-1 ring-[#2563EB]/25'
                      : 'border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <h2 className="font-display text-lg font-bold text-slate-900 dark:text-slate-100">
                        {plan.name}
                      </h2>
                      {isCurrent && (
                        <span className="text-xs font-semibold text-[#2563EB] dark:text-[#60A5FA]">
                          Active Plan
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 min-h-[32px]">
                      {plan.tagline}
                    </p>

                    <div className="mt-4 pb-4 border-b border-slate-100 dark:border-slate-800">
                      <span className="font-display text-3xl font-bold tabular-nums">
                        {plan.monthlyPriceInr === 0 ? '₹0' : `₹${plan.monthlyPriceInr.toLocaleString()}`}
                      </span>
                      <span className="text-xs text-slate-500 ml-1.5">
                        / month {plan.monthlyPriceUsd > 0 ? `(approx $${plan.monthlyPriceUsd})` : ''}
                      </span>
                    </div>

                    <ul className="mt-4 space-y-2.5 text-xs text-slate-700 dark:text-slate-300">
                      {plan.features.map((f) => (
                        <li key={f} className="flex items-start gap-2">
                          <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                          <span>{f}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="mt-6">
                    {isCurrent ? (
                      <div className="w-full py-2.5 px-4 rounded-lg border border-slate-200 dark:border-slate-700 text-center text-xs font-semibold text-slate-600 dark:text-slate-300">
                        Current Plan
                      </div>
                    ) : plan.id === 'free' ? (
                      <button
                        type="button"
                        onClick={() => setCancelModalOpen(true)}
                        className="w-full py-2.5 px-4 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-slate-400 text-xs font-semibold"
                      >
                        Switch to Free
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={!data.razorpayConfigured || processingPlan === plan.id}
                        onClick={() => handleSubscribe(plan.id as 'starter' | 'pro')}
                        className="w-full inline-flex items-center justify-center gap-1.5 py-2.5 px-4 rounded-lg bg-[#2563EB] hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap"
                      >
                        <CreditCard className="w-3.5 h-3.5" />
                        <span>
                          {!data.razorpayConfigured
                            ? 'Razorpay Configuration Required'
                            : processingPlan === plan.id
                              ? 'Opening Checkout...'
                              : `Upgrade to ${plan.name}`}
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white/85 dark:bg-[#1B2434] p-4 flex items-center gap-3 text-xs text-slate-600 dark:text-slate-400">
            <ShieldCheck className="w-4 h-4 text-[#2563EB] shrink-0" />
            <span>
              Razorpay webhook signatures (<code className="font-mono">x-razorpay-signature</code>) are verified server-side with constant-time HMAC-SHA256 comparison.
            </span>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={cancelModalOpen}
        title="Revert to Free plan?"
        description="Your workspace limits will immediately revert to the Free tier (5 workflows, 250 executions/month)."
        confirmLabel="Confirm Downgrade"
        destructive
        onConfirm={handleCancelSubscription}
        onCancel={() => setCancelModalOpen(false)}
      />
    </AppShell>
  );
}
