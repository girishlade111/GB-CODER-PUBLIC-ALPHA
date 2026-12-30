import React, { useSyncExternalStore } from 'react';
import { Cpu, RotateCcw } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  runtimeExecutionSettingsStore,
  type BackgroundProjectPolicy,
  type LowResourceMode,
  type MaxConcurrentRuntimesSetting,
  type ProjectConcurrencyOverride,
  type ProjectStartupModeOverride,
  type RuntimeStartupMode,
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

export const RuntimeExecutionSettingsSection: React.FC<RuntimeExecutionSettingsSectionProps> = ({
  projectId,
  projectName,
  compact = false,
  onResetComplete,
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
    </div>
  );
};

export default RuntimeExecutionSettingsSection;
