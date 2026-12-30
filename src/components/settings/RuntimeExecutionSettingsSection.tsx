import React, { useSyncExternalStore } from 'react';
import { Cpu, RotateCcw } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  runtimeExecutionSettingsStore,
  type BackgroundProjectPolicy,
  type LowResourceMode,
  type MaxConcurrentRuntimesSetting,
  type ProjectAutoSyncOverride,
  type ProjectConcurrencyOverride,
  type ProjectStartupModeOverride,
  type ProjectTerminalProfileOverride,
  type RuntimeStartupMode,
  type TerminalProfilePreference,
  DEFAULT_DEPENDENCY_SYNC_DELAY_MS,
  DEFAULT_TERMINAL_HISTORY_LIMIT,
  DEFAULT_TERMINAL_SCROLLBACK,
} from '../../services/runtime/executionSettings';
import { VscBadge, VscButton, VscSelect } from '../ui/vscPrimitives';

export interface RuntimeExecutionSettingsSectionProps {
  /** Active project ID for per-project override (omit on global-only views). */
  projectId?: string | null;
  projectName?: string | null;
  /** Compact spacing for modal contexts (WorkbenchSettingsModal / IDESettingsModal). */
  compact?: boolean;
  /** Optional override for Reset Defaults notification. */
  onResetComplete?: () => void;
  /** Optional callback to trigger manual dependency synchronization now. */
  onSyncDependenciesNow?: () => void;
}

const STARTUP_MODE_OPTIONS: Array<{
  value: RuntimeStartupMode;
  label: string;
  description: string;
}> = [
  {
    value: 'smart-auto',
    label: 'Smart Auto (Recommended)',
    description: 'Auto-starts supported projects when browser capability estimates look suitable',
  },
  {
    value: 'automatic',
    label: 'Automatic',
    description: 'Always auto-starts supported projects (still respects trust and browser limits)',
  },
  {
    value: 'manual',
    label: 'Manual',
    description: 'Keep runtimes idle on open until you explicitly start them',
  },
];

const PROJECT_OVERRIDE_OPTIONS: Array<{
  value: ProjectStartupModeOverride;
  label: string;
  description: string;
}> = [
  { value: 'inherit', label: 'Inherit Global', description: 'Follow the global startup mode' },
  { value: 'smart-auto', label: 'Smart Auto', description: 'Use Smart Auto for this project only' },
  { value: 'automatic', label: 'Automatic', description: 'Always auto-start this project' },
  { value: 'manual', label: 'Manual', description: 'Keep this project idle until started manually' },
];

const MODE_LABELS: Record<RuntimeStartupMode, string> = {
  'smart-auto': 'Smart Auto',
  automatic: 'Automatic',
  manual: 'Manual',
};

const MODE_TONES: Record<RuntimeStartupMode, 'success' | 'warning' | 'neutral'> = {
  'smart-auto': 'success',
  automatic: 'warning',
  manual: 'neutral',
};

const MAX_CONCURRENT_OPTIONS: Array<{
  value: string;
  label: string;
  description: string;
}> = [
  { value: 'auto', label: 'Auto (Recommended)', description: 'Choose a safe limit from coarse browser estimates' },
  { value: '1', label: '1 Runtime', description: 'Run at most one runtime instance at a time' },
  { value: '2', label: '2 Runtimes', description: 'Allow WebContainer plus one worker runtime' },
  { value: '3', label: '3 Runtimes', description: 'Allow up to three concurrent runtime instances' },
  { value: '4', label: '4 Runtimes', description: 'Allow up to four concurrent runtime instances' },
  { value: '5', label: '5 Runtimes', description: 'High concurrency (ensure sufficient RAM)' },
  { value: '6', label: '6 Runtimes', description: 'Maximum configurable concurrency limit' },
];

const PROJECT_CONCURRENCY_OPTIONS: Array<{
  value: string;
  label: string;
  description: string;
}> = [
  { value: 'inherit', label: 'Inherit Global', description: 'Use the global concurrency setting' },
  ...MAX_CONCURRENT_OPTIONS,
];

