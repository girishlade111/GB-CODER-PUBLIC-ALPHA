import React, { Suspense, useCallback, useEffect, useState } from 'react';
import {
  Archive,
  Check,
  Database,
  Eye,
  EyeOff,
  FolderDown,
  KeyRound,
  Palette,
  RotateCcw,
  Sparkles,
  Trash2,
  Type,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  AI_PROVIDERS,
  type AIProviderId,
  type EditorFontFamily,
  useSettings,
} from '../../hooks/useSettings';
import { useTheme } from '../../hooks/useTheme';
import { useSnapshots } from '../../hooks/useSnapshots';
import { formatBytes } from '../../services/projectArchiveService';
import { keyManager } from '../../services/ai/keyManager';
import {
  DEFAULT_QUOTA_WARNING_THRESHOLD_PERCENT,
  loadStoragePreferences,
  MAX_QUOTA_WARNING_THRESHOLD_PERCENT,
  MIN_QUOTA_WARNING_THRESHOLD_PERCENT,
  resetStoragePreferences,
  saveStoragePreferences,
  storagePersistenceService,
  type StoragePersistenceStatus,
} from '../../services/storagePersistenceService';
import { openStorageOfflineModal } from '../../services/storage/openStorageOfflineEvent';
import { VscBadge, VscButton, VscCard, VscInput, VscSelect } from '../ui/vscPrimitives';
import { RuntimeExecutionSettingsSection } from '../settings/RuntimeExecutionSettingsSection';
import { runtimeExecutionSettingsStore } from '../../services/runtime/executionSettings';

const AiProviderSettingsModal = React.lazy(() =>
  import('../vscode/AiProviderSettingsModal').then((m) => ({ default: m.AiProviderSettingsModal })),
);

export interface DashboardSettingsViewProps {
  projectCount: number;
  onOpenBackup: () => void;
  onOpenRestore: () => void;
}

