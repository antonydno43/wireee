import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useRouter } from '../../lib/router';
import { useAppStore } from '../../stores/useAppStore';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';

export function SettingsDangerZoneTab() {
  const { navigate } = useRouter();
  const { logout } = useAppStore();
  const [deleteAccountOpen, setDeleteAccountOpen] = useState(false);
  const [_deleting, setDeleting] = useState(false);

  const handleDeleteAccount = async () => {
    setDeleting(true);
    try {
      await apiFetch('/api/account', { method: 'DELETE' });
      await logout();
      navigate('/login', true);
    } catch {
      setDeleting(false);
      setDeleteAccountOpen(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/60 dark:bg-rose-950/20 p-5">
        <div className="flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400" />
          <h2 className="font-display text-base font-semibold text-rose-800 dark:text-rose-300">
            Danger Zone
          </h2>
        </div>
        <p className="mt-1 text-xs text-rose-700/80 dark:text-rose-400">
          Irreversible, destructive operations. Double-check before confirming anything here.
        </p>
      </div>

      <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/60 dark:bg-rose-950/20 p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-rose-800 dark:text-rose-300">
            Delete Account & Workspace
          </h3>
          <p className="text-xs text-rose-700/80 dark:text-rose-400 mt-0.5 max-w-lg">
            Permanently deletes your workflows, encrypted connections, schedules, and execution
            history. This cannot be undone.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setDeleteAccountOpen(true)}
          className="px-3.5 py-2.5 min-h-[44px] rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
        >
          Delete Account
        </button>
      </div>

      <ConfirmDialog
        open={deleteAccountOpen}
        title="Permanently delete your account?"
        description="This immediately removes your user record, personal workspace, workflows, credentials, and execution logs. This cannot be undone."
        confirmLabel="Delete My Account"
        destructive
        onConfirm={handleDeleteAccount}
        onCancel={() => setDeleteAccountOpen(false)}
      />
    </div>
  );
}
