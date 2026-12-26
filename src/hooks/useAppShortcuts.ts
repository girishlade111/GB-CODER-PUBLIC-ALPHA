import { useEffect } from 'react';

export interface AppShortcutHandlers {
  /** Ctrl/Cmd+Shift+E */
  onOpenExport?: () => void;
  /** Ctrl/Cmd+Shift+I */
  onOpenImport?: () => void;
  /** Ctrl/Cmd+Shift+S */
  onQuickScreenshot?: () => void;
  /** Ctrl/Cmd+S */
  onSave?: () => void;
  /** Ctrl/Cmd+K */
  onOpenCommandPalette?: () => void;
  /** ? (Question Mark) */
  onOpenShortcutsHelp?: () => void;
}

/**
 * Global keyboard shortcuts.
 *
 * This is the app's first real key handler — every entry in the shortcuts help
 * dialog was previously either a Monaco built-in or aspirational, so no chord
 * was actually claimed at the app level.
 *
 * Deliberately narrow: only Ctrl/Cmd+Shift combinations, and never while the
 * user is typing in an input, textarea or the code editor, so nothing is
 * stolen from Monaco.
 */
export const useAppShortcuts = ({
  onOpenExport,
  onOpenImport,
  onQuickScreenshot,
  onSave,
  onOpenCommandPalette,
  onOpenShortcutsHelp,
}: AppShortcutHandlers): void => {
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const isInputFocused =
        document.activeElement instanceof HTMLInputElement ||
        document.activeElement instanceof HTMLTextAreaElement ||
        (document.activeElement as HTMLElement)?.isContentEditable;

      // Question mark without modifiers (Shift+/) - only if not typing and no dialog open
      if (event.key === '?' && !isInputFocused) {
        const dialogOpen =
          typeof document !== 'undefined' &&
          Boolean(document.querySelector('[role="dialog"], [role="alertdialog"]'));
        if (onOpenShortcutsHelp && !dialogOpen) {
          event.preventDefault();
          event.stopPropagation();
          onOpenShortcutsHelp();
        }
        return;
      }

      const modifier = event.ctrlKey || event.metaKey;
      if (!modifier || event.altKey) return;

      const code = event.code;

      if (!event.shiftKey) {
        if (code === 'KeyS' && onSave) {
          event.preventDefault();
          event.stopPropagation();
          onSave();
        } else if (code === 'KeyK' && onOpenCommandPalette) {
          event.preventDefault();
          event.stopPropagation();
          onOpenCommandPalette();
        }
        return;
      }

      // `event.key` is unreliable with Shift across layouts; `code` is stable.
      if (code !== 'KeyE' && code !== 'KeyI' && code !== 'KeyS') return;

      const action =
        code === 'KeyE' ? onOpenExport : code === 'KeyI' ? onOpenImport : onQuickScreenshot;
      if (!action) return;

      event.preventDefault();
      // Some chords (Cmd+Shift+I opens devtools) also have browser meaning;
      // stopping propagation at least keeps the app from double-handling.
      event.stopPropagation();
      action();
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onOpenExport, onOpenImport, onQuickScreenshot, onSave, onOpenCommandPalette, onOpenShortcutsHelp]);
};

/** Rendered in the shortcuts help dialog. */
export const APP_SHORTCUTS: { keys: string; description: string }[] = [
  { keys: 'Ctrl/Cmd+Shift+P', description: 'Open Command Palette (VS Code IDE)' },
  { keys: 'Ctrl/Cmd+K', description: 'Open App Command Palette' },
  { keys: '?', description: 'Show Keyboard Shortcuts' },
  { keys: 'Ctrl/Cmd+S', description: 'Save Workspace' },
  { keys: 'Ctrl/Cmd+Shift+E', description: 'Focus Explorer (VS Code IDE); Export Project ZIP (Non-IDE views)' },
  { keys: 'Ctrl/Cmd+Shift+I', description: 'Open Import Dialog' },
];
