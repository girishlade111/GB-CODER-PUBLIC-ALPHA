export type ShortcutContext =
  | 'VS Code IDE'
  | 'Global'
  | 'Monaco Editor'
  | 'Non-IDE views';

export interface ShortcutDefinition {
  id: string;
  category: 'General & Workspace' | 'Views & Navigation' | 'Files & Tabs' | 'Editor';
  keys: string;
  description: string;
  context: ShortcutContext;
  platform: 'All';
  availability?: string;
}

/**
 * Shared source of truth for active keyboard shortcuts displayed in
 * KeyboardShortcutsHelp. Matches registered handlers in VSCodeMode.tsx,
 * useAppShortcuts.ts, and standard Monaco editor keybindings.
 */
export const ACTIVE_KEYBOARD_SHORTCUTS: readonly ShortcutDefinition[] = [
  // General & Workspace
  {
    id: 'workbench.action.showCommands',
    category: 'General & Workspace',
    keys: 'Ctrl/Cmd+Shift+P',
    description: 'Open Command Palette (also F1)',
    context: 'VS Code IDE',
    platform: 'All',
  },
  {
    id: 'workbench.action.showCommands.f1',
    category: 'General & Workspace',
    keys: 'F1',
    description: 'Open Command Palette',
    context: 'VS Code IDE',
    platform: 'All',
  },
  {
    id: 'app.openCommandPalette',
    category: 'General & Workspace',
    keys: 'Ctrl/Cmd+K',
    description: 'Open App Command Palette',
    context: 'Global',
    platform: 'All',
    availability: 'Use Ctrl/Cmd+Shift+P inside VS Code IDE for full IDE commands',
  },
  {
    id: 'workbench.action.showKeyboardShortcuts',
    category: 'General & Workspace',
    keys: '?',
    description: 'Show Keyboard Shortcuts',
    context: 'Global',
    platform: 'All',
    availability: 'Active when not typing in an input or open dialog',
  },
  {
    id: 'workbench.action.openSettings',
    category: 'General & Workspace',
    keys: 'Ctrl/Cmd+,',
    description: 'Open Workbench Settings',
    context: 'VS Code IDE',
    platform: 'All',
  },
  {
    id: 'workbench.action.openImport',
    category: 'General & Workspace',
    keys: 'Ctrl/Cmd+Shift+I',
    description: 'Open Import Dialog',
    context: 'Global',
    platform: 'All',
    availability: 'May be intercepted by browser DevTools on some platforms',
  },
  {
    id: 'workbench.action.toggleFullScreen',
    category: 'General & Workspace',
    keys: 'F11',
    description: 'Toggle Full Screen',
    context: 'VS Code IDE',
    platform: 'All',
  },
  {
    id: 'workbench.action.togglePreviewOnly',
    category: 'Views & Navigation',
    keys: 'Alt+P',
    description: 'Toggle Preview-Only Mode',
    context: 'VS Code IDE',
    platform: 'All',
    availability: 'Preserves active file, cursor, selection, and unsaved editor changes',
  },
  {
    id: 'workbench.action.closeModal',
    category: 'General & Workspace',
    keys: 'Escape',
    description: 'Close active dialog, palette, or mobile sidebar',
    context: 'Global',
    platform: 'All',
  },

  // Views & Navigation
  {
    id: 'workbench.action.quickOpen',
    category: 'Views & Navigation',
    keys: 'Ctrl/Cmd+P',
    description: 'Quick Open File',
    context: 'VS Code IDE',
    platform: 'All',
  },
  {
    id: 'workbench.action.gotoLine',
    category: 'Views & Navigation',
    keys: 'Ctrl/Cmd+G',
    description: 'Go to Line/Column',
    context: 'VS Code IDE',
    platform: 'All',
  },
  {
    id: 'workbench.action.gotoSymbol',
    category: 'Views & Navigation',
    keys: 'Ctrl/Cmd+Shift+O',
    description: 'Go to Symbol in Editor',
    context: 'VS Code IDE',
    platform: 'All',
  },
  {
    id: 'workbench.action.showAllSymbols',
    category: 'Views & Navigation',
    keys: 'Ctrl/Cmd+P, then #',
    description: 'Go to Symbol in Workspace',
    context: 'VS Code IDE',
    platform: 'All',
    availability: 'Uses Quick Open # prefix to avoid browser Ctrl/Cmd+T new-tab collision',
  },
  {
    id: 'workbench.action.navigateBack',
    category: 'Views & Navigation',
    keys: 'Alt+[',
    description: 'Navigate Back',
    context: 'VS Code IDE',
    platform: 'All',
    availability: 'Browser-safe alternative to Alt+Left; active outside inputs and terminal',
  },
  {
    id: 'workbench.action.navigateForward',
    category: 'Views & Navigation',
    keys: 'Alt+]',
    description: 'Navigate Forward',
    context: 'VS Code IDE',
    platform: 'All',
    availability: 'Browser-safe alternative to Alt+Right; active outside inputs and terminal',
  },
  {
    id: 'editor.action.marker.next',
    category: 'Views & Navigation',
    keys: 'F8',
    description: 'Go to Next Problem',
    context: 'VS Code IDE',
    platform: 'All',
  },
  {
    id: 'editor.action.marker.prev',
    category: 'Views & Navigation',
    keys: 'Shift+F8',
    description: 'Go to Previous Problem',
    context: 'VS Code IDE',
    platform: 'All',
  },
  {
    id: 'workbench.action.openDebugLabTimeline',
    category: 'Views & Navigation',
    keys: 'Alt+Shift+D',
    description: 'Open Debug & Run Lab',
    context: 'VS Code IDE',
    platform: 'All',
    availability: 'Browser-safe alternative to Ctrl/Cmd+Shift+D (bookmark all tabs)',
  },
  {
    id: 'workbench.view.explorer',
    category: 'Views & Navigation',
    keys: 'Ctrl/Cmd+Shift+E',
    description: 'Focus Explorer',
    context: 'VS Code IDE',
    platform: 'All',
    availability: 'Owns Ctrl/Cmd+Shift+E exclusively inside VS Code IDE',
  },
  {
    id: 'app.exportZip',
    category: 'Views & Navigation',
    keys: 'Ctrl/Cmd+Shift+E',
    description: 'Export Project ZIP',
    context: 'Non-IDE views',
    platform: 'All',
    availability: 'Disabled inside VS Code IDE to avoid Explorer collision',
  },
  {
    id: 'workbench.action.findInFiles',
    category: 'Views & Navigation',
    keys: 'Ctrl/Cmd+Shift+F',
    description: 'Search: Find in Files',
    context: 'VS Code IDE',
    platform: 'All',
  },
  {
    id: 'workbench.view.sourceControl',
    category: 'Views & Navigation',
    keys: 'Ctrl/Cmd+Shift+G',
    description: 'Focus Source Control',
    context: 'VS Code IDE',
    platform: 'All',
  },
  {
    id: 'workbench.view.packages',
    category: 'Views & Navigation',
    keys: 'Ctrl/Cmd+Shift+X',
    description: 'Focus Extensions & Packages',
    context: 'VS Code IDE',
    platform: 'All',
  },
  {
    id: 'workbench.action.openRuntimes',
    category: 'Views & Navigation',
    keys: 'Alt+Shift+R',
    description: 'Open Runtime Manager',
    context: 'VS Code IDE',
    platform: 'All',
    availability: 'Browser-safe alternative to Ctrl/Cmd+Shift+R (hard reload)',
  },
  {
    id: 'workbench.action.togglePrimarySidebar',
    category: 'Views & Navigation',
    keys: 'Ctrl/Cmd+B',
    description: 'Toggle Primary Sidebar',
    context: 'VS Code IDE',
    platform: 'All',
  },
  {
    id: 'workbench.action.toggleBottomPanel',
    category: 'Views & Navigation',
    keys: 'Ctrl/Cmd+J',
    description: 'Toggle Bottom Panel',
    context: 'VS Code IDE',
    platform: 'All',
  },
  {
    id: 'workbench.action.terminal.toggleTerminal',
    category: 'Views & Navigation',
    keys: 'Ctrl/Cmd+`',
    description: 'Toggle Terminal',
    context: 'VS Code IDE',
    platform: 'All',
  },

  // Files & Tabs
  {
    id: 'workbench.action.files.save',
    category: 'Files & Tabs',
    keys: 'Ctrl/Cmd+S',
    description: 'Save Workspace',
    context: 'Global',
    platform: 'All',
    availability: 'Flushes active editor buffer to local IndexedDB storage',
  },
  {
    id: 'workbench.action.closeActiveEditor',
    category: 'Files & Tabs',
    keys: 'Ctrl/Cmd+W',
    description: 'Close Active Editor Tab',
    context: 'VS Code IDE',
    platform: 'All',
    availability: 'Browser may reserve Ctrl/Cmd+W outside focused IDE window',
  },
  {
    id: 'workbench.action.splitEditor',
    category: 'Files & Tabs',
    keys: 'Ctrl/Cmd+\\',
    description: 'Toggle Split Editor',
    context: 'VS Code IDE',
    platform: 'All',
  },

  // Editor (Monaco built-ins)
  {
    id: 'actions.find',
    category: 'Editor',
    keys: 'Ctrl/Cmd+F',
    description: 'Find in Active File',
    context: 'Monaco Editor',
    platform: 'All',
  },
  {
    id: 'editor.action.startFindReplaceAction',
    category: 'Editor',
    keys: 'Ctrl/Cmd+H',
    description: 'Find and Replace',
    context: 'Monaco Editor',
    platform: 'All',
  },
  {
    id: 'editor.action.commentLine',
    category: 'Editor',
    keys: 'Ctrl/Cmd+/',
    description: 'Toggle Line Comment',
    context: 'Monaco Editor',
    platform: 'All',
  },
  {
    id: 'editor.action.formatDocument',
    category: 'Editor',
    keys: 'Shift+Alt+F',
    description: 'Format Document',
    context: 'Monaco Editor',
    platform: 'All',
    availability: 'macOS: Shift+Option+F',
  },
  {
    id: 'editor.action.triggerSuggest',
    category: 'Editor',
    keys: 'Ctrl/Cmd+Space',
    description: 'Trigger Suggestions',
    context: 'Monaco Editor',
    platform: 'All',
  },
  {
    id: 'editor.action.addSelectionToNextFindMatch',
    category: 'Editor',
    keys: 'Ctrl/Cmd+D',
    description: 'Select Next Occurrence',
    context: 'Monaco Editor',
    platform: 'All',
  },
  {
    id: 'editor.action.insertCursorAtPosition',
    category: 'Editor',
    keys: 'Alt+Click',
    description: 'Add Cursor at Position',
    context: 'Monaco Editor',
    platform: 'All',
  },
  {
    id: 'editor.action.insertCursorBelow',
    category: 'Editor',
    keys: 'Ctrl/Cmd+Alt+Down',
    description: 'Add Cursor Below',
    context: 'Monaco Editor',
    platform: 'All',
  },
  {
    id: 'editor.action.insertCursorAbove',
    category: 'Editor',
    keys: 'Ctrl/Cmd+Alt+Up',
    description: 'Add Cursor Above',
    context: 'Monaco Editor',
    platform: 'All',
  },
  {
    id: 'undo',
    category: 'Editor',
    keys: 'Ctrl/Cmd+Z',
    description: 'Undo',
    context: 'Monaco Editor',
    platform: 'All',
  },
  {
    id: 'redo',
    category: 'Editor',
    keys: 'Ctrl/Cmd+Y',
    description: 'Redo',
    context: 'Monaco Editor',
    platform: 'All',
    availability: 'macOS also supports Cmd+Shift+Z',
  },
];

export const SHORTCUT_CATEGORIES: ReadonlyArray<ShortcutDefinition['category']> = [
  'General & Workspace',
  'Views & Navigation',
  'Files & Tabs',
  'Editor',
];

export function detectIsMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform || navigator.platform || navigator.userAgent || '';
  return /mac/i.test(platform);
}

export function formatShortcutKeys(keys: string, isMac: boolean): string {
  if (!isMac) {
    return keys
      .replace(/Ctrl\/Cmd\+/g, 'Ctrl+')
      .replace(/Cmd\/Ctrl\+/g, 'Ctrl+')
      .replace(/Cmd\//g, '')
      .replace(/\/Cmd/g, '');
  }
  return keys
    .replace(/Ctrl\/Cmd\+/g, 'Cmd+')
    .replace(/Cmd\/Ctrl\+/g, 'Cmd+')
    .replace(/Alt\+/g, 'Option+');
}
