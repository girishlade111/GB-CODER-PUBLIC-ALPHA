import React, { useState } from 'react';
import {
  Archive,
  Check,
  Database,
  Eye,
  EyeOff,
  FolderDown,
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
import { VscBadge, VscButton, VscCard, VscInput, VscSelect } from '../ui/vscPrimitives';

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

  const [inceptionKey, setInceptionKey] = useState(settings.inceptionApiKey || '');
  const [atriaKey, setAtriaKey] = useState(settings.atriaApiKey || '');
  const [nvidiaKey, setNvidiaKey] = useState(settings.nvidiaApiKey || '');
  const [showKeys, setShowKeys] = useState(false);

  const fontOptions: EditorFontFamily[] = [
    'JetBrains Mono',
    'Fira Code',
    'Monaco',
    'Consolas',
    'Default',
  ];

  const handleSaveAiSettings = () => {
    updateSettings({
      inceptionApiKey: inceptionKey.trim(),
      atriaApiKey: atriaKey.trim(),
      nvidiaApiKey: nvidiaKey.trim(),
    });
    toast.success('AI provider settings saved locally.');
  };

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-6 sm:px-6 space-y-5" data-testid="settings-view">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-content-primary">Workspace Settings</h1>
          <p className="mt-0.5 text-xs text-content-secondary">
            Configure theme, editor preferences, BYOK AI keys, and local backup storage.
          </p>
        </div>
        <VscButton
          variant="ghost"
          size="sm"
          onClick={() => {
            resetSettings();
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
          <VscBadge tone="neutral">Keys stay in local browser storage</VscBadge>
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
          <div className="flex items-end justify-end">
            <VscButton
              variant="ghost"
              size="sm"
              onClick={() => setShowKeys((s) => !s)}
              icon={showKeys ? <EyeOff className="h-3.5 w-3.5" aria-hidden /> : <Eye className="h-3.5 w-3.5" aria-hidden />}
            >
              {showKeys ? 'Hide API Keys' : 'Reveal API Keys'}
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
        <div className="flex flex-wrap items-center gap-2">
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
              const removed = cleanUpOldSnapshots();
              toast.success(
                removed > 0 ? `Cleaned up ${removed} old snapshot(s).` : 'No old snapshots to clean up.',
              );
            }}
            icon={<Trash2 className="h-3.5 w-3.5" aria-hidden />}
          >
            Prune Old Snapshots
          </VscButton>
        </div>
      </VscCard>
    </div>
  );
};

export default DashboardSettingsView;
