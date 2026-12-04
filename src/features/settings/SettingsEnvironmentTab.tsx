import { CheckCircle2, Database } from 'lucide-react';
import { useAppStore } from '../../stores/useAppStore';

export function SettingsEnvironmentTab() {
  const { providers } = useAppStore();

  return (
    <div className="space-y-6">
      <div className="rounded-xl fs-panel p-5">
        <div className="flex items-center gap-2 mb-3">
          <Database className="w-4 h-4 text-accent" />
          <h2 className="font-display text-base font-semibold">
            Server Provider & Security Configuration Status
          </h2>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          {[
            { label: 'Supabase Database', ok: providers?.supabase.configured },
            { label: 'Encryption Master Key', ok: providers?.encryptionKey.configured },
            { label: 'cronjob.org Secret', ok: providers?.cronSecret.configured },
            { label: 'Resend Email', ok: providers?.resend.configured },
            { label: 'Razorpay Billing', ok: providers?.razorpay.configured },
            { label: 'Google OAuth2', ok: providers?.googleOAuth.configured },
            { label: 'Microsoft OAuth2', ok: providers?.microsoftOAuth.configured },
            { label: 'Slack OAuth2', ok: providers?.slackOAuth.configured },
          ].map((item) => (
            <div
              key={item.label}
              className="rounded-lg border fs-border p-3 flex items-center justify-between"
            >
              <span className="font-medium">{item.label}</span>
              <span
                className={`inline-flex items-center gap-1 font-semibold ${
                  item.ok
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                {item.ok && <CheckCircle2 className="w-3.5 h-3.5" />}
                {item.ok ? 'Configured' : 'Pending'}
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-xl fs-panel p-5 space-y-2 text-xs text-slate-600 dark:text-slate-400">
        <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
          Manual Supabase Migration Instructions
        </h3>
        <p>
          Apply{' '}
          <code className="font-mono">supabase/migrations/0001_initial_schema.sql</code> in your
          Supabase SQL Editor or CLI (<code className="font-mono">supabase db push</code>). The
          migration provisions all tables, strict single-owner RLS policies (
          <code className="font-mono">is_workspace_owner</code>), the{' '}
          <code className="font-mono">handle_new_user()</code> trigger, and the private{' '}
          <code className="font-mono">workspace-files</code> storage bucket.
        </p>
      </div>
    </div>
  );
}
