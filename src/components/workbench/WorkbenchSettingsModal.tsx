import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw } from 'lucide-react';
import toast from 'react-hot-toast';
import Codicon from '../ui/Codicon';
import { VscSelect } from '../ui/vscPrimitives';
import { useTheme } from '../../hooks/useTheme';
import { WorkbenchSettings } from '../../services/workbench/workbenchTypes';
import { RuntimeExecutionSettingsSection } from '../settings/RuntimeExecutionSettingsSection';

interface WorkbenchSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: WorkbenchSettings;
  onUpdateSettings: (newSettings: Partial<WorkbenchSettings>) => void;
  onResetLayout: () => void;
  projectId?: string | null;
  projectName?: string | null;
}

const SHORTCUTS = [
  { key: 'Ctrl + Shift + P', label: 'Command Palette' },
  { key: 'Ctrl + P', label: 'Quick Open / Find File' },
  { key: 'Ctrl + B', label: 'Toggle Primary Sidebar' },
  { key: 'Ctrl + J', label: 'Toggle Bottom Panel' },
  { key: 'Ctrl + `', label: 'Toggle Terminal Panel' },
  { key: 'Ctrl + Shift + E', label: 'Focus Explorer' },
  { key: 'Ctrl + Shift + F', label: 'Focus Search' },
  { key: 'Ctrl + S', label: 'Save File & Persist' },
];