export const DashboardSettingsView: React.FC<DashboardSettingsViewProps> = ({
  projectCount,
  onOpenBackup,
  onOpenRestore,
}) => {
  const { settings, updateSettings, resetSettings } = useSettings();
  const { theme, setTheme } = useTheme();
  const { storageUsage, cleanUpOldSnapshots } = useSnapshots();

  const [inceptionKey, setInceptionKey] = useState(() => keyManager.getApiKey('inception'));
  const [atriaKey, setAtriaKey] = useState(() => keyManager.getApiKey('atria'));
  const [nvidiaKey, setNvidiaKey] = useState(() => keyManager.getApiKey('nvidia'));
  const [showKeys, setShowKeys] = useState(false);
  const [showProviderDirectory, setShowProviderDirectory] = useState(false);
  const [storageStatus, setStorageStatus] = useState<StoragePersistenceStatus | null>(null);
  const [isRetryingPersistence, setIsRetryingPersistence] = useState(false);
  const [quotaThresholdInput, setQuotaThresholdInput] = useState(() =>
    String(loadStoragePreferences().quotaWarningThresholdPercent),
  );
  const [autoRefreshExplorer, setAutoRefreshExplorer] = useState(
    () => loadStoragePreferences().autoRefreshExplorerOnOpen,
  );
  const [includeExtDepScan, setIncludeExtDepScan] = useState(
    () => loadStoragePreferences().includeExternalDependencyScan,
  );

  // Project Checkpoints > Advanced (Phase 03)
  const [cpAutoEnabled, setCpAutoEnabled] = useState(false);
  const [cpIntervalMin, setCpIntervalMin] = useState('10');
  const [cpMaxCount, setCpMaxCount] = useState('30');
  const [cpMaxBudgetMb, setCpMaxBudgetMb] = useState('50');
  const [cpExcludeSensitive, setCpExcludeSensitive] = useState(true);
  const [cpStats, setCpStats] = useState<{
    checkpointCount: number;
    uniqueBlobBytes: number;
    dedupSavedBytes: number;
  } | null>(null);
  const [cpRetentionPreviewCount, setCpRetentionPreviewCount] = useState<number | null>(null);

  const loadCheckpointPrefs = useCallback(async () => {
    try {
      const { checkpointStore, loadCheckpointSettings } = await import(
        '../../services/checkpoints/checkpointStore'
      );
      const cfg = loadCheckpointSettings();
      setCpAutoEnabled(cfg.autoEnabled);
      setCpIntervalMin(String(cfg.autoIntervalMinutes));
      setCpMaxCount(String(cfg.maxCheckpointsPerProject));
      setCpMaxBudgetMb(String(Math.round(cfg.maxStorageBytes / (1024 * 1024))));
      setCpExcludeSensitive(cfg.excludeSensitiveByDefault);
      const stats = await checkpointStore.getStorageStats();
      setCpStats(stats);
    } catch {
      // Checkpoint DB unavailable; keep safe defaults
    }
  }, []);

  useEffect(() => {
    void loadCheckpointPrefs();
  }, [loadCheckpointPrefs, projectCount]);

  const handleSaveCheckpointSettings = async () => {
    const { saveCheckpointSettings } = await import('../../services/checkpoints/checkpointStore');
    const saved = saveCheckpointSettings({
      autoEnabled: cpAutoEnabled,
      autoIntervalMinutes: Number(cpIntervalMin) || 10,
      maxCheckpointsPerProject: Number(cpMaxCount) || 30,
      maxStorageBytes: (Number(cpMaxBudgetMb) || 50) * 1024 * 1024,
      excludeSensitiveByDefault: cpExcludeSensitive,
    });
    setCpAutoEnabled(saved.autoEnabled);
    setCpIntervalMin(String(saved.autoIntervalMinutes));
    setCpMaxCount(String(saved.maxCheckpointsPerProject));
    setCpMaxBudgetMb(String(Math.round(saved.maxStorageBytes / (1024 * 1024))));
    setCpExcludeSensitive(saved.excludeSensitiveByDefault);
    setCpRetentionPreviewCount(null);
    toast.success('Checkpoint settings saved.');
  };

  const handlePreviewRetention = async () => {
    const { checkpointStore, sanitizeCheckpointSettings } = await import(
      '../../services/checkpoints/checkpointStore'
    );
    const cfg = sanitizeCheckpointSettings({
      autoEnabled: cpAutoEnabled,
      autoIntervalMinutes: Number(cpIntervalMin) || 10,
      maxCheckpointsPerProject: Number(cpMaxCount) || 30,
      maxStorageBytes: (Number(cpMaxBudgetMb) || 50) * 1024 * 1024,
      excludeSensitiveByDefault: cpExcludeSensitive,
    });
    const all = await checkpointStore.listAllCheckpoints();
    const projectIds = Array.from(new Set(all.map((c) => c.projectId)));
    let pruneCount = 0;
    for (const pid of projectIds) {
      const preview = await checkpointStore.previewRetentionCleanup(pid, cfg);
      pruneCount += preview.length;
    }
    setCpRetentionPreviewCount(pruneCount);
    toast(
      pruneCount === 0
        ? 'No checkpoints exceed your retention limit.'
        : `${pruneCount} unprotected checkpoint(s) would be pruned.`,
    );
  };

  const handleApplyRetention = async () => {
    const { checkpointStore, loadCheckpointSettings } = await import(
      '../../services/checkpoints/checkpointStore'
    );
    const cfg = loadCheckpointSettings();
    const all = await checkpointStore.listAllCheckpoints();
    const projectIds = Array.from(new Set(all.map((c) => c.projectId)));
    let pruned = 0;
    let removedBlobs = 0;
    for (const pid of projectIds) {
      const res = await checkpointStore.applyRetentionCleanup(pid, cfg);
      pruned += res.prunedCount;
      removedBlobs += res.gcRemovedBlobs;
    }
    setCpRetentionPreviewCount(null);
    await loadCheckpointPrefs();
    toast.success(`Pruned ${pruned} checkpoint(s) and cleaned ${removedBlobs} unreferenced blob(s).`);
  };

  const handleResetCheckpointSettings = async () => {
    const { resetCheckpointSettings } = await import('../../services/checkpoints/checkpointStore');
    const defaults = resetCheckpointSettings();
    setCpAutoEnabled(defaults.autoEnabled);
    setCpIntervalMin(String(defaults.autoIntervalMinutes));
    setCpMaxCount(String(defaults.maxCheckpointsPerProject));
    setCpMaxBudgetMb(String(Math.round(defaults.maxStorageBytes / (1024 * 1024))));
    setCpExcludeSensitive(defaults.excludeSensitiveByDefault);
    setCpRetentionPreviewCount(null);
    toast.success('Checkpoint settings reset to defaults.');
  };

  // Responsive Preview > Advanced (Phase 05)
  const [rpDefaultMode, setRpDefaultMode] = useState<'single' | 'multi'>('single');
  const [rpMaxPanels, setRpMaxPanels] = useState('4');
  const [rpDefaultZoom, setRpDefaultZoom] = useState<'fit' | '50' | '75' | '100' | '125'>('fit');
  const [rpShowFrames, setRpShowFrames] = useState(false);
  const [rpScrollSync, setRpScrollSync] = useState(false);
  const [rpAutoReload, setRpAutoReload] = useState(true);

  useEffect(() => {
    void import('../../services/preview/responsivePreviewStore').then(({ loadResponsiveSettings }) => {
      const cfg = loadResponsiveSettings();
      setRpDefaultMode(cfg.defaultMode);
      setRpMaxPanels(String(cfg.maxPanels));
      setRpDefaultZoom(cfg.defaultZoom);
      setRpShowFrames(cfg.showDeviceFrame);
      setRpScrollSync(cfg.scrollSyncEnabled);
      setRpAutoReload(cfg.autoReloadEnabled);
    });
  }, []);

  const handleSaveResponsiveSettings = async () => {
    const { saveResponsiveSettings } = await import('../../services/preview/responsivePreviewStore');
    const saved = saveResponsiveSettings({
      defaultMode: rpDefaultMode,
      maxPanels: Number(rpMaxPanels) || 4,
      defaultZoom: rpDefaultZoom,
      showDeviceFrame: rpShowFrames,
      scrollSyncEnabled: rpScrollSync,
      autoReloadEnabled: rpAutoReload,
    });
    setRpDefaultMode(saved.defaultMode);
    setRpMaxPanels(String(saved.maxPanels));
    setRpDefaultZoom(saved.defaultZoom);
    setRpShowFrames(saved.showDeviceFrame);
    setRpScrollSync(saved.scrollSyncEnabled);
    setRpAutoReload(saved.autoReloadEnabled);
    toast.success('Responsive preview settings saved.');
  };

  const handleResetResponsiveSettings = async () => {
    const { resetResponsiveSettings } = await import('../../services/preview/responsivePreviewStore');
    const defaults = resetResponsiveSettings();
    setRpDefaultMode(defaults.defaultMode);
    setRpMaxPanels(String(defaults.maxPanels));
    setRpDefaultZoom(defaults.defaultZoom);
    setRpShowFrames(defaults.showDeviceFrame);
    setRpScrollSync(defaults.scrollSyncEnabled);
    setRpAutoReload(defaults.autoReloadEnabled);
    toast.success('Responsive preview settings reset to defaults.');
  };

  // Syntax Rewrite > Advanced (Phase 06)
  const [srDefaultScope, setSrDefaultScope] = useState<'project' | 'folder' | 'current-file'>('project');
  const [srMaxFileKb, setSrMaxFileKb] = useState('512');
  const [srIncludeMembers, setSrIncludeMembers] = useState(false);
  const [srDiffMode, setSrDiffMode] = useState<'side-by-side' | 'inline'>('side-by-side');
  const [srExcludePolicy, setSrExcludePolicy] = useState(true);

  useEffect(() => {
    void import('../../services/syntax/syntaxRewriteService').then(({ loadSyntaxRewriteSettings }) => {
      const cfg = loadSyntaxRewriteSettings();
      setSrDefaultScope(cfg.defaultScope);
      setSrMaxFileKb(String(cfg.maxFileSizeKb));
      setSrIncludeMembers(cfg.includeMemberAccess);
      setSrDiffMode(cfg.defaultDiffMode);
      setSrExcludePolicy(cfg.excludeIgnoredAndSensitive);
    });
  }, []);

  const handleSaveSyntaxSettings = async () => {
    const { saveSyntaxRewriteSettings } = await import('../../services/syntax/syntaxRewriteService');
    const saved = saveSyntaxRewriteSettings({
      defaultScope: srDefaultScope,
      maxFileSizeKb: Number(srMaxFileKb) || 512,
      includeMemberAccess: srIncludeMembers,
      defaultDiffMode: srDiffMode,
      excludeIgnoredAndSensitive: srExcludePolicy,
    });
    setSrDefaultScope(saved.defaultScope);
    setSrMaxFileKb(String(saved.maxFileSizeKb));
    setSrIncludeMembers(saved.includeMemberAccess);
    setSrDiffMode(saved.defaultDiffMode);
    setSrExcludePolicy(saved.excludeIgnoredAndSensitive);
    toast.success('Syntax rewrite settings saved.');
  };

  const handleResetSyntaxSettings = async () => {
    const { resetSyntaxRewriteSettings } = await import('../../services/syntax/syntaxRewriteService');
    const defaults = resetSyntaxRewriteSettings();
    setSrDefaultScope(defaults.defaultScope);
    setSrMaxFileKb(String(defaults.maxFileSizeKb));
    setSrIncludeMembers(defaults.includeMemberAccess);
    setSrDiffMode(defaults.defaultDiffMode);
    setSrExcludePolicy(defaults.excludeIgnoredAndSensitive);
    toast.success('Syntax rewrite settings reset to defaults.');
  };

  // Multi-project Workspace > Advanced (Phase 07)
  const [mpEnabled, setMpEnabled] = useState(true);
  const [mpRestoreSession, setMpRestoreSession] = useState(true);
  const [mpMaxOpen, setMpMaxOpen] = useState('5');
  const [mpInactiveRuntimePolicy, setMpInactiveRuntimePolicy] = useState<'stop-and-restart' | 'manual'>('stop-and-restart');
  const [mpShowTabBar, setMpShowTabBar] = useState(true);

  useEffect(() => {
    void import('../../services/workspace/multiProjectWorkspaceStore').then(
      ({ loadMultiProjectSettings }) => {
        const cfg = loadMultiProjectSettings();
        setMpEnabled(cfg.enabled);
        setMpRestoreSession(cfg.restorePreviousSession);
        setMpMaxOpen(String(cfg.maxOpenProjects));
        setMpInactiveRuntimePolicy(cfg.inactiveRuntimePolicy);
        setMpShowTabBar(cfg.showProjectTabBar);
      },
    );
  }, []);

  const handleSaveMultiProjectSettings = async () => {
    const { saveMultiProjectSettings } = await import(
      '../../services/workspace/multiProjectWorkspaceStore'
    );
    const { settings: saved, persisted } = saveMultiProjectSettings({
      enabled: mpEnabled,
      restorePreviousSession: mpRestoreSession,
      maxOpenProjects: Number(mpMaxOpen) || 5,
      inactiveRuntimePolicy: mpInactiveRuntimePolicy,
      showProjectTabBar: mpShowTabBar,
    });
    setMpEnabled(saved.enabled);
    setMpRestoreSession(saved.restorePreviousSession);
    setMpMaxOpen(String(saved.maxOpenProjects));
    setMpInactiveRuntimePolicy(saved.inactiveRuntimePolicy);
    setMpShowTabBar(saved.showProjectTabBar);
    if (persisted) {
      window.dispatchEvent(new CustomEvent('gb-coder:multi-project-settings-updated', { detail: saved }));
      toast.success('Multi-project workspace settings saved.');
    } else {
      toast.error('Could not persist multi-project workspace settings.');
    }
  };

  const handleResetMultiProjectSettings = async () => {
    const { resetMultiProjectSettings } = await import(
      '../../services/workspace/multiProjectWorkspaceStore'
    );
    const defaults = resetMultiProjectSettings();
    setMpEnabled(defaults.enabled);
    setMpRestoreSession(defaults.restorePreviousSession);
    setMpMaxOpen(String(defaults.maxOpenProjects));
    setMpInactiveRuntimePolicy(defaults.inactiveRuntimePolicy);
    setMpShowTabBar(defaults.showProjectTabBar);
    window.dispatchEvent(new CustomEvent('gb-coder:multi-project-settings-updated', { detail: defaults }));
    toast.success('Multi-project workspace settings reset to defaults.');
  };

  // Website Quality Auditor > Advanced (Phase 08)
  const [waAutoAudit, setWaAutoAudit] = useState(false);
  const [waDebounceMs, setWaDebounceMs] = useState('2000');
  const [waMaxHistory, setWaMaxHistory] = useState('20');
  const [waMaxFindings, setWaMaxFindings] = useState('150');

  // Visual Source Editing > Advanced (Phase 10)
  const [veHighlight, setVeHighlight] = useState<'#0078d4' | '#10b981' | '#f59e0b'>('#0078d4');
  const [veReadOnly, setVeReadOnly] = useState(false);
  const [veLiveStaged, setVeLiveStaged] = useState(true);
  const [veShowDiag, setVeShowDiag] = useState(true);

  useEffect(() => {
    void import('../../services/visualEdit/visualEditSettings').then(({ loadVisualEditSettings }) => {
      const cfg = loadVisualEditSettings();
      setVeHighlight(cfg.highlightColor);
      setVeReadOnly(cfg.readOnlyMode);
      setVeLiveStaged(cfg.liveStagedPreview);
      setVeShowDiag(cfg.showMappingDiagnostics);
    });
  }, []);

  const handleSaveVisualEditSettings = async () => {
    const { saveVisualEditSettings } = await import('../../services/visualEdit/visualEditSettings');
    const saved = saveVisualEditSettings({
      highlightColor: veHighlight,
      readOnlyMode: veReadOnly,
      liveStagedPreview: veLiveStaged,
      showMappingDiagnostics: veShowDiag,
    });
    setVeHighlight(saved.highlightColor);
    setVeReadOnly(saved.readOnlyMode);
    setVeLiveStaged(saved.liveStagedPreview);
    setVeShowDiag(saved.showMappingDiagnostics);
    toast.success('Visual Source Editing settings saved.');
  };

  const handleResetVisualEditSettings = async () => {
    const { resetVisualEditSettings } = await import('../../services/visualEdit/visualEditSettings');
    const defaults = resetVisualEditSettings();
    setVeHighlight(defaults.highlightColor);
    setVeReadOnly(defaults.readOnlyMode);
    setVeLiveStaged(defaults.liveStagedPreview);
    setVeShowDiag(defaults.showMappingDiagnostics);
    toast.success('Visual Source Editing settings reset to defaults.');
  };

  useEffect(() => {
    void import('../../services/audit/auditHistoryStore').then(({ loadAuditSettings }) => {
      const cfg = loadAuditSettings();
      setWaAutoAudit(cfg.autoAuditEnabled);
      setWaDebounceMs(String(cfg.debounceMs));
      setWaMaxHistory(String(cfg.maxHistoryPerProject));
      setWaMaxFindings(String(cfg.maxFindingsPerRun));
    });
  }, []);

  const handleSaveAuditSettings = async () => {
    const { saveAuditSettings } = await import('../../services/audit/auditHistoryStore');
    const saved = saveAuditSettings({
      autoAuditEnabled: waAutoAudit,
      debounceMs: Number(waDebounceMs) || 2000,
      maxHistoryPerProject: Number(waMaxHistory) || 20,
      maxFindingsPerRun: Number(waMaxFindings) || 150,
      externalLinkCheckOptIn: false,
    });
    setWaAutoAudit(saved.autoAuditEnabled);
    setWaDebounceMs(String(saved.debounceMs));
    setWaMaxHistory(String(saved.maxHistoryPerProject));
    setWaMaxFindings(String(saved.maxFindingsPerRun));
    toast.success('Website Quality Auditor settings saved.');
  };

  const handleResetAuditSettings = async () => {
    const { resetAuditSettings } = await import('../../services/audit/auditHistoryStore');
    const defaults = resetAuditSettings();
    setWaAutoAudit(defaults.autoAuditEnabled);
    setWaDebounceMs(String(defaults.debounceMs));
    setWaMaxHistory(String(defaults.maxHistoryPerProject));
    setWaMaxFindings(String(defaults.maxFindingsPerRun));
    toast.success('Website Quality Auditor settings reset to defaults.');
  };

  const refreshStorageStatus = useCallback(async () => {
    const prefs = loadStoragePreferences();
    const status = await storagePersistenceService.getStoragePersistenceStatus(
      prefs.quotaWarningThresholdPercent,
    );
    setStorageStatus(status);
  }, []);

  const handleSaveStoragePrefs = async () => {
    const parsed = Number(quotaThresholdInput);
    const res = saveStoragePreferences({
      quotaWarningThresholdPercent: Number.isFinite(parsed)
        ? parsed
        : DEFAULT_QUOTA_WARNING_THRESHOLD_PERCENT,
      autoRefreshExplorerOnOpen: autoRefreshExplorer,
      includeExternalDependencyScan: includeExtDepScan,
    });
    setQuotaThresholdInput(String(res.preferences.quotaWarningThresholdPercent));
    setAutoRefreshExplorer(res.preferences.autoRefreshExplorerOnOpen);
    setIncludeExtDepScan(res.preferences.includeExternalDependencyScan);
    await refreshStorageStatus();
    if (res.persisted) {
      toast.success(
        `Storage preferences saved (warning threshold: ${res.preferences.quotaWarningThresholdPercent}%).`,
      );
    } else {
      toast.error(res.error || 'Could not persist storage preferences.');
    }
  };

  const handleResetStoragePrefs = async () => {
    const defaults = resetStoragePreferences();
    setQuotaThresholdInput(String(defaults.quotaWarningThresholdPercent));
    setAutoRefreshExplorer(defaults.autoRefreshExplorerOnOpen);
    setIncludeExtDepScan(defaults.includeExternalDependencyScan);
    await refreshStorageStatus();
    toast.success('Storage and offline preferences reset to defaults.');
  };

  useEffect(() => {
    void refreshStorageStatus();
  }, [refreshStorageStatus, projectCount]);

  const handleRetryPersistence = async () => {
    setIsRetryingPersistence(true);
    try {
      const result = await storagePersistenceService.requestStoragePersistence({ force: true });
      await refreshStorageStatus();
      if (result.persisted) {
        toast.success(result.reason || 'Persistent storage granted.');
      } else if (!result.supported) {
        toast(result.reason || 'Persistent storage is unavailable in this browser.');
      } else {
        toast(result.reason || 'Browser declined persistent storage.');
      }
    } finally {
      setIsRetryingPersistence(false);
    }
  };

  const fontOptions: EditorFontFamily[] = [
    'JetBrains Mono',
    'Fira Code',
    'Monaco',
    'Consolas',
    'Default',
  ];

  const handleSaveAiSettings = () => {
    const syncKey = (provider: 'inception' | 'atria' | 'nvidia', raw: string) => {
      const trimmed = raw.trim();
      if (trimmed) {
        keyManager.setApiKey(provider, trimmed, false);
      } else {
        keyManager.clearApiKey(provider);
      }
    };
    syncKey('inception', inceptionKey);
    syncKey('atria', atriaKey);
    syncKey('nvidia', nvidiaKey);
    toast.success('AI provider credentials updated in session memory.');
  };

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6 space-y-5" data-testid="settings-view">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-content-primary">Workspace Settings</h1>
          <p className="mt-0.5 text-xs text-content-secondary">
            Configure theme, editor preferences, BYOK AI providers, and local backup storage.
          </p>
        </div>
        <VscButton
          variant="ghost"
          size="sm"
          onClick={() => {
            resetSettings();
            runtimeExecutionSettingsStore.resetDefaults({ clearAllOverrides: false });
            keyManager.clearApiKey('inception');
            keyManager.clearApiKey('atria');
            keyManager.clearApiKey('nvidia');
            setInceptionKey('');
            setAtriaKey('');
            setNvidiaKey('');
            toast.success('Settings reset to defaults.');
          }}
          icon={<RotateCcw className="h-3.5 w-3.5" aria-hidden />}
        >
          Reset Defaults
        </VscButton>
      </div>

      {/* Appearance */}
      <VscCard className="p-4 bg-surface-base space-y-3">
        <div className="flex items-center gap-2">
          <Palette className="h-4 w-4 text-accent" aria-hidden />
          <h2 className="text-sm font-semibold text-content-primary">Appearance</h2>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 items-center">
          <div>
            <p className="text-xs font-medium text-content-primary">Color Theme</p>
            <p className="text-[11px] text-content-muted">
              Shared across dashboard, modals, workbench, and Monaco editor.
            </p>
          </div>
          <VscSelect
            value={theme}
            onChange={(val) => setTheme(val === 'light' ? 'light' : 'dark')}
            ariaLabel="Color Theme"
            testId="settings-theme-select"
            options={[
              { value: 'dark', label: 'VS Code Dark Modern' },
              { value: 'light', label: 'VS Code Light Modern' },
            ]}
          />
        </div>
      </VscCard>

      {/* Runtime & Execution */}
      <VscCard className="p-4 bg-surface-base">
        <RuntimeExecutionSettingsSection />
      </VscCard>

      {/* Editor Preferences */}
      <VscCard className="p-4 bg-surface-base space-y-4">
        <div className="flex items-center gap-2">
          <Type className="h-4 w-4 text-accent" aria-hidden />
          <h2 className="text-sm font-semibold text-content-primary">Editor & Preview</h2>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <VscSelect
            label="Editor Font Family"
            value={settings.editorFontFamily}
            onChange={(val) => updateSettings({ editorFontFamily: val as EditorFontFamily })}
            ariaLabel="Editor Font Family"
            options={fontOptions.map((font) => ({ value: font, label: font }))}
          />
          <VscSelect
            label="Editor Font Size"
            value={String(settings.editorFontSize)}
            onChange={(val) => updateSettings({ editorFontSize: Number(val) })}
            ariaLabel="Editor Font Size"
            options={[12, 13, 14, 15, 16, 18].map((sz) => ({
              value: String(sz),
              label: `${sz}px`,
            }))}
          />
        </div>
      </VscCard>

      {/* BYOK AI Provider Settings */}
      <VscCard className="p-4 bg-surface-base space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-accent" aria-hidden />
            <h2 className="text-sm font-semibold text-content-primary">BYOK AI Providers</h2>
          </div>
          <VscBadge tone="neutral">In-memory session credentials (never localStorage)</VscBadge>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <VscSelect
            label="Default AI Provider"
            value={settings.aiProvider}
            onChange={(val) => updateSettings({ aiProvider: val as AIProviderId })}
            ariaLabel="Default AI Provider"
            options={AI_PROVIDERS.map((p) => ({
              value: p.id,
              label: `${p.name} (${p.model})`,
            }))}
          />
          <div className="flex flex-wrap items-end justify-end gap-2">
            <VscButton
              variant="ghost"
              size="sm"
              onClick={() => setShowKeys((s) => !s)}
              icon={
                showKeys ? (
                  <EyeOff className="h-3.5 w-3.5" aria-hidden />
                ) : (
                  <Eye className="h-3.5 w-3.5" aria-hidden />
                )
              }
            >
              {showKeys ? 'Hide Keys' : 'Reveal Keys'}
            </VscButton>
            <VscButton
              variant="secondary"
              size="sm"
              onClick={() => setShowProviderDirectory(true)}
              data-testid="settings-open-provider-directory"
              icon={<KeyRound className="h-3.5 w-3.5" aria-hidden />}
            >
              All AI Providers
            </VscButton>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <VscInput
            label="Inception Labs API Key"
            type={showKeys ? 'text' : 'password'}
            value={inceptionKey}
            onChange={(e) => setInceptionKey(e.target.value)}
            placeholder="Optional BYOK key"
            autoComplete="off"
          />
          <VscInput
            label="Atria ASI API Key"
            type={showKeys ? 'text' : 'password'}
            value={atriaKey}
            onChange={(e) => setAtriaKey(e.target.value)}
            placeholder="Optional BYOK key"
            autoComplete="off"
          />
          <VscInput
            label="NVIDIA NIM API Key"
            type={showKeys ? 'text' : 'password'}
            value={nvidiaKey}
            onChange={(e) => setNvidiaKey(e.target.value)}
            placeholder="Optional BYOK key"
            autoComplete="off"
          />
        </div>

        <div className="flex justify-end">
          <VscButton
            variant="primary"
            size="sm"
            onClick={handleSaveAiSettings}
            icon={<Check className="h-3.5 w-3.5" aria-hidden />}
          >
            Save AI Keys
          </VscButton>
        </div>
      </VscCard>

      {/* Storage & Backup */}
      <VscCard className="p-4 bg-surface-base space-y-3">
        <div className="flex items-center gap-2">
          <Database className="h-4 w-4 text-accent" aria-hidden />
          <h2 className="text-sm font-semibold text-content-primary">Local Storage & Backups</h2>
        </div>
        <p className="text-xs text-content-secondary">
          {projectCount} local project{projectCount === 1 ? '' : 's'} in IndexedDB · Snapshots using{' '}
          {formatBytes(storageUsage.usedBytes)}.
        </p>
        {storageStatus && (
          <div className="rounded-md border border-stroke-subtle bg-surface-canvas p-3 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-medium text-content-primary">Storage Persistence:</span>
                <VscBadge
                  tone={
                    storageStatus.isPersisted
                      ? 'success'
                      : !storageStatus.isSupported
                        ? 'neutral'
                        : 'warning'
                  }
                >
                  {storageStatus.isPersisted
                    ? 'Persisted'
                    : !storageStatus.isSupported
                      ? 'Unavailable'
                      : 'Best-effort'}
                </VscBadge>
              </div>
              {storageStatus.isSupported && !storageStatus.isPersisted && (
                <VscButton
                  variant="secondary"
                  size="sm"
                  onClick={() => void handleRetryPersistence()}
                  disabled={isRetryingPersistence}
                  data-testid="btn-retry-persistence"
                >
                  {isRetryingPersistence ? 'Requesting...' : 'Retry Persistence'}
                </VscButton>
              )}
            </div>
            {storageStatus.estimate && (
              <p className="text-[11px] text-content-secondary">
                Browser estimate: {formatBytes(storageStatus.estimate.usage)} of{' '}
                {formatBytes(storageStatus.estimate.quota)} ({storageStatus.estimate.percentUsed.toFixed(1)}% used)
              </p>
            )}
            {storageStatus.warning && (
              <p
                className={`text-[11px] ${
                  storageStatus.isNearQuota ? 'text-amber-300' : 'text-content-muted'
                }`}
              >
                {storageStatus.warning}
              </p>
            )}
            <p className="text-[11px] text-content-muted">
              Offline notes: editing, IndexedDB saving, static preview, and local backups work offline after first load.
              npm installs, remote templates, GitHub sync, BYOK AI, and uncached WASM databases/compilers require connectivity.
            </p>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <VscButton
            variant="primary"
            size="sm"
            onClick={() => openStorageOfflineModal('storage')}
            data-testid="btn-open-storage-explorer"
            icon={<Database className="h-3.5 w-3.5" aria-hidden />}
          >
            Storage Explorer
          </VscButton>
          <VscButton
            variant="secondary"
            size="sm"
            onClick={() => openStorageOfflineModal('offline')}
            data-testid="btn-open-offline-readiness"
          >
            Offline Readiness
          </VscButton>
          <VscButton
            variant="secondary"
            size="sm"
            onClick={onOpenBackup}
            icon={<Archive className="h-3.5 w-3.5" aria-hidden />}
          >
            Export Backup
          </VscButton>
          <VscButton
            variant="secondary"
            size="sm"
            onClick={onOpenRestore}
            icon={<FolderDown className="h-3.5 w-3.5" aria-hidden />}
          >
            Restore Backup
          </VscButton>
          <VscButton
            variant="ghost"
            size="sm"
            onClick={() => {
              cleanUpOldSnapshots();
              toast.success('Snapshot cleanup completed.');
            }}
            icon={<Trash2 className="h-3.5 w-3.5" aria-hidden />}
          >
            Prune Old Snapshots
          </VscButton>
        </div>

        <div
          className="rounded-md border border-stroke-subtle bg-surface-canvas p-3 space-y-3 text-xs"
          data-testid="storage-preferences-panel"
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 items-end">
            <VscInput
              label={`Quota warning threshold (${MIN_QUOTA_WARNING_THRESHOLD_PERCENT}-${MAX_QUOTA_WARNING_THRESHOLD_PERCENT}%)`}
              type="number"
              min={MIN_QUOTA_WARNING_THRESHOLD_PERCENT}
              max={MAX_QUOTA_WARNING_THRESHOLD_PERCENT}
              value={quotaThresholdInput}
              onChange={(e) => setQuotaThresholdInput(e.target.value)}
              data-testid="input-quota-threshold"
            />
            <p className="text-[11px] text-content-muted">
              Warnings use navigator.storage.estimate() (origin-wide browser estimate). Data is never deleted automatically.
            </p>
          </div>
          <div className="space-y-1.5 text-[11px]">
            <label className="flex items-center gap-2 text-content-primary cursor-pointer">
              <input
                type="checkbox"
                checked={autoRefreshExplorer}
                onChange={(e) => setAutoRefreshExplorer(e.target.checked)}
                data-testid="toggle-storage-autorefresh"
              />
              Scan storage footprint automatically when opening Storage Explorer
            </label>
            <label className="flex items-center gap-2 text-content-primary cursor-pointer">
              <input
                type="checkbox"
                checked={includeExtDepScan}
                onChange={(e) => setIncludeExtDepScan(e.target.checked)}
                data-testid="toggle-offline-ext-deps"
              />
              Inspect active project files for external dependencies during Offline Readiness checks
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <VscButton
              variant="ghost"
              size="sm"
              onClick={() => void handleResetStoragePrefs()}
              data-testid="btn-reset-storage-prefs"
            >
              Reset Defaults
            </VscButton>
            <VscButton
              variant="primary"
              size="sm"
              onClick={() => void handleSaveStoragePrefs()}
              data-testid="btn-save-storage-prefs"
              icon={<Check className="h-3.5 w-3.5" aria-hidden />}
            >
              Save Storage Preferences
            </VscButton>
          </div>
        </div>
      </VscCard>

      {/* Project Checkpoints > Advanced */}
      <VscCard className="p-4 bg-surface-base space-y-3" data-testid="checkpoint-settings-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-accent" aria-hidden />
            <h2 className="text-sm font-semibold text-content-primary">Project Checkpoints (Advanced)</h2>
          </div>
          {cpStats && (
            <span className="text-[11px] text-content-muted">
              {cpStats.checkpointCount} checkpoint(s) | {formatBytes(cpStats.uniqueBlobBytes)} stored ({formatBytes(cpStats.dedupSavedBytes)} deduplicated)
            </span>
          )}
        </div>
        <p className="text-xs text-content-secondary">
          Configure opt-in automatic checkpoints, retention limits, and sensitive-file exclusions. Manual checkpoints are always available from the Project Time Machine.
        </p>

        <div className="space-y-2 text-xs">
          <label className="flex items-center gap-2 text-content-primary cursor-pointer">
            <input
              type="checkbox"
              checked={cpAutoEnabled}
              onChange={(e) => setCpAutoEnabled(e.target.checked)}
              data-testid="toggle-cp-auto"
            />
            Enable automatic interval and pre-AI-edit checkpoints (opt-in)
          </label>
          <label className="flex items-center gap-2 text-content-primary cursor-pointer">
            <input
              type="checkbox"
              checked={cpExcludeSensitive}
              onChange={(e) => setCpExcludeSensitive(e.target.checked)}
              data-testid="toggle-cp-exclude-sensitive"
            />
            Exclude sensitive files (.env, keys, build caches) by default
          </label>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <VscInput
            label="Interval (minutes)"
            type="number"
            min={1}
            max={180}
            value={cpIntervalMin}
            onChange={(e) => setCpIntervalMin(e.target.value)}
            data-testid="input-cp-interval"
          />
          <VscInput
            label="Max checkpoints / project"
            type="number"
            min={5}
            max={200}
            value={cpMaxCount}
            onChange={(e) => setCpMaxCount(e.target.value)}
            data-testid="input-cp-max-count"
          />
          <VscInput
            label="Storage budget (MB)"
            type="number"
            min={1}
            max={500}
            value={cpMaxBudgetMb}
            onChange={(e) => setCpMaxBudgetMb(e.target.value)}
            data-testid="input-cp-max-budget"
          />
        </div>

        {cpRetentionPreviewCount !== null && (
          <p className="text-[11px] text-content-secondary">
            Dry-run result: {cpRetentionPreviewCount} unprotected checkpoint(s) would be pruned across all projects. Protected checkpoints are always kept.
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <VscButton
              variant="secondary"
              size="sm"
              onClick={() => void handlePreviewRetention()}
              data-testid="btn-cp-preview-retention"
            >
              Preview Cleanup
            </VscButton>
            <VscButton
              variant="ghost"
              size="sm"
              onClick={() => void handleApplyRetention()}
              disabled={cpRetentionPreviewCount === 0}
              data-testid="btn-cp-apply-retention"
            >
              Apply Retention
            </VscButton>
            <VscButton
              variant="ghost"
              size="sm"
              onClick={() => void handleResetCheckpointSettings()}
              data-testid="btn-cp-reset"
            >
              Reset Defaults
            </VscButton>
          </div>
          <VscButton
            variant="primary"
            size="sm"
            onClick={() => void handleSaveCheckpointSettings()}
            data-testid="btn-cp-save"
            icon={<Check className="h-3.5 w-3.5" aria-hidden />}
          >
            Save Checkpoint Policy
          </VscButton>
        </div>
      </VscCard>

      {/* Responsive Preview > Advanced */}
      <VscCard className="p-4 bg-surface-base space-y-3" data-testid="responsive-preview-settings-card">
        <div className="flex items-center gap-2">
          <Palette className="h-4 w-4 text-accent" aria-hidden />
          <h2 className="text-sm font-semibold text-content-primary">Responsive Preview (Advanced)</h2>
        </div>
        <p className="text-xs text-content-secondary">
          Configure defaults for multi-device viewport simulation. Viewport scaling preserves exact CSS media-query widths and does not emulate device hardware, touch events, DPR, or network speed.
        </p>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-content-secondary">Default mode</span>
            <VscSelect
              value={rpDefaultMode}
              onChange={(val) => setRpDefaultMode(val === 'multi' ? 'multi' : 'single')}
              ariaLabel="Default preview mode"
              testId="rp-default-mode-select"
              options={[
                { value: 'single', label: 'Single preview' },
                { value: 'multi', label: 'Multi-device preview' },
              ]}
            />
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-content-secondary">Default zoom</span>
            <VscSelect
              value={rpDefaultZoom}
              onChange={(val) => setRpDefaultZoom(val as typeof rpDefaultZoom)}
              ariaLabel="Default preview zoom"
              testId="rp-default-zoom-select"
              options={[
                { value: 'fit', label: 'Fit to panel' },
                { value: '50', label: '50%' },
                { value: '75', label: '75%' },
                { value: '100', label: '100%' },
                { value: '125', label: '125%' },
              ]}
            />
          </div>
          <VscInput
            label="Max active panels (2-4)"
            type="number"
            min={2}
            max={4}
            value={rpMaxPanels}
            onChange={(e) => setRpMaxPanels(e.target.value)}
            data-testid="rp-max-panels-input"
          />
        </div>

        <div className="space-y-2 text-xs">
          <label className="flex items-center gap-2 text-content-primary cursor-pointer">
            <input
              type="checkbox"
              checked={rpShowFrames}
              onChange={(e) => setRpShowFrames(e.target.checked)}
              data-testid="rp-toggle-frames"
            />
            Show decorative device frames around viewports
          </label>
          <label className="flex items-center gap-2 text-content-primary cursor-pointer">
            <input
              type="checkbox"
              checked={rpScrollSync}
              onChange={(e) => setRpScrollSync(e.target.checked)}
              data-testid="rp-toggle-scroll-sync"
            />
            Enable scroll synchronization by default on isolated static previews (opt-in)
          </label>
          <label className="flex items-center gap-2 text-content-primary cursor-pointer">
            <input
              type="checkbox"
              checked={rpAutoReload}
              onChange={(e) => setRpAutoReload(e.target.checked)}
              data-testid="rp-toggle-auto-reload"
            />
            Automatically synchronize preview reloads on file changes
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <VscButton
            variant="ghost"
            size="sm"
            onClick={() => void handleResetResponsiveSettings()}
            data-testid="rp-btn-reset"
          >
            Reset Defaults
          </VscButton>
          <VscButton
            variant="primary"
            size="sm"
            onClick={() => void handleSaveResponsiveSettings()}
            data-testid="rp-btn-save"
            icon={<Check className="h-3.5 w-3.5" aria-hidden />}
          >
            Save Preview Settings
          </VscButton>
        </div>
      </VscCard>

      {/* Syntax Rewrite > Advanced */}
      <VscCard className="p-4 bg-surface-base space-y-3" data-testid="syntax-rewrite-settings-card">
        <div className="flex items-center gap-2">
          <Type className="h-4 w-4 text-accent" aria-hidden />
          <h2 className="text-sm font-semibold text-content-primary">Syntax Rewrite (Advanced)</h2>
        </div>
        <p className="text-xs text-content-secondary">
          Configure AST structural search and rewrite defaults for JS, TS, JSX, and TSX files. Pre-rewrite safety checkpoints cannot be disabled.
        </p>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-content-secondary">Default scope</span>
            <VscSelect
              value={srDefaultScope}
              onChange={(val) => setSrDefaultScope(val as typeof srDefaultScope)}
              ariaLabel="Default syntax rewrite scope"
              testId="sr-default-scope-select"
              options={[
                { value: 'project', label: 'Current project' },
                { value: 'folder', label: 'Folder' },
                { value: 'current-file', label: 'Current file' },
              ]}
            />
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-content-secondary">Default diff view</span>
            <VscSelect
              value={srDiffMode}
              onChange={(val) => setSrDiffMode(val === 'inline' ? 'inline' : 'side-by-side')}
              ariaLabel="Default diff mode"
              testId="sr-default-diff-select"
              options={[
                { value: 'side-by-side', label: 'Side-by-side' },
                { value: 'inline', label: 'Inline' },
              ]}
            />
          </div>
          <VscInput
            label="Max file size (KB)"
            type="number"
            min={64}
            max={2048}
            value={srMaxFileKb}
            onChange={(e) => setSrMaxFileKb(e.target.value)}
            data-testid="sr-max-file-input"
          />
        </div>

        <div className="space-y-2 text-xs">
          <label className="flex items-center gap-2 text-content-primary cursor-pointer">
            <input
              type="checkbox"
              checked={srIncludeMembers}
              onChange={(e) => setSrIncludeMembers(e.target.checked)}
              data-testid="sr-toggle-members"
            />
            Include member property names (obj.name) during identifier rewrite
          </label>
          <label className="flex items-center gap-2 text-content-primary cursor-pointer">
            <input
              type="checkbox"
              checked={srExcludePolicy}
              onChange={(e) => setSrExcludePolicy(e.target.checked)}
              data-testid="sr-toggle-exclude"
            />
            Skip ignored build directories and sensitive files by default
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <VscButton
            variant="ghost"
            size="sm"
            onClick={() => void handleResetSyntaxSettings()}
            data-testid="sr-btn-reset"
          >
            Reset Defaults
          </VscButton>
          <VscButton
            variant="primary"
            size="sm"
            onClick={() => void handleSaveSyntaxSettings()}
            data-testid="sr-btn-save"
            icon={<Check className="h-3.5 w-3.5" aria-hidden />}
          >
            Save Syntax Settings
          </VscButton>
        </div>
      </VscCard>

      {/* Multi-project Workspace > Advanced (Phase 07) */}
      <VscCard className="p-4 bg-surface-base space-y-3" data-testid="multi-project-settings-card">
        <div className="flex items-center gap-2">
          <Database className="h-4 w-4 text-accent" aria-hidden />
          <h2 className="text-sm font-semibold text-content-primary">
            Multi-project Workspace (Advanced)
          </h2>
        </div>
        <p className="text-xs text-content-secondary">
          Open multiple saved projects in isolated workspace tabs with separate Monaco buffers, undo histories, and diagnostics. Mobile browsers default to 1 open project to protect memory; changing limits never auto-closes dirty tabs. Project isolation and unsaved-work close confirmations remain mandatory.
        </p>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <VscInput
            label="Max open projects (1-10)"
            type="number"
            min={1}
            max={10}
            value={mpMaxOpen}
            onChange={(e) => setMpMaxOpen(e.target.value)}
            data-testid="mp-max-open-input"
          />
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-content-secondary">
              Inactive runtime handling
            </span>
            <VscSelect
              value={mpInactiveRuntimePolicy}
              onChange={(val) =>
                setMpInactiveRuntimePolicy(val === 'manual' ? 'manual' : 'stop-and-restart')
              }
              ariaLabel="Inactive runtime handling policy"
              testId="mp-runtime-policy-select"
              options={[
                {
                  value: 'stop-and-restart',
                  label: 'Stop inactive runtime (restart on demand)',
                },
                {
                  value: 'manual',
                  label: 'Manual runtime management',
                },
              ]}
            />
          </div>
        </div>

        <div className="space-y-2 text-xs">
          <label className="flex items-center gap-2 text-content-primary cursor-pointer">
            <input
              type="checkbox"
              checked={mpEnabled}
              onChange={(e) => setMpEnabled(e.target.checked)}
              data-testid="mp-toggle-enabled"
            />
            Enable multi-project workspace tabs
          </label>
          <label className="flex items-center gap-2 text-content-primary cursor-pointer">
            <input
              type="checkbox"
              checked={mpRestoreSession}
              onChange={(e) => setMpRestoreSession(e.target.checked)}
              data-testid="mp-toggle-restore"
            />
            Restore previously open workspace tabs after reload
          </label>
          <label className="flex items-center gap-2 text-content-primary cursor-pointer">
            <input
              type="checkbox"
              checked={mpShowTabBar}
              onChange={(e) => setMpShowTabBar(e.target.checked)}
              data-testid="mp-toggle-tabbar"
            />
            Show project tab bar inside workbench
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <VscButton
            variant="ghost"
            size="sm"
            onClick={() => void handleResetMultiProjectSettings()}
            data-testid="mp-btn-reset"
          >
            Reset Defaults
          </VscButton>
          <VscButton
            variant="primary"
            size="sm"
            onClick={() => void handleSaveMultiProjectSettings()}
            data-testid="mp-btn-save"
            icon={<Check className="h-3.5 w-3.5" aria-hidden />}
          >
            Save Workspace Settings
          </VscButton>
        </div>
      </VscCard>

      {/* Website Quality Auditor > Advanced (Phase 08) */}
      <VscCard className="p-4 bg-surface-base space-y-3" data-testid="website-auditor-settings-card">
        <div className="flex items-center gap-2">
          <Eye className="h-4 w-4 text-accent" aria-hidden />
          <h2 className="text-sm font-semibold text-content-primary">
            Website Quality Auditor (Advanced)
          </h2>
        </div>
        <p className="text-xs text-content-secondary">
          Configure local SEO, Accessibility, Performance, and HTML checks. Automatic auditing is opt-in and off by default.
        </p>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <VscInput
            label="Debounce (ms, 500-10000)"
            type="number"
            min={500}
            max={10000}
            value={waDebounceMs}
            onChange={(e) => setWaDebounceMs(e.target.value)}
            data-testid="wa-debounce-input"
          />
          <VscInput
            label="History per project (5-20)"
            type="number"
            min={5}
            max={20}
            value={waMaxHistory}
            onChange={(e) => setWaMaxHistory(e.target.value)}
            data-testid="wa-history-input"
          />
          <VscInput
            label="Max findings (20-250)"
            type="number"
            min={20}
            max={250}
            value={waMaxFindings}
            onChange={(e) => setWaMaxFindings(e.target.value)}
            data-testid="wa-max-findings-input"
          />
        </div>

        <div className="space-y-2 text-xs">
          <label className="flex items-center gap-2 text-content-primary cursor-pointer">
            <input
              type="checkbox"
              checked={waAutoAudit}
              onChange={(e) => setWaAutoAudit(e.target.checked)}
              data-testid="wa-toggle-auto"
            />
            Enable automatic re-auditing after preview updates (opt-in)
          </label>
          <div className="space-y-1">
            <label className="flex items-center gap-2 text-content-muted cursor-not-allowed">
              <input
                type="checkbox"
                checked={false}
                disabled
                data-testid="wa-toggle-external-links"
              />
              External link verification (unsupported in browser-only mode)
            </label>
            <p className="pl-6 text-[11px] text-content-muted">
              Disabled to avoid CORS false positives, referrer/credential leakage, and unsolicited outbound requests without a server proxy.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <VscButton
            variant="ghost"
            size="sm"
            onClick={() => void handleResetAuditSettings()}
            data-testid="wa-btn-reset"
          >
            Reset Defaults
          </VscButton>
          <VscButton
            variant="primary"
            size="sm"
            onClick={() => void handleSaveAuditSettings()}
            data-testid="wa-btn-save"
            icon={<Check className="h-3.5 w-3.5" aria-hidden />}
          >
            Save Auditor Settings
          </VscButton>
        </div>
      </VscCard>

      {/* Visual Source Editing > Advanced (Phase 10) */}
      <VscCard className="p-4 bg-surface-base space-y-3" data-testid="visual-edit-settings-card">
        <div className="flex items-center gap-2">
          <Eye className="h-4 w-4 text-accent" aria-hidden />
          <h2 className="text-sm font-semibold text-content-primary">
            Visual Source Editing (Advanced)
          </h2>
        </div>
        <p className="text-xs text-content-secondary">
          Configure element highlight appearance and staged preview behavior. Diff approval, project isolation, and pre-edit checkpoints remain mandatory.
        </p>

        <div className="space-y-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="text-content-secondary">Highlight color:</span>
            {([
              ['#0078d4', 'Blue'],
              ['#10b981', 'Green'],
              ['#f59e0b', 'Amber'],
            ] as const).map(([hex, label]) => (
              <button
                key={hex}
                type="button"
                onClick={() => setVeHighlight(hex)}
                data-testid={`ve-color-${label.toLowerCase()}`}
                className={`rounded border px-2 py-0.5 text-[11px] ${
                  veHighlight === hex ? 'border-accent font-semibold text-content-primary' : 'border-border text-content-secondary'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-content-primary cursor-pointer">
            <input
              type="checkbox"
              checked={veReadOnly}
              onChange={(e) => setVeReadOnly(e.target.checked)}
              data-testid="ve-toggle-readonly"
            />
            Read-only inspection mode (disable style editing controls)
          </label>
          <label className="flex items-center gap-2 text-content-primary cursor-pointer">
            <input
              type="checkbox"
              checked={veLiveStaged}
              onChange={(e) => setVeLiveStaged(e.target.checked)}
              data-testid="ve-toggle-staged"
            />
            Enable temporary live staged preview before diff approval
          </label>
          <label className="flex items-center gap-2 text-content-primary cursor-pointer">
            <input
              type="checkbox"
              checked={veShowDiag}
              onChange={(e) => setVeShowDiag(e.target.checked)}
              data-testid="ve-toggle-diagnostics"
            />
            Show source-mapping confidence diagnostics
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <VscButton
            variant="ghost"
            size="sm"
            onClick={() => void handleResetVisualEditSettings()}
            data-testid="ve-btn-reset"
          >
            Reset Defaults
          </VscButton>
          <VscButton
            variant="primary"
            size="sm"
            onClick={() => void handleSaveVisualEditSettings()}
            data-testid="ve-btn-save"
            icon={<Check className="h-3.5 w-3.5" aria-hidden />}
          >
            Save Inspector Settings
          </VscButton>
        </div>
      </VscCard>

      {showProviderDirectory && (
        <Suspense fallback={null}>
          <AiProviderSettingsModal
            isOpen={showProviderDirectory}
            onClose={() => setShowProviderDirectory(false)}
          />
        </Suspense>
      )}
    </div>
  );
};

export default DashboardSettingsView;
