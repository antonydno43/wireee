import { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Copy,
  Laptop,
  LogOut,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { isSupabaseAuthEnabled } from '../../lib/supabase-browser';
import { useAppStore } from '../../stores/useAppStore';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';

interface SessionItem {
  id: string;
  user_agent: string;
  created_at: string;
  expires_at: string;
  current: boolean;
}

interface TwoFactorSetup {
  secret: string;
  otpauthUrl: string;
  qrDataUrl: string;
}

function parseDevice(ua: string): { browser: string; os: string; kind: 'desktop' | 'mobile' | 'tablet' } {
  const browser =
    /Edg\//.test(ua)
      ? 'Edge'
      : /OPR\//.test(ua)
        ? 'Opera'
        : /Firefox\//.test(ua)
          ? 'Firefox'
          : /Chrome\//.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : 'Unknown browser';
  const os =
    /Windows/.test(ua)
      ? 'Windows'
      : /Android/.test(ua)
        ? 'Android'
        : /iPhone|iPad|iPod/.test(ua)
          ? 'iOS'
          : /Mac OS X/.test(ua)
            ? 'macOS'
            : /Linux|X11/.test(ua)
              ? 'Linux'
              : 'Unknown OS';
  const kind: 'desktop' | 'mobile' | 'tablet' =
    /iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobi/.test(ua))
      ? 'tablet'
      : /Mobi|iPhone|Android/.test(ua)
        ? 'mobile'
        : 'desktop';
  return { browser, os, kind };
}

