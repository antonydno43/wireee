import { useEffect, useState } from 'react';
import { Compass, Moon, Sun } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { useAppStore } from '../../stores/useAppStore';

export function SettingsProfileTab() {
  const { user, fetchMe, addToast, theme, toggleTheme, startTour } = useAppStore();
  const [fullName, setFullName] = useState(user?.full_name || '');
  const [avatarUrl, setAvatarUrl] = useState(user?.avatar_url || '');
  const [workspaceName, setWorkspaceName] = useState(user?.workspace?.name || '');
  const [timezone, setTimezone] = useState(user?.workspace?.timezone || 'Asia/Kolkata');
  const [savingProfile, setSavingProfile] = useState(false);

  useEffect(() => {
    if (user) {
      setFullName(user.full_name);
      setAvatarUrl(user.avatar_url || '');
      setWorkspaceName(user.workspace.name);
      setTimezone(user.workspace.timezone || 'Asia/Kolkata');
    }
  }, [user]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      await apiFetch('/api/account', {
        method: 'PATCH',
        body: JSON.stringify({
          full_name: fullName.trim(),
          workspace_name: workspaceName.trim(),
          timezone,
          ...(avatarUrl.trim() ? { avatarUrl: avatarUrl.trim() } : {}),
        }),
      });
      await fetchMe();
      addToast({ type: 'success', title: 'Profile settings saved' });
    } catch (err) {
      addToast({
        type: 'error',
        title: 'Update failed',
        message: err instanceof Error ? err.message : '',
      });
    } finally {
      setSavingProfile(false);
    }
  };

  return (
    <div className="space-y-6">
      <form onSubmit={handleSaveProfile} className="rounded-xl fs-panel p-6 space-y-4">
        <h2 className="font-display text-base font-semibold">Profile & Personal Workspace</h2>
        <div>
          <label htmlFor="acc-name" className="block text-xs font-medium mb-1">
            Full Name
          </label>
          <input
            id="acc-name"
            required
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="w-full px-3 py-2 text-sm rounded-lg fs-inset"
          />
        </div>
        <div>
          <label htmlFor="acc-avatar" className="block text-xs font-medium mb-1">
            Avatar URL <span className="text-slate-400">(optional)</span>
          </label>
          <input
            id="acc-avatar"
            type="url"
            value={avatarUrl}
            onChange={(e) => setAvatarUrl(e.target.value)}
            placeholder="https://example.com/avatar.png"
            className="w-full px-3 py-2 text-sm rounded-lg fs-inset"
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label htmlFor="ws-name" className="block text-xs font-medium mb-1">
              Workspace Name
            </label>
            <input
              id="ws-name"
              required
              value={workspaceName}
              onChange={(e) => setWorkspaceName(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg fs-inset"
            />
          </div>
          <div>
            <label htmlFor="ws-tz" className="block text-xs font-medium mb-1">
              Default Timezone
            </label>
            <input
              id="ws-tz"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg fs-inset"
            />
          </div>
        </div>
        <button
          type="submit"
          disabled={savingProfile}
          className="px-4 py-2 rounded-lg bg-accent hover:bg-accent-deep text-white text-sm font-medium"
        >
          {savingProfile ? 'Saving...' : 'Save Profile Settings'}
        </button>
      </form>

      <div className="rounded-xl fs-panel p-6 space-y-4">
        <h2 className="font-display text-base font-semibold">Appearance & Tour</h2>
        <div className="flex flex-col sm:flex-row gap-3">
          <button
            type="button"
            data-testid="settings-theme-toggle"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            aria-pressed={theme === 'dark'}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] rounded-lg border fs-border text-sm font-medium text-slate-700 dark:text-slate-200 hover:border-accent hover:text-accent transition-colors whitespace-nowrap"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            <span>{theme === 'dark' ? 'Switch to Light Theme' : 'Switch to Dark Theme'}</span>
          </button>
          <button
            type="button"
            onClick={() => startTour(0)}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] rounded-lg border fs-border text-sm font-medium text-slate-700 dark:text-slate-200 hover:border-accent hover:text-accent transition-colors whitespace-nowrap"
          >
            <Compass className="w-4 h-4" />
            <span>Replay Getting Started Tour</span>
          </button>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          The theme preference is stored on this device. The guided tour walks through workflows,
          connections, schedules, and the execution inspector.
        </p>
      </div>
    </div>
  );
}
