import { useCallback, useEffect, useState } from 'react';
import { Copy, Mail, Trash2, UserPlus } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';

interface MemberItem {
  id: string;
  user_id: string;
  email: string;
  full_name: string;
  role: 'admin' | 'editor' | 'viewer';
  created_at: string;
}

interface InvitationItem {
  id: string;
  email: string;
  role: 'admin' | 'editor' | 'viewer';
  status: 'pending' | 'accepted' | 'revoked' | 'expired';
  expires_at: string;
  created_at: string;
}

type MemberRole = MemberItem['role'];

const ROLE_OPTIONS: Array<{ value: MemberRole; label: string }> = [
  { value: 'admin', label: 'Admin' },
  { value: 'editor', label: 'Editor' },
  { value: 'viewer', label: 'Viewer' },
];

const ROLE_DESCRIPTIONS: Record<MemberRole, string> = {
  admin: 'Full access, including team management and account deletion.',
  editor: 'Create and edit workflows, connections, and schedules — no team or billing changes.',
  viewer: 'Read-only access to workflows, executions, and connections.',
};

const STATUS_STYLES: Record<InvitationItem['status'], string> = {
  pending: 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-900 text-amber-700 dark:text-amber-400',
  accepted: 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-400',
  revoked: 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-400',
  expired: 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-500 dark:text-slate-400',
};