const LOW_RESOURCE_OPTIONS: Array<{
  value: LowResourceMode;
  label: string;
  description: string;
}> = [
  { value: 'auto', label: 'Auto', description: 'Enable conservative queuing when browser estimates look limited' },
  { value: 'on', label: 'On', description: 'Queue optional secondary heavy runtimes until started manually' },
  { value: 'off', label: 'Off', description: 'Allow full configured concurrency without low-resource deferrals' },
];

const IDLE_TIMEOUT_OPTIONS: Array<{
  value: string;
  label: string;
  description: string;
}> = [
  { value: '5', label: '5 minutes', description: 'Stop eligible idle runtimes after 5 minutes' },
  { value: '10', label: '10 minutes', description: 'Stop eligible idle runtimes after 10 minutes' },
  { value: '15', label: '15 minutes (Default)', description: 'Stop eligible idle runtimes after 15 minutes' },
  { value: '30', label: '30 minutes', description: 'Stop eligible idle runtimes after 30 minutes' },
  { value: '60', label: '60 minutes', description: 'Stop eligible idle runtimes after 1 hour' },
  { value: '120', label: '120 minutes', description: 'Stop eligible idle runtimes after 2 hours' },
];

const BACKGROUND_POLICY_OPTIONS: Array<{
  value: BackgroundProjectPolicy;
  label: string;
  description: string;
}> = [
  {
    value: 'stop-on-switch',
    label: 'Stop on Switch',
    description: 'Clean up previous project worker runtimes when switching projects',
  },
  {
    value: 'keep-until-idle',
    label: 'Keep Until Idle',
    description: 'Retain independent worker runtimes until idle timeout (WebContainer remains active-project scoped)',
  },
];

const TERMINAL_PROFILE_OPTIONS: Array<{
  value: TerminalProfilePreference;
  label: string;
  description: string;
}> = [
  { value: 'auto', label: 'Auto Detect (Default)', description: 'Pick the primary detected runtime profile for each project' },
  { value: 'node', label: 'Node.js (WebContainer)', description: 'Interactive jsh shell in WebContainer' },
  { value: 'python', label: 'Python (Pyodide)', description: 'Interactive Python 3.12 WASM console' },
  { value: 'jq', label: 'jq (WASM)', description: 'jq 1.8.2 JSON filter console' },
  { value: 'micropython', label: 'MicroPython (WASM)', description: 'MicroPython interactive console' },
  { value: 'quickjs', label: 'QuickJS (WASM)', description: 'QuickJS interactive console' },
  { value: 'wasmoon', label: 'Lua (Wasmoon)', description: 'Lua interactive console' },
  { value: 'ruby', label: 'Ruby (WASM)', description: 'Ruby interactive console' },
  { value: 'webr', label: 'R (WebR)', description: 'WebR interactive console' },
  { value: 'workspace', label: 'Workspace Operations', description: 'Read-only manifest commands without booting a runtime' },
];

const PROJECT_TERMINAL_PROFILE_OPTIONS: Array<{
  value: ProjectTerminalProfileOverride;
  label: string;
  description: string;
}> = [
  { value: 'inherit', label: 'Inherit Global', description: 'Follow the global default terminal profile' },
  ...TERMINAL_PROFILE_OPTIONS,
];

const HISTORY_LIMIT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '50', label: '50 commands' },
  { value: '100', label: '100 commands (Default)' },
  { value: '250', label: '250 commands' },
  { value: '500', label: '500 commands' },
];

const SCROLLBACK_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '1000', label: '1,000 lines' },
  { value: '3000', label: '3,000 lines (Default)' },
  { value: '5000', label: '5,000 lines' },
  { value: '10000', label: '10,000 lines' },
];

const DEP_SYNC_DELAY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '500', label: '500 ms' },
  { value: '1000', label: '1000 ms (1 s)' },
  { value: '1500', label: '1500 ms (Default)' },
  { value: '2500', label: '2500 ms (2.5 s)' },
  { value: '5000', label: '5000 ms (5 s)' },
];

