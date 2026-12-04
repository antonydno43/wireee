import { useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Clock,
  Database,
  KeyRound,
  ScrollText,
  Server,
  ShieldCheck,
  User,
  Users,
  Variable,
} from 'lucide-react';
import { AppShell } from '../../components/layout/AppShell';
import { SettingsProfileTab } from './SettingsProfileTab';
import { SettingsSecurityTab } from './SettingsSecurityTab';
import { SettingsTeamTab } from './SettingsTeamTab';
import { SettingsDataTab } from './SettingsDataTab';
import { SettingsAuditTab } from './SettingsAuditTab';
import { SettingsSchedulerTab } from './SettingsSchedulerTab';
import { SettingsVariablesTab } from './SettingsVariablesTab';
import { SettingsNotificationsTab } from './SettingsNotificationsTab';
import { SettingsApiKeysTab } from './SettingsApiKeysTab';
import { SettingsEnvironmentTab } from './SettingsEnvironmentTab';
import { SettingsDangerZoneTab } from './SettingsDangerZoneTab';

type TabId =
  | 'profile'
  | 'security'
  | 'team'
  | 'data'
  | 'audit'
  | 'scheduler'
  | 'variables'
  | 'notifications'
  | 'apikeys'
  | 'environment'
  | 'danger';

const TABS: Array<{ id: TabId; label: string; icon: typeof User }> = [
  { id: 'profile', label: 'Profile', icon: User },
  { id: 'security', label: 'Security', icon: ShieldCheck },
  { id: 'team', label: 'Team', icon: Users },
  { id: 'data', label: 'Data & Retention', icon: Database },
  { id: 'audit', label: 'Audit Log', icon: ScrollText },
  { id: 'scheduler', label: 'Scheduler', icon: Clock },
  { id: 'variables', label: 'Variables', icon: Variable },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'apikeys', label: 'API Keys', icon: KeyRound },
  { id: 'environment', label: 'Environment', icon: Server },
  { id: 'danger', label: 'Danger Zone', icon: AlertTriangle },
];

export function SettingsPage() {
  const [activeTab, setActiveTab] = useState<TabId>('profile');

  return (
    <AppShell title="Workspace Settings">
      <div className="flex flex-col lg:flex-row gap-6 items-start">
        {/* Left rail (horizontal scroll pills on mobile) */}
        <nav aria-label="Settings sections" className="w-full lg:w-56 shrink-0">
          <div className="flex lg:flex-col gap-1.5 overflow-x-auto lg:overflow-visible -mx-1 px-1 lg:mx-0 lg:px-0 pb-3 lg:pb-0 border-b fs-border lg:border-b-0 lg:sticky lg:top-24">
            {TABS.map((t) => {
              const Icon = t.icon;
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`inline-flex items-center gap-2 justify-start px-3.5 min-h-[44px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap lg:w-full ${
                    active
                      ? 'bg-accent text-white'
                      : 'bg-white dark:bg-surface-1 border fs-border text-slate-700 dark:text-slate-300 hover:border-accent'
                  }`}
                >
                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${
                      t.id === 'danger' && !active ? 'text-rose-500' : ''
                    }`}
                  />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        </nav>

        {/* Active tab content */}
        <div className="flex-1 w-full min-w-0">
          {activeTab === 'profile' && <SettingsProfileTab />}
          {activeTab === 'security' && <SettingsSecurityTab />}
          {activeTab === 'team' && <SettingsTeamTab />}
          {activeTab === 'data' && <SettingsDataTab />}
          {activeTab === 'audit' && <SettingsAuditTab />}
          {activeTab === 'scheduler' && <SettingsSchedulerTab />}
          {activeTab === 'variables' && <SettingsVariablesTab />}
          {activeTab === 'notifications' && <SettingsNotificationsTab />}
          {activeTab === 'apikeys' && <SettingsApiKeysTab />}
          {activeTab === 'environment' && <SettingsEnvironmentTab />}
          {activeTab === 'danger' && <SettingsDangerZoneTab />}
        </div>
      </div>
    </AppShell>
  );
}