export const WorkbenchSettingsModal: React.FC<WorkbenchSettingsModalProps> = ({
  isOpen,
  onClose,
  settings,
  onUpdateSettings,
  onResetLayout,
  projectId,
  projectName,
}) => {
  const { theme, setTheme } = useTheme();
  const dialogRef = useRef<HTMLDivElement>(null);
  const previouslyFocusedElementRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;

    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      previouslyFocusedElementRef.current = document.activeElement;
    }

    const focusTimer = setTimeout(() => {
      dialogRef.current?.focus();
    }, 20);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }

      // Accessible Tab / Shift+Tab focus trapping
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        );
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      clearTimeout(focusTimer);
      window.removeEventListener('keydown', handleKeyDown, true);
      if (previouslyFocusedElementRef.current && typeof previouslyFocusedElementRef.current.focus === 'function') {
        setTimeout(() => {
          previouslyFocusedElementRef.current?.focus();
        }, 10);
      }
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const content = (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="workbench-settings-title"
      aria-label="Workbench Settings"
      data-testid="workbench-settings-dialog"
      className="fixed inset-0 z-[99999] flex items-center justify-center bg-black/60 backdrop-blur-xs p-4 outline-none animate-in fade-in duration-100"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="flex w-full max-w-xl flex-col rounded-[6px] border border-[var(--vscode-panel-border,var(--vscode-sideBar-border))] bg-[var(--vscode-menu-background)] shadow-[var(--vscode-shadow-dialog)] text-[var(--vscode-editor-foreground)] overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--vscode-sideBar-border)] px-4 bg-[var(--vscode-editor-background)]">
          <div className="flex items-center gap-2">
            <Codicon name="settings-gear" className="text-sm text-[var(--vscode-button-background)]" />
            <h2 id="workbench-settings-title" className="text-xs font-semibold tracking-wide text-[var(--vscode-editor-foreground)]">
              Settings
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-6 w-6 items-center justify-center rounded-[2px] text-[var(--vscode-tab-inactiveForeground)] hover:text-[var(--vscode-editor-foreground)] hover:bg-[var(--vscode-list-hoverBackground)] transition-colors"
            aria-label="Close settings"
            data-testid="close-settings-btn"
          >
            <Codicon name="close" className="text-[13px]" />
          </button>
        </div>

        {/* Body */}
        <div className="flex max-h-[75vh] flex-col overflow-y-auto p-5 space-y-5 text-xs bg-[var(--vscode-menu-background)]">
          {/* Appearance */}
          <div>
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-[var(--vscode-tab-inactiveForeground)] mb-3">
              Appearance
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="flex flex-col gap-1 sm:col-span-2">
                <VscSelect
                  label="Color Theme"
                  ariaLabel="Color Theme"
                  testId="workbench-settings-theme-select"
                  value={theme}
                  onChange={(val) => setTheme(val === 'light' ? 'light' : 'dark')}
                  options={[
                    { value: 'dark', label: 'Dark Modern', description: 'Default VS Code dark workbench theme' },
                    { value: 'light', label: 'Light Modern', description: 'Crisp VS Code light workbench theme' },
                  ]}
                />
              </div>
            </div>
          </div>

          {/* Editor Preferences */}
          <div>
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-[var(--vscode-tab-inactiveForeground)] mb-3">
              Editor Preferences
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Font Size */}
              <div className="flex flex-col gap-1">
                <label htmlFor="wb-setting-font-size" className="text-[11px] font-medium text-[var(--vscode-tab-inactiveForeground)]">Font Size (px)</label>
                <input
                  id="wb-setting-font-size"
                  type="number"
                  min={10}
                  max={24}
                  value={settings.fontSize}
                  onChange={(e) => onUpdateSettings({ fontSize: Number(e.target.value) || 13 })}
                  className="rounded-[2px] border border-[var(--vscode-input-border)] bg-[var(--vscode-input-background)] px-2.5 py-1 text-xs text-[var(--vscode-input-foreground)] focus:border-[var(--vscode-focusBorder)] focus:outline-none"
                />
              </div>

              {/* Line Height */}
              <div className="flex flex-col gap-1">
                <label htmlFor="wb-setting-line-height" className="text-[11px] font-medium text-[var(--vscode-tab-inactiveForeground)]">Line Height (px)</label>
                <input
                  id="wb-setting-line-height"
                  type="number"
                  min={16}
                  max={36}
                  value={settings.lineHeight}
                  onChange={(e) => onUpdateSettings({ lineHeight: Number(e.target.value) || 20 })}
                  className="rounded-[2px] border border-[var(--vscode-input-border)] bg-[var(--vscode-input-background)] px-2.5 py-1 text-xs text-[var(--vscode-input-foreground)] focus:border-[var(--vscode-focusBorder)] focus:outline-none"
                />
              </div>

              {/* Tab Size */}
              <div className="flex flex-col gap-1">
                <VscSelect
                  label="Tab Size (spaces)"
                  ariaLabel="Tab Size"
                  testId="workbench-settings-tab-size"
                  value={String(settings.tabSize)}
                  onChange={(val) => onUpdateSettings({ tabSize: Number(val) || 2 })}
                  options={[
                    { value: '2', label: '2 Spaces' },
                    { value: '4', label: '4 Spaces' },
                    { value: '8', label: '8 Spaces' },
                  ]}
                />
              </div>

              {/* Terminal Font Size */}
              <div className="flex flex-col gap-1">
                <label htmlFor="wb-setting-terminal-font-size" className="text-[11px] font-medium text-[var(--vscode-tab-inactiveForeground)]">Terminal Font Size</label>
                <input
                  id="wb-setting-terminal-font-size"
                  type="number"
                  min={10}
                  max={22}
                  value={settings.terminalFontSize}
                  onChange={(e) => onUpdateSettings({ terminalFontSize: Number(e.target.value) || 13 })}
                  className="rounded-[2px] border border-[var(--vscode-input-border)] bg-[var(--vscode-input-background)] px-2.5 py-1 text-xs text-[var(--vscode-input-foreground)] focus:border-[var(--vscode-focusBorder)] focus:outline-none"
                />
              </div>

              {/* Word Wrap */}
              <div className="flex items-center justify-between col-span-1 sm:col-span-2 rounded-[4px] border border-[var(--vscode-input-border)] bg-[var(--vscode-editor-background)] px-3 py-2">
                <div>
                  <label htmlFor="wb-setting-word-wrap" className="font-medium text-[var(--vscode-editor-foreground)] cursor-pointer">Word Wrap</label>
                  <div className="text-[10px] text-[var(--vscode-tab-inactiveForeground)]">Wrap long code lines in editor</div>
                </div>
                <input
                  id="wb-setting-word-wrap"
                  type="checkbox"
                  checked={settings.wordWrap}
                  onChange={(e) => onUpdateSettings({ wordWrap: e.target.checked })}
                  className="h-4 w-4 rounded-[2px] border-[var(--vscode-input-border)] accent-[var(--vscode-button-background)] focus:ring-0"
                />
              </div>

              {/* Minimap */}
              <div className="flex items-center justify-between col-span-1 sm:col-span-2 rounded-[4px] border border-[var(--vscode-input-border)] bg-[var(--vscode-editor-background)] px-3 py-2">
                <div>
                  <label htmlFor="wb-setting-minimap" className="font-medium text-[var(--vscode-editor-foreground)] cursor-pointer">Editor Minimap</label>
                  <div className="text-[10px] text-[var(--vscode-tab-inactiveForeground)]">Show code overview scroll preview on right side</div>
                </div>
                <input
                  id="wb-setting-minimap"
                  type="checkbox"
                  checked={settings.minimap}
                  onChange={(e) => onUpdateSettings({ minimap: e.target.checked })}
                  className="h-4 w-4 rounded-[2px] border-[var(--vscode-input-border)] accent-[var(--vscode-button-background)] focus:ring-0"
                />
              </div>
            </div>
          </div>

          {/* Runtime & Execution */}
          <div className="border-t border-[var(--vscode-sideBar-border)] pt-4">
            <RuntimeExecutionSettingsSection
              projectId={projectId}
              projectName={projectName}
              compact
            />
          </div>

          {/* Keyboard Shortcuts */}
          <div>
            <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[var(--vscode-tab-inactiveForeground)] mb-3">
              <Codicon name="keyboard" className="text-xs" />
              <span>Keyboard Shortcuts</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {SHORTCUTS.map((item) => (
                <div
                  key={item.key}
                  className="flex items-center justify-between rounded-[4px] border border-[var(--vscode-input-border)] bg-[var(--vscode-editor-background)] px-2.5 py-1.5"
                >
                  <span className="text-[var(--vscode-tab-inactiveForeground)] truncate text-[11px]">{item.label}</span>
                  <kbd className="rounded-[2px] border border-[var(--vscode-input-border)] bg-[var(--vscode-menu-background)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--vscode-editor-foreground)] shrink-0">
                    {item.key}
                  </kbd>
                </div>
              ))}
            </div>
          </div>

          {/* Layout Reset */}
          <div className="border-t border-[var(--vscode-sideBar-border)] pt-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="font-medium text-[var(--vscode-editor-foreground)]">Reset Workbench Layout</div>
                <div className="text-[10px] text-[var(--vscode-tab-inactiveForeground)]">
                  Restore default 4-pane layout, panel widths, and docked view positions
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (window.confirm('Reset all panel positions, sizes, and presets to default?')) {
                    onResetLayout();
                    toast.success('Workbench layout reset to defaults');
                    onClose();
                  }
                }}
                className="flex items-center gap-1.5 rounded-[2px] border border-danger/30 bg-danger/10 px-3 py-1.5 text-xs font-medium text-danger hover:bg-danger/20 transition-colors"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reset to Default</span>
              </button>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex h-11 shrink-0 items-center justify-end border-t border-[var(--vscode-sideBar-border)] bg-[var(--vscode-editor-background)] px-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-[2px] bg-[var(--vscode-button-background)] hover:bg-[var(--vscode-button-hoverBackground)] px-4 py-1 text-xs font-normal text-[var(--vscode-button-foreground)] transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};