const PROJECT_AUTO_SYNC_OPTIONS: Array<{ value: ProjectAutoSyncOverride; label: string }> = [
  { value: 'inherit', label: 'Inherit Global' },
  { value: 'on', label: 'Enabled for this project' },
  { value: 'off', label: 'Disabled for this project' },
];

export const RuntimeExecutionSettingsSection: React.FC<RuntimeExecutionSettingsSectionProps> = ({
  projectId,
  projectName,
  compact = false,
  onResetComplete,
  onSyncDependenciesNow,
}) => {
  useSyncExternalStore(
    runtimeExecutionSettingsStore.subscribe,
    runtimeExecutionSettingsStore.getSnapshot,
    runtimeExecutionSettingsStore.getSnapshot,
  );

  const globalSettings = runtimeExecutionSettingsStore.getGlobalSettings();
  const effective = runtimeExecutionSettingsStore.resolveEffectiveStartupMode(projectId);
  const effectiveConcurrency = runtimeExecutionSettingsStore.resolveEffectiveConcurrencyLimit(projectId);
  const projectConcurrencyOverride = runtimeExecutionSettingsStore.getProjectConcurrencyOverride(projectId);
  const effectiveTerminalProfile = runtimeExecutionSettingsStore.resolveEffectiveTerminalProfile(projectId);
  const effectiveDepSync = runtimeExecutionSettingsStore.resolveEffectiveDependencySync(projectId);

  const handleGlobalModeChange = (value: string) => {
    const mode = value as RuntimeStartupMode;
    runtimeExecutionSettingsStore.updateGlobalSettings({ startupMode: mode });
  };

  const handleProjectOverrideChange = (value: string) => {
    if (!projectId) return;
    runtimeExecutionSettingsStore.setProjectOverride(
      projectId,
      value as ProjectStartupModeOverride,
    );
  };

  const handleMaxConcurrentChange = (value: string) => {
    const parsed: MaxConcurrentRuntimesSetting = value === 'auto' ? 'auto' : Number(value);
    runtimeExecutionSettingsStore.updateGlobalSettings({ maxConcurrentRuntimes: parsed });
  };

  const handleProjectConcurrencyChange = (value: string) => {
    if (!projectId) return;
    const parsed: ProjectConcurrencyOverride =
      value === 'inherit' ? 'inherit' : value === 'auto' ? 'auto' : Number(value);
    runtimeExecutionSettingsStore.setProjectConcurrencyOverride(projectId, parsed);
  };

  const handleResetDefaults = () => {
    runtimeExecutionSettingsStore.resetDefaults({
      projectId: projectId || undefined,
    });
    if (onResetComplete) {
      onResetComplete();
    } else {
      toast.success('Runtime & Execution settings reset to defaults.');
    }
  };

  return (
    <div
      className={compact ? 'space-y-3' : 'space-y-4'}
      data-testid="runtime-execution-settings-section"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Cpu className="h-4 w-4 text-accent shrink-0" aria-hidden />
          <h2
            className={
              compact
                ? 'text-[11px] font-bold uppercase tracking-wider text-[var(--vscode-tab-inactiveForeground)]'
                : 'text-sm font-semibold text-content-primary'
            }
          >
            Runtime &amp; Execution
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <VscBadge
            tone={MODE_TONES[effective.effectiveMode]}
            testId="runtime-effective-mode-badge"
          >
            Effective: {MODE_LABELS[effective.effectiveMode]}
            {effective.source === 'project-override' ? ' (Project override)' : ' (Global)'}
          </VscBadge>
          <VscButton
            variant="ghost"
            size="sm"
            onClick={handleResetDefaults}
            data-testid="runtime-settings-reset-btn"
            icon={<RotateCcw className="h-3.5 w-3.5" aria-hidden />}
          >
            Reset Defaults
          </VscButton>
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-content-muted">
        Configure automatic project-aware startup for supported runtimes. Trust checks and browser
        security boundaries always apply. Changing to Manual prevents future automatic activation
        without terminating running processes.
      </p>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className={projectId ? '' : 'sm:col-span-2'}>
          <VscSelect
            label="Global Startup Mode"
            ariaLabel="Global Startup Mode"
            testId="runtime-startup-mode-select"
            value={globalSettings.startupMode}
            onChange={handleGlobalModeChange}
            options={STARTUP_MODE_OPTIONS}
          />
          <p className="mt-1 text-[10.5px] text-content-muted">
            {STARTUP_MODE_OPTIONS.find((o) => o.value === globalSettings.startupMode)?.description}
          </p>
        </div>

        {projectId && (
          <div>
            <VscSelect
              label={projectName ? `Project Override (${projectName})` : 'Project Startup Override'}
              ariaLabel="Project Startup Mode Override"
              testId="runtime-project-override-select"
              value={effective.projectOverride}
              onChange={handleProjectOverrideChange}
              options={PROJECT_OVERRIDE_OPTIONS}
            />
            <p className="mt-1 text-[10.5px] text-content-muted">
              Overrides global startup mode for the active project only.
            </p>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-2">
        <label className="flex items-start justify-between gap-3 rounded-[4px] border border-stroke-subtle bg-surface-canvas px-3 py-2.5 cursor-pointer">
          <div className="min-w-0">
            <span className="block text-xs font-medium text-content-primary">
              Auto Install Dependencies
            </span>
            <span className="block text-[10.5px] text-content-muted">
              Install missing packages automatically when activating trusted Node projects.
            </span>
          </div>
          <input
            type="checkbox"
            checked={globalSettings.autoInstallDependencies}
            onChange={(e) =>
              runtimeExecutionSettingsStore.updateGlobalSettings({
                autoInstallDependencies: e.target.checked,
              })
            }
            data-testid="runtime-auto-install-toggle"
            className="mt-0.5 h-4 w-4 shrink-0 rounded-[2px] border-stroke-subtle accent-[var(--vscode-button-background)]"
          />
        </label>

        <label className="flex items-start justify-between gap-3 rounded-[4px] border border-stroke-subtle bg-surface-canvas px-3 py-2.5 cursor-pointer">
          <div className="min-w-0">
            <span className="block text-xs font-medium text-content-primary">
              Auto Start Development Server
            </span>
            <span className="block text-[10.5px] text-content-muted">
              Start the detected framework dev server after dependencies are ready.
            </span>
          </div>
          <input
            type="checkbox"
            checked={globalSettings.autoStartDevServer}
            onChange={(e) =>
              runtimeExecutionSettingsStore.updateGlobalSettings({
                autoStartDevServer: e.target.checked,
              })
            }
            data-testid="runtime-auto-start-server-toggle"
            className="mt-0.5 h-4 w-4 shrink-0 rounded-[2px] border-stroke-subtle accent-[var(--vscode-button-background)]"
          />
        </label>

        <label className="flex items-start justify-between gap-3 rounded-[4px] border border-stroke-subtle bg-surface-canvas px-3 py-2.5 cursor-pointer">
          <div className="min-w-0">
            <span className="block text-xs font-medium text-content-primary">
              Reuse Healthy Runtime
            </span>
            <span className="block text-[10.5px] text-content-muted">
              Reuse an already-booted WebContainer and verified running server when valid.
            </span>
          </div>
          <input
            type="checkbox"
            checked={globalSettings.reuseHealthyRuntime}
            onChange={(e) =>
              runtimeExecutionSettingsStore.updateGlobalSettings({
                reuseHealthyRuntime: e.target.checked,
              })
            }
            data-testid="runtime-reuse-healthy-toggle"
            className="mt-0.5 h-4 w-4 shrink-0 rounded-[2px] border-stroke-subtle accent-[var(--vscode-button-background)]"
          />
        </label>

        <label className="flex items-start justify-between gap-3 rounded-[4px] border border-stroke-subtle bg-surface-canvas px-3 py-2.5 cursor-pointer">
          <div className="min-w-0">
            <span className="block text-xs font-medium text-content-primary">
              Auto Stop Idle Runtimes
            </span>
            <span className="block text-[10.5px] text-content-muted">
              Stop eligible idle worker runtimes after the timeout. Active servers, running tasks, and retained sessions are protected.
            </span>
          </div>
          <input
            type="checkbox"
            checked={globalSettings.autoStopIdleRuntimes}
            onChange={(e) =>
              runtimeExecutionSettingsStore.updateGlobalSettings({
                autoStopIdleRuntimes: e.target.checked,
              })
            }
            data-testid="runtime-auto-stop-idle-toggle"
            className="mt-0.5 h-4 w-4 shrink-0 rounded-[2px] border-stroke-subtle accent-[var(--vscode-button-background)]"
          />
        </label>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 pt-1">
        <div>
          <VscSelect
            label="Max Concurrent Runtimes"
            ariaLabel="Maximum Concurrent Runtimes"
            testId="runtime-max-concurrent-select"
            value={String(globalSettings.maxConcurrentRuntimes)}
            onChange={handleMaxConcurrentChange}
            options={MAX_CONCURRENT_OPTIONS}
          />
          <p className="mt-1 text-[10.5px] text-content-muted">
            Effective limit: {effectiveConcurrency.limit} ({effectiveConcurrency.source}). Shared WebContainer targets count as 1 instance.
          </p>
        </div>

        <div>
          <VscSelect
            label="Low Resource Mode"
            ariaLabel="Low Resource Mode"
            testId="runtime-low-resource-select"
            value={globalSettings.lowResourceMode}
            onChange={(val) =>
              runtimeExecutionSettingsStore.updateGlobalSettings({
                lowResourceMode: val as LowResourceMode,
              })
            }
            options={LOW_RESOURCE_OPTIONS}
          />
          <p className="mt-1 text-[10.5px] text-content-muted">
            Uses coarse browser capability estimates only, never exact free RAM.
          </p>
        </div>

        <div>
          <VscSelect
            label="Idle Timeout"
            ariaLabel="Idle Timeout Minutes"
            testId="runtime-idle-timeout-select"
            value={String(globalSettings.idleTimeoutMinutes)}
            onChange={(val) =>
              runtimeExecutionSettingsStore.updateGlobalSettings({
                idleTimeoutMinutes: Number(val),
              })
            }
            options={IDLE_TIMEOUT_OPTIONS}
          />
          <p className="mt-1 text-[10.5px] text-content-muted">
            Stopped runtimes require reinitialization before running again.
          </p>
        </div>

        <div>
          <VscSelect
            label="Background Project Policy"
            ariaLabel="Background Project Runtime Policy"
            testId="runtime-background-policy-select"
            value={globalSettings.backgroundProjectPolicy}
            onChange={(val) =>
              runtimeExecutionSettingsStore.updateGlobalSettings({
                backgroundProjectPolicy: val as BackgroundProjectPolicy,
              })
            }
            options={BACKGROUND_POLICY_OPTIONS}
          />
          <p className="mt-1 text-[10.5px] text-content-muted">
            Controls worker runtimes belonging to inactive projects.
          </p>
        </div>

        {projectId && (
          <div className="sm:col-span-2">
            <VscSelect
              label={
                projectName
                  ? `Project Concurrency Override (${projectName})`
                  : 'Project Concurrency Override'
              }
              ariaLabel="Project Concurrency Override"
              testId="runtime-project-concurrency-select"
              value={String(projectConcurrencyOverride)}
              onChange={handleProjectConcurrencyChange}
              options={PROJECT_CONCURRENCY_OPTIONS}
            />
          </div>
        )}
      </div>

      {/* Terminal Profiles Subsection (FEATURE-012) */}
      <div
        className="border-t border-stroke-subtle pt-3 space-y-3"
        data-testid="terminal-profiles-settings-section"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3
            className={
              compact
                ? 'text-[11px] font-bold uppercase tracking-wider text-[var(--vscode-tab-inactiveForeground)]'
                : 'text-xs font-semibold text-content-primary'
            }
          >
            Terminal Profiles
          </h3>
          <VscBadge tone="neutral" testId="terminal-effective-profile-badge">
            Effective: {effectiveTerminalProfile.effectiveProfile}
            {effectiveTerminalProfile.source === 'project-override' ? ' (Project override)' : ' (Global)'}
          </VscBadge>
        </div>

        <p className="text-[10.5px] leading-relaxed text-content-muted">
          Choose which runtime profile opens when clicking New Terminal (+). Interactive command
          history is kept in memory only and is never persisted to browser storage. Terminal font
          size is configured in Editor Preferences.
        </p>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className={projectId ? '' : 'sm:col-span-2'}>
            <VscSelect
              label="Default Terminal Profile"
              ariaLabel="Default Terminal Profile"
              testId="terminal-global-profile-select"
              value={globalSettings.defaultTerminalProfile}
              onChange={(val) =>
                runtimeExecutionSettingsStore.updateGlobalSettings({
                  defaultTerminalProfile: val as TerminalProfilePreference,
                })
              }
              options={TERMINAL_PROFILE_OPTIONS}
            />
          </div>

          {projectId && (
            <div>
              <VscSelect
                label={projectName ? `Project Profile (${projectName})` : 'Project Terminal Profile Override'}
                ariaLabel="Project Terminal Profile Override"
                testId="terminal-project-profile-select"
                value={effectiveTerminalProfile.projectOverride}
                onChange={(val) =>
                  runtimeExecutionSettingsStore.setProjectTerminalProfileOverride(
                    projectId,
                    val as ProjectTerminalProfileOverride,
                  )
                }
                options={PROJECT_TERMINAL_PROFILE_OPTIONS}
              />
            </div>
          )}

          <div>
            <VscSelect
              label="Session History Limit (Memory-Only)"
              ariaLabel="Session History Limit"
              testId="terminal-history-limit-select"
              value={String(globalSettings.terminalHistoryLimit || DEFAULT_TERMINAL_HISTORY_LIMIT)}
              onChange={(val) =>
                runtimeExecutionSettingsStore.updateGlobalSettings({
                  terminalHistoryLimit: Number(val),
                })
              }
              options={HISTORY_LIMIT_OPTIONS}
            />
          </div>

          <div>
            <VscSelect
              label="Terminal Scrollback Lines"
              ariaLabel="Terminal Scrollback Lines"
              testId="terminal-scrollback-select"
              value={String(globalSettings.terminalScrollback || DEFAULT_TERMINAL_SCROLLBACK)}
              onChange={(val) =>
                runtimeExecutionSettingsStore.updateGlobalSettings({
                  terminalScrollback: Number(val),
                })
              }
              options={SCROLLBACK_OPTIONS}
            />
          </div>
        </div>
      </div>

      {/* Automatic Dependency Synchronization Subsection (FEATURE-013) */}
      <div
        className="border-t border-stroke-subtle pt-3 space-y-3"
        data-testid="dependency-sync-settings-section"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3
            className={
              compact
                ? 'text-[11px] font-bold uppercase tracking-wider text-[var(--vscode-tab-inactiveForeground)]'
                : 'text-xs font-semibold text-content-primary'
            }
          >
            Dependency Synchronization
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            <VscBadge
              tone={effectiveDepSync.effectiveAutoSync ? 'success' : 'neutral'}
              testId="dep-sync-effective-badge"
            >
              {effectiveDepSync.effectiveAutoSync ? 'Auto Sync Active' : 'Manual Sync Only'}
            </VscBadge>
            {onSyncDependenciesNow && (
              <VscButton
                variant="secondary"
                size="sm"
                onClick={onSyncDependenciesNow}
                data-testid="dep-sync-settings-sync-now-btn"
              >
                Sync Dependencies Now
              </VscButton>
            )}
          </div>
        </div>

        <p className="text-[10.5px] leading-relaxed text-content-muted">
          {effectiveDepSync.reason} Auto Install Dependencies above remains the authoritative
          permission for automatic installs. Restricted or untrusted projects perform zero installs
          until approved.
        </p>

        <div className="grid grid-cols-1 gap-2">
          <label className="flex items-start justify-between gap-3 rounded-[4px] border border-stroke-subtle bg-surface-canvas px-3 py-2.5 cursor-pointer">
            <div className="min-w-0">
              <span className="block text-xs font-medium text-content-primary">
                Automatic Dependency Synchronization
              </span>
              <span className="block text-[10.5px] text-content-muted">
                Reconcile committed dependency manifest edits automatically in the matching runtime.
              </span>
            </div>
            <input
              type="checkbox"
              checked={globalSettings.autoSyncDependencies}
              onChange={(e) =>
                runtimeExecutionSettingsStore.updateGlobalSettings({
                  autoSyncDependencies: e.target.checked,
                })
              }
              data-testid="dep-sync-auto-toggle"
              className="mt-0.5 h-4 w-4 shrink-0 rounded-[2px] border-stroke-subtle accent-[var(--vscode-button-background)]"
            />
          </label>

          <label className="flex items-start justify-between gap-3 rounded-[4px] border border-stroke-subtle bg-surface-canvas px-3 py-2.5 cursor-pointer">
            <div className="min-w-0">
              <span className="block text-xs font-medium text-content-primary">
                Restart Development Server When Required
              </span>
              <span className="block text-[10.5px] text-content-muted">
                Restart only the affected target server when core framework, bundler, or config dependencies change.
              </span>
            </div>
            <input
              type="checkbox"
              checked={globalSettings.restartServerOnDependencyChange}
              onChange={(e) =>
                runtimeExecutionSettingsStore.updateGlobalSettings({
                  restartServerOnDependencyChange: e.target.checked,
                })
              }
              data-testid="dep-sync-restart-toggle"
              className="mt-0.5 h-4 w-4 shrink-0 rounded-[2px] border-stroke-subtle accent-[var(--vscode-button-background)]"
            />
          </label>

          <label className="flex items-start justify-between gap-3 rounded-[4px] border border-stroke-subtle bg-surface-canvas px-3 py-2.5 cursor-pointer">
            <div className="min-w-0">
              <span className="block text-xs font-medium text-content-primary">
                Dependency Status Notifications
              </span>
              <span className="block text-[10.5px] text-content-muted">
                Show concise notifications for synchronization progress, completion, and failures.
              </span>
            </div>
            <input
              type="checkbox"
              checked={globalSettings.dependencyStatusNotifications}
              onChange={(e) =>
                runtimeExecutionSettingsStore.updateGlobalSettings({
                  dependencyStatusNotifications: e.target.checked,
                })
              }
              data-testid="dep-sync-notifications-toggle"
              className="mt-0.5 h-4 w-4 shrink-0 rounded-[2px] border-stroke-subtle accent-[var(--vscode-button-background)]"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className={projectId ? '' : 'sm:col-span-2'}>
            <VscSelect
              label="Dependency Synchronization Delay"
              ariaLabel="Dependency Synchronization Delay"
              testId="dep-sync-delay-select"
              value={String(globalSettings.dependencySyncDelayMs || DEFAULT_DEPENDENCY_SYNC_DELAY_MS)}
              onChange={(val) =>
                runtimeExecutionSettingsStore.updateGlobalSettings({
                  dependencySyncDelayMs: Number(val),
                })
              }
              options={DEP_SYNC_DELAY_OPTIONS}
            />
          </div>

          {projectId && (
            <div>
              <VscSelect
                label={projectName ? `Project Auto Sync (${projectName})` : 'Project Auto Sync Override'}
                ariaLabel="Project Automatic Dependency Sync Override"
                testId="dep-sync-project-override-select"
                value={effectiveDepSync.projectOverride}
                onChange={(val) =>
                  runtimeExecutionSettingsStore.setProjectAutoSyncOverride(
                    projectId,
                    val as ProjectAutoSyncOverride,
                  )
                }
                options={PROJECT_AUTO_SYNC_OPTIONS}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default RuntimeExecutionSettingsSection;