export function SettingsSecurityTab() {
  const { providers, addToast } = useAppStore();
  const supabaseManaged = isSupabaseAuthEnabled() || providers?.supabaseAuth.configured === true;

  // Password change (existing account form)
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  // Two-factor authentication
  const [twoFactorEnabled, setTwoFactorEnabled] = useState<boolean | null>(null);
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [startingSetup, setStartingSetup] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [enabling, setEnabling] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [disableCode, setDisableCode] = useState('');
  const [disableOpen, setDisableOpen] = useState(false);
  const [_disabling, setDisabling] = useState(false);

  // Active sessions
  const [sessions, setSessions] = useState<SessionItem[]>([]);
  const [sessionsSupabaseMode, setSessionsSupabaseMode] = useState(false);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokeOthersOpen, setRevokeOthersOpen] = useState(false);
  const [_revokingOthers, setRevokingOthers] = useState(false);

  const loadTwoFactorStatus = useCallback(async () => {
    try {
      const res = await apiFetch<{ enabled: boolean }>('/api/auth/2fa/status', {
        method: 'POST',
      });
      setTwoFactorEnabled(res.enabled);
    } catch {
      setTwoFactorEnabled(false);
    }
  }, []);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const res = await apiFetch<{ sessions: SessionItem[]; mode?: string }>('/api/sessions');
      if (res.mode === 'supabase') {
        setSessionsSupabaseMode(true);
        setSessions([]);
      } else {
        setSessionsSupabaseMode(false);
        setSessions(res.sessions);
      }
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Failed to load sessions',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setLoadingSessions(false);
    }
  }, [addToast]);

  useEffect(() => {
    if (isSupabaseAuthEnabled()) return;
    if (providers === null) return; // wait for provider status from /api/auth/me
    if (providers.supabaseAuth.configured) return;
    loadTwoFactorStatus();
    loadSessions();
  }, [providers, loadTwoFactorStatus, loadSessions]);

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPassword(true);
    try {
      await apiFetch('/api/account', {
        method: 'PATCH',
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      });
      setCurrentPassword('');
      setNewPassword('');
      addToast({ type: 'success', title: 'Password updated' });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Password change failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setSavingPassword(false);
    }
  };

  const handleStartSetup = async () => {
    setStartingSetup(true);
    try {
      const res = await apiFetch<{ secret: string; otpauth_url: string }>(
        '/api/auth/2fa/setup',
        { method: 'POST' }
      );
      const qrDataUrl = await QRCode.toDataURL(res.otpauth_url, { width: 320, margin: 1 });
      setSetup({ secret: res.secret, otpauthUrl: res.otpauth_url, qrDataUrl });
      setTotpCode('');
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Could not start 2FA setup',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setStartingSetup(false);
    }
  };

  const handleConfirmEnable = async (e: React.FormEvent) => {
    e.preventDefault();
    setEnabling(true);
    try {
      const res = await apiFetch<{ recovery_codes: string[] }>('/api/auth/2fa/enable', {
        method: 'POST',
        body: JSON.stringify({ code: totpCode.trim() }),
      });
      setRecoveryCodes(res.recovery_codes);
      setSetup(null);
      setTotpCode('');
      setTwoFactorEnabled(true);
      addToast({ type: 'success', title: 'Two-factor authentication enabled' });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Verification failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setEnabling(false);
    }
  };

  const handleDisable = async () => {
    const value = disableCode.trim();
    setDisabling(true);
    try {
      await apiFetch('/api/auth/2fa/disable', {
        method: 'POST',
        body: JSON.stringify(/^\d{6}$/.test(value) ? { code: value } : { recoveryCode: value }),
      });
      setTwoFactorEnabled(false);
      setDisableCode('');
      setDisableOpen(false);
      setRecoveryCodes(null);
      addToast({ type: 'success', title: 'Two-factor authentication disabled' });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Could not disable 2FA',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setDisabling(false);
    }
  };

  const handleRevokeSession = async (id: string) => {
    setRevokingId(id);
    try {
      await apiFetch(`/api/sessions/${id}`, { method: 'DELETE' });
      addToast({ type: 'success', title: 'Session revoked' });
      loadSessions();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Revoke failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setRevokingId(null);
    }
  };

  const handleRevokeOthers = async () => {
    setRevokingOthers(true);
    try {
      await apiFetch('/api/sessions/revoke-others', { method: 'POST' });
      setRevokeOthersOpen(false);
      addToast({ type: 'success', title: 'Signed out of all other devices' });
      loadSessions();
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Revoke failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setRevokingOthers(false);
    }
  };

  const copyText = (value: string, label: string) => {
    navigator.clipboard?.writeText(value);
    addToast({ type: 'info', title: `${label} copied` });
  };

  return (
    <div className="space-y-6">
      {/* Update Password */}
      <form onSubmit={handlePasswordChange} className="rounded-xl fs-panel p-6 space-y-4">
        <h2 className="font-display text-base font-semibold">Update Password</h2>
        <div>
          <label htmlFor="cur-pass" className="block text-xs font-medium mb-1">
            Current Password
          </label>
          <input
            id="cur-pass"
            type="password"
            required
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className="w-full px-3 py-2 text-sm rounded-lg fs-inset"
          />
        </div>
        <div>
          <label htmlFor="new-pass" className="block text-xs font-medium mb-1">
            New Password (min 8 chars)
          </label>
          <input
            id="new-pass"
            type="password"
            required
            minLength={8}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="w-full px-3 py-2 text-sm rounded-lg fs-inset"
          />
        </div>
        <button
          type="submit"
          disabled={savingPassword}
          className="px-4 py-2 rounded-lg border fs-border hover:border-accent text-sm font-medium"
        >
          {savingPassword ? 'Updating...' : 'Change Password'}
        </button>
      </form>

      {/* Two-Factor Authentication */}
      <div className="rounded-xl fs-panel p-6 space-y-4">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-accent" />
          <h2 className="font-display text-base font-semibold">Two-Factor Authentication (TOTP)</h2>
        </div>

        {supabaseManaged ? (
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Two-factor authentication is managed by Supabase Auth in this deployment.
          </p>
        ) : twoFactorEnabled === null ? (
          <p className="text-xs text-slate-500">Checking two-factor status...</p>
        ) : recoveryCodes ? (
          <div className="rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-amber-900 dark:text-amber-200">
                  Recovery codes — shown only once
                </h3>
                <p className="text-xs text-amber-800/80 dark:text-amber-300 mt-0.5 max-w-lg">
                  Store these somewhere safe. Each code can be used once to sign in if you lose
                  access to your authenticator app.
                </p>
              </div>
              <button
                type="button"
                onClick={() => copyText(recoveryCodes.join('\n'), 'Recovery codes')}
                className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-lg border border-amber-300 dark:border-amber-800 text-xs font-semibold text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/40 whitespace-nowrap"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Copy All Codes</span>
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {recoveryCodes.map((code) => (
                <code
                  key={code}
                  className="block font-mono text-xs text-center bg-white/80 dark:bg-slate-900 px-2 py-2 rounded-lg border border-amber-200 dark:border-amber-900 tabular-nums"
                >
                  {code}
                </code>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setRecoveryCodes(null)}
              className="px-4 py-2 rounded-lg bg-accent hover:bg-accent-deep text-white text-xs font-semibold"
            >
              I&apos;ve Saved My Codes
            </button>
          </div>
        ) : twoFactorEnabled ? (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-400 font-semibold">
                <ShieldCheck className="w-3.5 h-3.5" />
                Enabled
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                A 6-digit code from your authenticator app is required at every sign-in.
              </span>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-end gap-3">
              <div className="flex-1">
                <label htmlFor="2fa-disable-code" className="block text-xs font-medium mb-1">
                  Authenticator code or recovery code
                </label>
                <input
                  id="2fa-disable-code"
                  value={disableCode}
                  onChange={(e) => setDisableCode(e.target.value)}
                  placeholder="123456 or XXXXXXXX"
                  className="w-full px-3 py-2 text-sm rounded-lg fs-inset font-mono tabular-nums"
                />
              </div>
              <button
                type="button"
                disabled={!disableCode.trim()}
                onClick={() => setDisableOpen(true)}
                className="px-4 py-2 min-h-[44px] rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-sm font-medium whitespace-nowrap"
              >
                Disable Two-Factor
              </button>
            </div>
          </div>
        ) : setup ? (
          <form onSubmit={handleConfirmEnable} className="space-y-4">
            <div className="flex flex-col sm:flex-row gap-5">
              <img
                src={setup.qrDataUrl}
                alt="Two-factor authentication QR code"
                className="w-40 h-40 rounded-lg border fs-border bg-white p-1 shrink-0"
              />
              <div className="space-y-3 min-w-0 flex-1">
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  Scan the QR code with your authenticator app (Google Authenticator, Authy,
                  1Password), or enter the secret manually. Then confirm the 6-digit code to
                  finish enabling two-factor authentication.
                </p>
                <div className="flex items-center justify-between gap-2">
                  <code className="block font-mono text-xs bg-white/70 dark:bg-slate-900 px-2 py-1.5 rounded fs-inset break-all">
                    {setup.secret}
                  </code>
                  <button
                    type="button"
                    onClick={() => copyText(setup.secret, 'Secret')}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-accent hover:underline shrink-0"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy</span>
                  </button>
                </div>
                <div>
                  <label htmlFor="2fa-code" className="block text-xs font-medium mb-1">
                    6-digit code from your app
                  </label>
                  <input
                    id="2fa-code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    required
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ''))}
                    placeholder="123456"
                    className="w-32 px-3 py-2 text-sm rounded-lg fs-inset font-mono tabular-nums"
                  />
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={enabling || totpCode.length !== 6}
                className="px-4 py-2 min-h-[44px] rounded-lg bg-accent hover:bg-accent-deep disabled:opacity-50 text-white text-sm font-medium whitespace-nowrap"
              >
                {enabling ? 'Verifying...' : 'Verify & Enable'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setSetup(null);
                  setTotpCode('');
                }}
                className="px-4 py-2 min-h-[44px] rounded-lg border fs-border text-sm font-medium whitespace-nowrap"
              >
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Add a second factor at sign-in with any TOTP authenticator app. If you lose your
              device, recovery codes let you back in.
            </p>
            <button
              type="button"
              disabled={startingSetup}
              onClick={handleStartSetup}
              className="inline-flex items-center gap-1.5 px-4 py-2 min-h-[44px] rounded-lg bg-accent hover:bg-accent-deep disabled:opacity-60 text-white text-sm font-medium whitespace-nowrap"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>{startingSetup ? 'Preparing...' : 'Enable Two-Factor'}</span>
            </button>
          </div>
        )}
      </div>

      {/* Active Sessions */}
      <div className="rounded-xl fs-panel p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="font-display text-base font-semibold">Active Sessions</h2>
          {!supabaseManaged && !sessionsSupabaseMode && sessions.some((s) => !s.current) && (
            <button
              type="button"
              onClick={() => setRevokeOthersOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[44px] rounded-lg border fs-border hover:text-rose-600 hover:border-rose-300 text-xs font-medium whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out Everywhere Else</span>
            </button>
          )}
        </div>

        {supabaseManaged ? (
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Active session management is handled by Supabase Auth in this deployment.
          </p>
        ) : sessionsSupabaseMode ? (
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Active session management is handled by Supabase Auth in this deployment.
          </p>
        ) : loadingSessions ? (
          <p className="text-xs text-slate-500">Loading sessions...</p>
        ) : sessions.length === 0 ? (
          <p className="text-xs text-slate-500">No active sessions found.</p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {sessions.map((s) => {
              const device = parseDevice(s.user_agent || '');
              const DeviceIcon = device.kind === 'desktop' ? Laptop : Smartphone;
              return (
                <div key={s.id} className="py-3 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="flex h-9 w-9 items-center justify-center rounded-lg fs-chip text-slate-600 dark:text-slate-300 shrink-0">
                      <DeviceIcon className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-sm font-medium truncate">
                        {device.browser} · {device.os}
                        {s.current && (
                          <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-full bg-accent-soft border border-accent-soft-border text-[10px] font-semibold text-accent-ink uppercase tracking-wide">
                            Current session
                          </span>
                        )}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate">
                        Signed in {new Date(s.created_at).toLocaleString()} · Expires{' '}
                        {new Date(s.expires_at).toLocaleString()}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={s.current || revokingId === s.id}
                    onClick={() => handleRevokeSession(s.id)}
                    className="px-3 py-2 min-h-[44px] rounded-lg border fs-border text-xs font-medium text-rose-600 hover:border-rose-300 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                  >
                    {revokingId === s.id ? 'Revoking...' : 'Revoke'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={disableOpen}
        title="Disable two-factor authentication?"
        description="Your account will be protected by password only. Anyone with your password will be able to sign in."
        confirmLabel="Disable 2FA"
        destructive
        onConfirm={handleDisable}
        onCancel={() => setDisableOpen(false)}
      />

      <ConfirmDialog
        open={revokeOthersOpen}
        title="Sign out everywhere else?"
        description="All other active sessions on every device will be immediately signed out. This session stays active."
        confirmLabel="Sign Out Others"
        destructive
        onConfirm={handleRevokeOthers}
        onCancel={() => setRevokeOthersOpen(false)}
      />
    </div>
  );
}