export function SettingsTeamTab() {
  const { addToast } = useAppStore();
  const [members, setMembers] = useState<MemberItem[]>([]);
  const [invitations, setInvitations] = useState<InvitationItem[]>([]);
  const [loading, setLoading] = useState(true);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<MemberRole>('editor');
  const [inviting, setInviting] = useState(false);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);

  const [savingRoleId, setSavingRoleId] = useState<string | null>(null);
  const [revokingInviteId, setRevokingInviteId] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<MemberItem | null>(null);
  const [removing, setRemoving] = useState(false);

  const loadTeam = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ members: MemberItem[]; invitations: InvitationItem[] }>(
        '/api/members'
      );
      setMembers(res.members);
      setInvitations(res.invitations);
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load team',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    loadTeam();
  }, [loadTeam]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setInviting(true);
    setInviteUrl(null);
    try {
      const res = await apiFetch<{ invitation: InvitationItem; invite_url?: string }>(
        '/api/members/invite',
        {
          method: 'POST',
          body: JSON.stringify({ email: inviteEmail.trim().toLowerCase(), role: inviteRole }),
        }
      );
      setInviteEmail('');
      addToast({ type: 'success', title: `Invitation sent to ${res.invitation.email}` });
      if (res.invite_url) setInviteUrl(res.invite_url);
      loadTeam();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Invite failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setInviting(false);
    }
  };

  const handleRoleChange = async (member: MemberItem, role: MemberRole) => {
    setSavingRoleId(member.id);
    try {
      await apiFetch(`/api/members/${member.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      });
      setMembers((prev) => prev.map((m) => (m.id === member.id ? { ...m, role } : m)));
      addToast({ type: 'success', title: `${member.email} is now ${role}` });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Role update failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setSavingRoleId(null);
    }
  };

  const handleRevokeInvitation = async (id: string) => {
    setRevokingInviteId(id);
    try {
      await apiFetch(`/api/members/invitations/${id}`, { method: 'DELETE' });
      addToast({ type: 'success', title: 'Invitation revoked' });
      loadTeam();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Revoke failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setRevokingInviteId(null);
    }
  };

  const handleRemoveMember = async () => {
    if (!removeTarget) return;
    setRemoving(true);
    try {
      await apiFetch(`/api/members/${removeTarget.id}`, { method: 'DELETE' });
      setRemoveTarget(null);
      addToast({ type: 'success', title: 'Member removed from workspace' });
      loadTeam();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Remove failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setRemoving(false);
    }
  };

  const copyText = (value: string, label: string) => {
    navigator.clipboard?.writeText(value);
    addToast({ type: 'info', title: `${label} copied` });
  };

  return (
    <div className="space-y-6">
      {/* Invite form */}
      <form onSubmit={handleInvite} className="rounded-xl fs-panel p-5 space-y-4">
        <div className="flex items-center gap-2">
          <UserPlus className="w-4 h-4 text-accent" />
          <h2 className="font-display text-base font-semibold">Invite a Team Member</h2>
        </div>
        <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-end">
          <div className="flex-1">
            <label htmlFor="invite-email" className="block text-xs font-medium mb-1">
              Email address
            </label>
            <input
              id="invite-email"
              type="email"
              required
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="teammate@company.com"
              className="w-full px-3 py-2 text-sm rounded-lg fs-inset"
            />
          </div>
          <div className="sm:w-40">
            <label htmlFor="invite-role" className="block text-xs font-medium mb-1">
              Role
            </label>
            <select
              id="invite-role"
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as MemberRole)}
              className="w-full px-3 py-2 text-sm rounded-lg fs-inset"
            >
              {ROLE_OPTIONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            disabled={inviting}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 min-h-[44px] rounded-lg bg-accent hover:bg-accent-deep disabled:opacity-60 text-white text-sm font-medium whitespace-nowrap"
          >
            <Mail className="w-4 h-4" />
            <span>{inviting ? 'Sending...' : 'Send Invitation'}</span>
          </button>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {ROLE_DESCRIPTIONS[inviteRole]}
        </p>
      </form>

      {/* Invite link (shown when email is not configured server-side) */}
      {inviteUrl && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-4 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
              Email delivery is not configured — share this one-time invite link manually
            </p>
            <button
              type="button"
              onClick={() => copyText(inviteUrl, 'Invite link')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-amber-900 dark:text-amber-200 hover:underline shrink-0"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Copy Link</span>
            </button>
          </div>
          <code className="block font-mono text-xs bg-white/80 dark:bg-slate-900 p-2 rounded border border-amber-200 dark:border-amber-900 break-all">
            {inviteUrl}
          </code>
        </div>
      )}

      {/* Members table */}
      <div className="rounded-xl fs-panel overflow-x-auto">
        <div className="px-5 py-4 border-b fs-border flex items-center justify-between">
          <h2 className="font-display text-base font-semibold">Members</h2>
          <span className="text-xs text-slate-500 tabular-nums">
            {members.length} member{members.length === 1 ? '' : 's'} + you (owner)
          </span>
        </div>
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading team...</div>
        ) : members.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
              No additional members yet
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Invite teammates to collaborate on workflows. You remain the workspace owner (admin).
            </p>
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-sm min-w-[640px]">
            <thead>
              <tr className="border-b fs-border text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Member</th>
                <th className="py-3 px-4">Role</th>
                <th className="py-3 px-4">Joined</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {members.map((m) => (
                <tr key={m.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                  <td className="py-3 px-4">
                    <p className="font-medium">{m.full_name || m.email}</p>
                    <p className="text-[11px] text-slate-500">{m.email}</p>
                  </td>
                  <td className="py-3 px-4">
                    <select
                      aria-label={`Role for ${m.email}`}
                      value={m.role}
                      disabled={savingRoleId === m.id}
                      onChange={(e) => handleRoleChange(m, e.target.value as MemberRole)}
                      className="px-2.5 py-2 text-xs rounded-lg fs-inset min-h-[44px]"
                    >
                      {ROLE_OPTIONS.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-500 tabular-nums">
                    {new Date(m.created_at).toLocaleDateString()}
                  </td>
                  <td className="py-3 px-4 text-right">
                    <button
                      type="button"
                      onClick={() => setRemoveTarget(m)}
                      disabled={removing && removeTarget?.id === m.id}
                      className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-lg border fs-border text-xs font-medium text-rose-600 hover:border-rose-300 whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remove</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Invitations table */}
      <div className="rounded-xl fs-panel overflow-x-auto">
        <div className="px-5 py-4 border-b fs-border flex items-center justify-between">
          <h2 className="font-display text-base font-semibold">Pending & Past Invitations</h2>
          <span className="text-xs text-slate-500 tabular-nums">
            {invitations.filter((i) => i.status === 'pending').length} pending
          </span>
        </div>
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-500">Loading invitations...</div>
        ) : invitations.length === 0 ? (
          <p className="p-8 text-center text-xs text-slate-500">No invitations sent yet.</p>
        ) : (
          <table className="w-full text-left border-collapse text-sm min-w-[560px]">
            <thead>
              <tr className="border-b fs-border text-xs font-medium text-slate-500">
                <th className="py-3 px-4">Email</th>
                <th className="py-3 px-4">Role</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Expires</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {invitations.map((inv) => (
                <tr key={inv.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                  <td className="py-3 px-4 font-medium">{inv.email}</td>
                  <td className="py-3 px-4 text-xs capitalize text-slate-600 dark:text-slate-300">
                    {inv.role}
                  </td>
                  <td className="py-3 px-4">
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[11px] font-semibold capitalize ${STATUS_STYLES[inv.status]}`}
                    >
                      {inv.status}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-500 tabular-nums">
                    {new Date(inv.expires_at).toLocaleString()}
                  </td>
                  <td className="py-3 px-4 text-right">
                    {inv.status === 'pending' ? (
                      <button
                        type="button"
                        onClick={() => handleRevokeInvitation(inv.id)}
                        disabled={revokingInviteId === inv.id}
                        className="text-xs font-medium text-rose-600 hover:underline disabled:opacity-50"
                      >
                        {revokingInviteId === inv.id ? 'Revoking...' : 'Revoke'}
                      </button>
                    ) : (
                      <span className="text-[11px] text-slate-400">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(removeTarget)}
        title="Remove this member?"
        description={`${removeTarget?.email} will immediately lose access to this workspace. Their role assignment is deleted; they can be re-invited later.`}
        confirmLabel="Remove Member"
        destructive
        onConfirm={handleRemoveMember}
        onCancel={() => setRemoveTarget(null)}
      />
    </div>
  );
}
