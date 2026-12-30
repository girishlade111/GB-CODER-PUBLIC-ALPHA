import React, { useState, useEffect } from 'react';
import {
  X,
  Settings,
  Sparkles,
  Mic,
  Database,
  Type,
  Trash2,
  RotateCcw,
  Cpu,
} from 'lucide-react';
import { useSettings, EditorFontFamily, AI_PROVIDERS } from '../../hooks/useSettings';
import { useTheme } from '../../hooks/useTheme';
import { VscSelect } from '../ui/vscPrimitives';
import { RuntimeExecutionSettingsSection } from '../settings/RuntimeExecutionSettingsSection';
import { runtimeExecutionSettingsStore } from '../../services/runtime/executionSettings';
import { VOICE_LANGUAGES } from '../../services/voiceCommandService';
import { formatBytes } from '../../services/projectArchiveService';
import { useSnapshots } from '../../hooks/useSnapshots';
import toast from 'react-hot-toast';

interface IDESettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectId?: string | null;
  projectName?: string | null;
}

type SettingsSection = 'editor' | 'runtime' | 'ai' | 'voice' | 'storage';

export const IDESettingsModal: React.FC<IDESettingsModalProps> = ({
  isOpen,
  onClose,
  projectId,
  projectName,
}) => {
  const { settings, updateSettings, resetSettings } = useSettings();
  const { theme, setTheme } = useTheme();
  const { storageUsage, cleanUpOldSnapshots } = useSnapshots();
  const [activeSection, setActiveSection] = useState<SettingsSection>('editor');

  const [inceptionKey, setInceptionKey] = useState(settings.inceptionApiKey || '');
  const [atriaKey, setAtriaKey] = useState(settings.atriaApiKey || '');
  const [nvidiaKey, setNvidiaKey] = useState(settings.nvidiaApiKey || '');

  useEffect(() => {
    if (isOpen) {
      setInceptionKey(settings.inceptionApiKey || '');
      setAtriaKey(settings.atriaApiKey || '');
      setNvidiaKey(settings.nvidiaApiKey || '');
    }
  }, [isOpen, settings]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const fontOptions: EditorFontFamily[] = [
    'JetBrains Mono',
    'Fira Code',
    'Monaco',
    'Consolas',
    'Default',
  ];

  const handleSaveApiKeys = () => {
    updateSettings({
      inceptionApiKey: inceptionKey.trim(),
      atriaApiKey: atriaKey.trim(),
      nvidiaApiKey: nvidiaKey.trim(),
    });
    toast.success('Settings & API keys saved successfully');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm select-none p-4"
      onClick={onClose}
      data-testid="ide-settings-modal"
    >
      <div
        role="dialog"
        aria-modal="true"
        className="relative flex h-[560px] w-full max-w-3xl overflow-hidden rounded-[6px] border border-stroke-subtle bg-surface-raised shadow-[var(--vscode-shadow-dialog)] text-content-primary"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left Sidebar Tabs */}
        <div className="w-52 shrink-0 border-r border-stroke-subtle bg-surface-canvas p-3 flex flex-col justify-between">
          <div className="space-y-1">
            <div className="flex items-center gap-2 px-2 py-2 mb-2 text-content-primary font-semibold text-sm">
              <Settings className="h-4 w-4 text-accent" />
              <span>IDE Settings</span>
            </div>

            <button
              type="button"
              onClick={() => setActiveSection('editor')}
              className={`flex w-full items-center gap-2 rounded-[4px] px-2.5 py-2 text-xs font-medium transition-colors ${
                activeSection === 'editor'
                  ? 'bg-accent text-accent-fg'
                  : 'text-content-secondary hover:bg-surface-hover hover:text-content-primary'
              }`}
            >
              <Type className="h-4 w-4" />
              <span>Editor</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSection('runtime')}
              className={`flex w-full items-center gap-2 rounded-[4px] px-2.5 py-2 text-xs font-medium transition-colors ${
                activeSection === 'runtime'
                  ? 'bg-accent text-accent-fg'
                  : 'text-content-secondary hover:bg-surface-hover hover:text-content-primary'
              }`}
            >
              <Cpu className="h-4 w-4" />
              <span>Runtime &amp; Execution</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSection('ai')}
              className={`flex w-full items-center gap-2 rounded-[4px] px-2.5 py-2 text-xs font-medium transition-colors ${
                activeSection === 'ai'
                  ? 'bg-accent text-accent-fg'
                  : 'text-content-secondary hover:bg-surface-hover hover:text-content-primary'
              }`}
            >
              <Sparkles className="h-4 w-4" />
              <span>AI Models & Keys</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSection('voice')}
              className={`flex w-full items-center gap-2 rounded-[4px] px-2.5 py-2 text-xs font-medium transition-colors ${
                activeSection === 'voice'
                  ? 'bg-accent text-accent-fg'
                  : 'text-content-secondary hover:bg-surface-hover hover:text-content-primary'
              }`}
            >
              <Mic className="h-4 w-4" />
              <span>Voice Commands</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSection('storage')}
              className={`flex w-full items-center gap-2 rounded-[4px] px-2.5 py-2 text-xs font-medium transition-colors ${
                activeSection === 'storage'
                  ? 'bg-accent text-accent-fg'
                  : 'text-content-secondary hover:bg-surface-hover hover:text-content-primary'
              }`}
            >
              <Database className="h-4 w-4" />
              <span>Storage & Reset</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              if (window.confirm('Reset all IDE settings to default?')) {
                resetSettings();
                runtimeExecutionSettingsStore.resetDefaults({ projectId: projectId || undefined });
                toast.success('Settings reset to defaults');
              }
            }}
            className="flex items-center gap-1.5 rounded-[4px] px-2 py-1.5 text-[11px] text-content-muted hover:bg-danger/10 hover:text-danger transition-colors"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Reset Defaults</span>
          </button>
        </div>

        {/* Right Content Area */}
        <div className="flex flex-1 flex-col overflow-hidden bg-surface-raised">
          {/* Header */}
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-stroke-subtle px-6">
            <h3 className="font-semibold text-sm text-content-primary capitalize">
              {activeSection === 'editor' && 'Editor Preferences'}
              {activeSection === 'runtime' && 'Runtime & Execution'}
              {activeSection === 'ai' && 'AI Providers & Credentials'}
              {activeSection === 'voice' && 'Voice Recognition Settings'}
              {activeSection === 'storage' && 'Storage & Maintenance'}
            </h3>
            <button
              type="button"
              onClick={onClose}
              className="rounded-[4px] p-1 text-content-secondary hover:bg-surface-hover hover:text-content-primary"
              aria-label="Close settings"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Section Body */}
          <div className="flex-1 overflow-y-auto p-6 space-y-6 text-xs text-content-secondary">
            {activeSection === 'editor' && (
              <>
                <div className="space-y-2">
                  <VscSelect
                    label="Color Theme"
                    ariaLabel="Color Theme"
                    testId="ide-settings-theme-select"
                    value={theme}
                    onChange={(val) => setTheme(val === 'light' ? 'light' : 'dark')}
                    options={[
                      { value: 'dark', label: 'Dark Modern' },
                      { value: 'light', label: 'Light Modern' },
                    ]}
                  />
                </div>

                <div className="space-y-2">
                  <VscSelect
                    label="Font Family"
                    ariaLabel="Font Family"
                    testId="ide-settings-font-select"
                    value={settings.editorFontFamily}
                    onChange={(val) => updateSettings({ editorFontFamily: val as EditorFontFamily })}
                    options={fontOptions.map((f) => ({ value: f, label: f }))}
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex justify-between">
                    <label className="font-medium text-content-primary">Font Size ({settings.editorFontSize}px)</label>
                  </div>
                  <input
                    type="range"
                    min={11}
                    max={22}
                    value={settings.editorFontSize}
                    onChange={(e) => updateSettings({ editorFontSize: parseInt(e.target.value, 10) })}
                    className="w-full accent-accent"
                  />
                </div>

                <div className="flex items-center justify-between rounded-[4px] border border-stroke-subtle bg-surface-canvas p-3">
                  <div>
                    <p className="font-medium text-content-primary">Auto Run JavaScript</p>
                    <p className="text-[11px] text-content-muted">Re-execute scripts automatically upon file edits</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.autoRunJS}
                    onChange={(e) => updateSettings({ autoRunJS: e.target.checked })}
                    className="h-4 w-4 accent-accent"
                  />
                </div>

                <div className="flex items-center justify-between rounded-[4px] border border-stroke-subtle bg-surface-canvas p-3">
                  <div>
                    <p className="font-medium text-content-primary">Inline AI Ghost Text (Copilot)</p>
                    <p className="text-[11px] text-content-muted">Show intelligent code completions inside editor (Tab to accept)</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.inlineCopilotEnabled}
                    onChange={(e) => updateSettings({ inlineCopilotEnabled: e.target.checked })}
                    className="h-4 w-4 accent-accent"
                  />
                </div>
              </>
            )}

            {activeSection === 'runtime' && (
              <RuntimeExecutionSettingsSection
                projectId={projectId}
                projectName={projectName}
                compact
              />
            )}

            {activeSection === 'ai' && (
              <>
                <div className="space-y-2">
                  <label className="font-medium text-content-primary block">Default AI Provider</label>
                  <div className="grid grid-cols-3 gap-2">
                    {AI_PROVIDERS.map((prov) => (
                      <button
                        key={prov.id}
                        type="button"
                        onClick={() => updateSettings({ aiProvider: prov.id })}
                        className={`rounded-[4px] border p-3 text-left transition-all ${
                          settings.aiProvider === prov.id
                            ? 'border-accent bg-accent-subtle text-content-primary'
                            : 'border-stroke-subtle bg-surface-canvas text-content-secondary hover:border-stroke-strong'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-xs text-content-primary">{prov.name}</span>
                          <span className="rounded-[2px] bg-accent-subtle px-1 text-[9px] text-accent">
                            {prov.badge}
                          </span>
                        </div>
                        <p className="text-[10px] text-content-muted mt-1 line-clamp-2">{prov.description}</p>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-3 pt-2">
                  <h4 className="font-semibold text-xs text-content-secondary uppercase tracking-wider">
                    API Keys (Optional / Custom)
                  </h4>

                  <div className="space-y-1">
                    <label className="text-[11px] text-content-muted">Inception Labs API Key</label>
                    <input
                      type="password"
                      value={inceptionKey}
                      onChange={(e) => setInceptionKey(e.target.value)}
                      placeholder="sk-inception-..."
                      className="w-full rounded-[2px] border border-stroke-subtle bg-surface-canvas px-3 py-1.5 font-mono text-xs text-content-primary focus:border-accent focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] text-content-muted">Atria ASI API Key</label>
                    <input
                      type="password"
                      value={atriaKey}
                      onChange={(e) => setAtriaKey(e.target.value)}
                      placeholder="sk-atria-..."
                      className="w-full rounded-[2px] border border-stroke-subtle bg-surface-canvas px-3 py-1.5 font-mono text-xs text-content-primary focus:border-accent focus:outline-none"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] text-content-muted">NVIDIA NIM API Key</label>
                    <input
                      type="password"
                      value={nvidiaKey}
                      onChange={(e) => setNvidiaKey(e.target.value)}
                      placeholder="nvapi-..."
                      className="w-full rounded-[2px] border border-stroke-subtle bg-surface-canvas px-3 py-1.5 font-mono text-xs text-content-primary focus:border-accent focus:outline-none"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={handleSaveApiKeys}
                    className="rounded-[2px] bg-accent px-4 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent-hover transition-colors mt-2"
                  >
                    Save API Keys
                  </button>
                </div>
              </>
            )}

            {activeSection === 'voice' && (
              <>
                <div className="space-y-2">
                  <VscSelect
                    label="Voice Language"
                    ariaLabel="Voice Language"
                    testId="ide-settings-voice-select"
                    value={settings.voiceLanguage}
                    onChange={(val) => updateSettings({ voiceLanguage: val })}
                    options={VOICE_LANGUAGES.map((lang) => ({ value: lang.code, label: lang.label }))}
                  />
                </div>

                <div className="flex items-center justify-between rounded-[4px] border border-stroke-subtle bg-surface-canvas p-3">
                  <div>
                    <p className="font-medium text-content-primary">Voice Spoken Feedback</p>
                    <p className="text-[11px] text-content-muted">Speak short vocal confirmations after recognized commands</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.voiceFeedback}
                    onChange={(e) => updateSettings({ voiceFeedback: e.target.checked })}
                    className="h-4 w-4 accent-accent"
                  />
                </div>

                <div className="flex items-center justify-between rounded-[4px] border border-stroke-subtle bg-surface-canvas p-3">
                  <div>
                    <p className="font-medium text-content-primary">Continuous Voice Listening</p>
                    <p className="text-[11px] text-content-muted">Keep microphone open across multiple voice commands</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={settings.voiceContinuous}
                    onChange={(e) => updateSettings({ voiceContinuous: e.target.checked })}
                    className="h-4 w-4 accent-accent"
                  />
                </div>
              </>
            )}

            {activeSection === 'storage' && (
              <>
                <div className="rounded-[4px] border border-stroke-subtle bg-surface-canvas p-4 space-y-2">
                  <h4 className="font-semibold text-content-primary text-xs">IndexedDB & Workspace Storage</h4>
                  <p className="text-[11px] text-content-muted">
                    Local project backups and snapshot cache: <span className="font-bold text-content-primary">{formatBytes(storageUsage.usedBytes)} / {formatBytes(storageUsage.maxBytes)} ({storageUsage.percentage}% used)</span>
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      cleanUpOldSnapshots();
                      toast.success('Cleaned up older snapshots');
                    }}
                    className="flex items-center gap-1.5 rounded-[2px] bg-surface-raised hover:bg-surface-hover px-3 py-1.5 text-xs text-content-primary border border-stroke-subtle transition-colors mt-2"
                  >
                    <Trash2 className="h-3.5 w-3.5 text-warning" />
                    <span>Clean Up Old Snapshots</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default IDESettingsModal;
