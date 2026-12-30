import React, { useSyncExternalStore } from 'react';
import { Cpu, RotateCcw } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  runtimeExecutionSettingsStore,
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
            data-testid="runtime-effective-mode-badge"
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
      </div>
    </div>
  );
};

export default RuntimeExecutionSettingsSection;
