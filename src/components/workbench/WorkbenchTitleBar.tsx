import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { Cloud, Loader2 } from 'lucide-react';
import Tooltip from '../ui/Tooltip';
import UserAccountMenu from '../auth/UserAccountMenu';
import ThemeToggleButton from '../ui/ThemeToggleButton';
import Codicon from '../ui/Codicon';
import { LayoutPresetId, WorkbenchLayoutState } from '../../services/workbench/workbenchTypes';
import {
  buildMenuGroups,
  CommandDefinition,
  MENU_KEYS,
  MenuKey,
  normalizeShortcutDisplay,
} from '../../services/workbench/commandRegistry';
import { detectIsMac } from '../../constants/keyboardShortcuts';

export interface WorkbenchTitleBarProps {
  projectName: string;
  layoutState: WorkbenchLayoutState;
  /** Unified command registry entries powering all 8 menus + mobile menu. */
  commands?: readonly CommandDefinition[];
  onExecuteCommand?: (commandId: string) => void | Promise<void>;
  onTogglePrimarySidebar: () => void;
  onToggleSecondarySidebar: () => void;
  onToggleBottomPanel: () => void;
  onShowLivePreview?: () => void;
  onShowCodeAssist?: () => void;
  onMoveAssistLeft?: () => void;
  onMoveAssistRight?: () => void;
  onRemoveAssistFromRight?: () => void;
  onResetLayout?: () => void;
  assistDockLocation?: 'left' | 'right';
  onApplyPreset: (preset: LayoutPresetId) => void;
  onOpenCustomizeLayout?: () => void;
  onOpenQuickOpen: () => void;
  onOpenCommandPalette: () => void;
  onOpenSettings: () => void;
  onOpenProjects?: () => void;
  onExit?: () => void;
  webcontainerState: {
    isSupported: boolean;
    startupStage: string;
    serverPort: number | null;
    serverUrl?: string | null;
  };
  onCloudSync?: () => void;
  isCloudSyncing?: boolean;
  cloudRevision?: number | null;
  onOpenShareBadge?: () => void;
  onOpenExportShare?: () => void;
  onSave?: () => void;
  onStartDevServer?: () => void;
  onOpenRuntimes?: () => void;
  onStopIdleRuntimes?: () => void;
  onStopAllRuntimes?: () => void;
}

export const WorkbenchTitleBar: React.FC<WorkbenchTitleBarProps> = ({
  projectName,
  layoutState,
  commands = [],
  onExecuteCommand,
  onTogglePrimarySidebar,
  onToggleSecondarySidebar,
  onToggleBottomPanel,
  onResetLayout,
  onApplyPreset,
  onOpenCustomizeLayout,
  onOpenQuickOpen,
  onOpenCommandPalette,
  onOpenSettings,
  onOpenProjects,
  onExit,
  webcontainerState,
  onCloudSync,
  isCloudSyncing,
  cloudRevision,
  onOpenShareBadge,
  onOpenExportShare,
  onSave,
  onStartDevServer,
  onOpenRuntimes,
  onStopIdleRuntimes,
  onStopAllRuntimes,
}) => {
  const isMac = useMemo(() => detectIsMac(), []);
  const [activeMenu, setActiveMenu] = useState<MenuKey | null>(null);
  const [focusedItemIndex, setFocusedItemIndex] = useState<number>(-1);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [mobileSubmenu, setMobileSubmenu] = useState<MenuKey | null>(null);
  const menuBarRef = useRef<HTMLDivElement>(null);
  const triggerRefs = useRef<Partial<Record<MenuKey, HTMLButtonElement | null>>>({});
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Build minimal fallback commands only if caller didn't pass unified registry
  const effectiveCommands = useMemo<readonly CommandDefinition[]>(() => {
    if (commands.length > 0) return commands;
    const fallbacks: CommandDefinition[] = [
      {
        id: 'workbench.action.quickOpen',
        title: 'File: Open File...',
        category: 'File',
        shortcut: 'Ctrl/Cmd+P',
        menus: [{ menu: 'File', group: 'open', order: 10 }],
        perform: onOpenQuickOpen,
      },
      {
        id: 'workbench.action.files.save',
        title: 'File: Save',
        category: 'File',
        shortcut: 'Ctrl/Cmd+S',
        menus: [{ menu: 'File', group: 'save', order: 20 }],
        perform: () => onSave?.(),
      },
      {
        id: 'workbench.action.showCommands',
        title: 'View: Command Palette...',
        category: 'View',
        shortcut: 'Ctrl/Cmd+Shift+P',
        menus: [{ menu: 'View', group: 'palette', order: 10 }],
        perform: onOpenCommandPalette,
      },
      {
        id: 'workbench.action.togglePrimarySidebar',
        title: 'View: Primary Side Bar',
        category: 'View',
        shortcut: 'Ctrl/Cmd+B',
        checked: layoutState.primarySidebar.visible,
        menus: [{ menu: 'View', group: 'layout', order: 20 }],
        perform: onTogglePrimarySidebar,
      },
      {
        id: 'workbench.action.toggleBottomPanel',
        title: 'View: Panel',
        category: 'View',
        shortcut: 'Ctrl/Cmd+J',
        checked: layoutState.bottomPanel.visible,
        menus: [{ menu: 'View', group: 'layout', order: 30 }],
        perform: onToggleBottomPanel,
      },
      {
        id: 'workbench.action.toggleSecondarySidebar',
        title: 'View: Secondary Side Bar',
        category: 'View',
        checked: layoutState.secondarySidebar.visible,
        menus: [{ menu: 'View', group: 'layout', order: 40 }],
        perform: onToggleSecondarySidebar,
      },
      {
        id: 'workbench.action.resetPanelLayout',
        title: 'View: Reset Panel Layout',
        category: 'View',
        menus: [{ menu: 'View', group: 'reset', order: 90 }],
        perform: () => (onResetLayout ? onResetLayout() : onApplyPreset('DEFAULT')),
      },
      {
        id: 'workbench.action.openRuntimes',
        title: 'Run: Open Runtime Manager',
        category: 'Run',
        shortcut: 'Ctrl/Cmd+Shift+R',
        menus: [{ menu: 'Run', group: 'runtime', order: 20 }],
        perform: () => onOpenRuntimes?.(),
      },
      {
        id: 'workbench.action.terminal.toggleTerminal',
        title: 'Terminal: Toggle Terminal',
        category: 'Terminal',
        shortcut: 'Ctrl/Cmd+`',
        menus: [{ menu: 'Terminal', group: 'panel', order: 10 }],
        perform: onToggleBottomPanel,
      },
      {
        id: 'workbench.action.openSettings',
        title: 'Help: Settings',
        category: 'Help',
        shortcut: 'Ctrl/Cmd+,',
        menus: [{ menu: 'Help', group: 'prefs', order: 10 }],
        perform: onOpenSettings,
      },
    ];
    if (onStartDevServer) {
      fallbacks.push({
        id: 'workbench.action.startDevServer',
        title: 'Run: Start Development Server',
        category: 'Run',
        menus: [{ menu: 'Run', group: 'run', order: 10 }],
        perform: onStartDevServer,
      });
    }
    if (onStopIdleRuntimes) {
      fallbacks.push({
        id: 'workbench.action.stopIdleRuntimes',
        title: 'Run: Stop Idle Runtimes',
        category: 'Run',
        menus: [{ menu: 'Run', group: 'cleanup', order: 80 }],
        perform: onStopIdleRuntimes,
      });
    }
    if (onStopAllRuntimes) {
      fallbacks.push({
        id: 'workbench.action.stopAllRuntimes',
        title: 'Run: Stop All Runtimes',
        category: 'Run',
        menus: [{ menu: 'Run', group: 'cleanup', order: 90 }],
        perform: onStopAllRuntimes,
      });
    }
    if (onExit) {
      fallbacks.push({
        id: 'workbench.action.closeWorkspace',
        title: 'File: Close Workspace',
        category: 'File',
        menus: [{ menu: 'File', group: 'exit', order: 90 }],
        perform: onExit,
      });
    }
    return fallbacks;
  }, [
    commands,
    layoutState.bottomPanel.visible,
    layoutState.primarySidebar.visible,
    layoutState.secondarySidebar.visible,
    onApplyPreset,
    onExit,
    onOpenCommandPalette,
    onOpenQuickOpen,
    onOpenRuntimes,
    onOpenSettings,
    onResetLayout,
    onSave,
    onStartDevServer,
    onStopAllRuntimes,
    onStopIdleRuntimes,
    onToggleBottomPanel,
    onTogglePrimarySidebar,
    onToggleSecondarySidebar,
  ]);

  const activeGroups = useMemo(
    () => (activeMenu ? buildMenuGroups(effectiveCommands, activeMenu, isMac) : []),
    [effectiveCommands, activeMenu, isMac],
  );

  const flatActiveItems = useMemo(
    () => activeGroups.flatMap((g) => g.items),
    [activeGroups],
  );

  const mobileGroups = useMemo(
    () => (mobileSubmenu ? buildMenuGroups(effectiveCommands, mobileSubmenu, isMac) : []),
    [effectiveCommands, mobileSubmenu, isMac],
  );

  const closeMenus = useCallback(() => {
    setActiveMenu(null);
    setFocusedItemIndex(-1);
    setIsMobileMenuOpen(false);
    setMobileSubmenu(null);
  }, []);

  const executeItem = useCallback(
    (cmd: CommandDefinition) => {
      if (cmd.enabled === false) return;
      closeMenus();
      if (onExecuteCommand) {
        void onExecuteCommand(cmd.id);
      } else {
        void cmd.perform();
      }
    },
    [closeMenus, onExecuteCommand],
  );

  // Close on outside click
  useEffect(() => {
    if (!activeMenu && !isMobileMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (menuBarRef.current && !menuBarRef.current.contains(e.target as Node)) {
        closeMenus();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [activeMenu, isMobileMenuOpen, closeMenus]);

  // Keyboard navigation for open desktop menu
  useEffect(() => {
    if (!activeMenu) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const menuIdx = MENU_KEYS.indexOf(activeMenu);
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        const prevMenu = activeMenu;
        closeMenus();
        triggerRefs.current[prevMenu]?.focus();
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        const nextMenu = MENU_KEYS[(menuIdx + 1) % MENU_KEYS.length];
        setActiveMenu(nextMenu);
        setFocusedItemIndex(-1);
        triggerRefs.current[nextMenu]?.focus();
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const prevMenu = MENU_KEYS[(menuIdx - 1 + MENU_KEYS.length) % MENU_KEYS.length];
        setActiveMenu(prevMenu);
        setFocusedItemIndex(-1);
        triggerRefs.current[prevMenu]?.focus();
        return;
      }
      if (flatActiveItems.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setFocusedItemIndex((prev) => {
          const next = prev + 1;
          for (let step = 0; step < flatActiveItems.length; step++) {
            const idx = (next + step) % flatActiveItems.length;
            if (flatActiveItems[idx].command.enabled !== false) return idx;
          }
          return prev;
        });
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setFocusedItemIndex((prev) => {
          const next = prev <= 0 ? flatActiveItems.length - 1 : prev - 1;
          for (let step = 0; step < flatActiveItems.length; step++) {
            const idx = (next - step + flatActiveItems.length) % flatActiveItems.length;
            if (flatActiveItems[idx].command.enabled !== false) return idx;
          }
          return prev;
        });
        return;
      }
      if (e.key === 'Home') {
        e.preventDefault();
        const first = flatActiveItems.findIndex((i) => i.command.enabled !== false);
        setFocusedItemIndex(first >= 0 ? first : 0);
        return;
      }
      if (e.key === 'End') {
        e.preventDefault();
        for (let i = flatActiveItems.length - 1; i >= 0; i--) {
          if (flatActiveItems[i].command.enabled !== false) {
            setFocusedItemIndex(i);
            return;
          }
        }
        return;
      }
      if ((e.key === 'Enter' || e.key === ' ') && focusedItemIndex >= 0) {
        e.preventDefault();
        const target = flatActiveItems[focusedItemIndex];
        if (target && target.command.enabled !== false) {
          executeItem(target.command);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [activeMenu, closeMenus, executeItem, flatActiveItems, focusedItemIndex]);

  // Keep focused item scrolled into view inside tall menus
  useEffect(() => {
    if (!activeMenu || focusedItemIndex < 0 || !dropdownRef.current) return;
    const el = dropdownRef.current.querySelector(`[data-menu-index="${focusedItemIndex}"]`);
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [activeMenu, focusedItemIndex]);

  // Escape handler for mobile menu
  useEffect(() => {
    if (!isMobileMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (mobileSubmenu) {
          setMobileSubmenu(null);
        } else {
          closeMenus();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isMobileMenuOpen, mobileSubmenu, closeMenus]);

  const getTestIdForCommand = (menu: MenuKey, cmdId: string): string | undefined => {
    if (cmdId === 'workbench.action.files.save') return 'menu-file-save';
    if (cmdId === 'workbench.action.toggleSecondarySidebar') return 'menu-view-toggle-secondary-sidebar';
    if (cmdId === 'workbench.view.preview') return 'menu-view-show-preview';
    if (cmdId === 'workbench.view.codeAssist') return 'menu-view-show-assist';
    if (cmdId === 'workbench.action.moveCodeAssistLeft') return 'menu-view-move-assist-left';
    if (cmdId === 'workbench.action.moveCodeAssistRight') return 'menu-view-move-assist-right';
    if (cmdId === 'workbench.action.removeCodeAssistRight') return 'menu-view-remove-assist-right';
    if (cmdId === 'workbench.action.resetPanelLayout') return 'menu-view-reset-panel-layout';
    return `menu-${menu.toLowerCase()}-${cmdId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  };

  return (
    <header
      className="flex h-[35px] shrink-0 items-center justify-between border-b border-[var(--vscode-titleBar-border,#2b2b2b)] bg-[var(--vscode-titleBar-activeBackground,#181818)] px-2 text-xs text-[var(--vscode-titleBar-activeForeground,#cccccc)] select-none z-30 font-sans"
      data-testid="vscode-topbar"
    >
      {/* Left: Brand & Classic Accessible Menubar */}
      <div className="flex items-center gap-1 min-w-0" ref={menuBarRef}>
        <div
          onClick={onOpenProjects}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onOpenProjects?.();
            }
          }}
          data-testid="nav-home"
          title="Return to Projects Dashboard"
          aria-label="Return to Projects Dashboard"
          role="button"
          tabIndex={0}
          className="flex items-center justify-center p-1 rounded-[2px] hover:bg-white/10 text-[#0078d4] transition-colors cursor-pointer mr-0.5 shrink-0"
        >
          <Codicon name="vscode" className="text-base text-[#0078d4]" />
        </div>

        {/* Desktop Menubar */}
        <nav
          className="hidden md:flex items-center text-xs relative"
          role="menubar"
          aria-label="Application menu bar"
        >
          {MENU_KEYS.map((menu) => {
            const isOpen = activeMenu === menu;
            let flatCounter = 0;

            return (
              <div key={menu} className="relative">
                <button
                  ref={(el) => {
                    triggerRefs.current[menu] = el;
                  }}
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={isOpen}
                  data-testid={`menubar-${menu.toLowerCase()}`}
                  // Prevent stealing focus/selection from Monaco when opening Edit/Selection menus
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setActiveMenu((prev) => (prev === menu ? null : menu));
                    setFocusedItemIndex(-1);
                  }}
                  onMouseEnter={() => {
                    if (activeMenu !== null && activeMenu !== menu) {
                      setActiveMenu(menu);
                      setFocusedItemIndex(-1);
                    }
                  }}
                  onKeyDown={(e) => {
                    const idx = MENU_KEYS.indexOf(menu);
                    if (e.key === 'ArrowRight' && !isOpen) {
                      e.preventDefault();
                      triggerRefs.current[MENU_KEYS[(idx + 1) % MENU_KEYS.length]]?.focus();
                    } else if (e.key === 'ArrowLeft' && !isOpen) {
                      e.preventDefault();
                      triggerRefs.current[MENU_KEYS[(idx - 1 + MENU_KEYS.length) % MENU_KEYS.length]]?.focus();
                    } else if (e.key === 'ArrowDown' && !isOpen) {
                      e.preventDefault();
                      setActiveMenu(menu);
                      setFocusedItemIndex(0);
                    }
                  }}
                  className={`px-2 py-0.5 rounded-[2px] transition-colors cursor-pointer text-xs whitespace-nowrap ${
                    isOpen
                      ? 'bg-[var(--vscode-menu-selectionBackground,#04395e)] text-[var(--vscode-menu-selectionForeground,#ffffff)]'
                      : 'text-[var(--vscode-titleBar-activeForeground,#cccccc)] hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {menu}
                </button>

                {isOpen && (
                  <div
                    ref={dropdownRef}
                    role="menu"
                    aria-label={`${menu} menu`}
                    data-testid={`menu-dropdown-${menu.toLowerCase()}`}
                    className="absolute left-0 top-full mt-0.5 min-w-[260px] max-w-[340px] max-h-[calc(100vh-44px)] overflow-y-auto rounded-[4px] border border-[var(--vscode-menu-border,#3c3c3c)] bg-[var(--vscode-menu-background,#252526)] text-[var(--vscode-menu-foreground,#cccccc)] shadow-[var(--vscode-shadow-dialog)] py-1 text-xs z-[9999]"
                  >
                    {activeGroups.map((group, groupIdx) => (
                      <React.Fragment key={group.id}>
                        {groupIdx > 0 && (
                          <div
                            role="separator"
                            className="my-1 border-t border-[var(--vscode-menu-separatorBackground,#3c3c3c)]"
                          />
                        )}
                        {group.items.map((item) => {
                          const itemIdx = flatCounter++;
                          const isDisabled = item.command.enabled === false;
                          const isChecked = item.command.checked;
                          const isFocused = itemIdx === focusedItemIndex;

                          return (
                            <button
                              key={`${group.id}-${item.command.id}`}
                              type="button"
                              role={isChecked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
                              aria-checked={isChecked !== undefined ? isChecked : undefined}
                              aria-disabled={isDisabled || undefined}
                              disabled={isDisabled}
                              data-menu-index={itemIdx}
                              data-testid={getTestIdForCommand(menu, item.command.id)}
                              title={isDisabled ? item.command.disabledReason : item.command.title}
                              onMouseDown={(e) => e.preventDefault()}
                              onMouseEnter={() => setFocusedItemIndex(itemIdx)}
                              onClick={() => executeItem(item.command)}
                              className={`flex w-full items-center justify-between gap-4 px-2.5 py-1 text-left transition-colors ${
                                isDisabled
                                  ? 'opacity-45 cursor-not-allowed'
                                  : isFocused
                                    ? 'bg-[var(--vscode-menu-selectionBackground,#04395e)] text-[var(--vscode-menu-selectionForeground,#ffffff)]'
                                    : 'hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-[var(--vscode-menu-selectionForeground,#ffffff)]'
                              }`}
                            >
                              <span className="flex items-center gap-2 min-w-0">
                                <span className="w-4 shrink-0 flex items-center justify-center">
                                  {isChecked === true ? (
                                    <Codicon name="check" className="text-[12px]" />
                                  ) : item.command.iconName ? (
                                    <Codicon name={item.command.iconName} className="text-[12px] opacity-80" />
                                  ) : null}
                                </span>
                                <span className="truncate">{item.label}</span>
                              </span>
                              {item.shortcutDisplay && (
                                <span className="text-[10px] opacity-65 font-mono shrink-0">
                                  {item.shortcutDisplay}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </React.Fragment>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        {/* Narrow-Screen Compact Menu (accesses all 8 menus without clipping) */}
        <div className="flex md:hidden relative">
          <button
            type="button"
            data-testid="mobile-menu-trigger"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setIsMobileMenuOpen((prev) => !prev);
              setMobileSubmenu(null);
            }}
            aria-label="Application Menu"
            aria-haspopup="menu"
            aria-expanded={isMobileMenuOpen}
            className="p-1 rounded-[2px] text-[var(--vscode-titleBar-activeForeground,#cccccc)] hover:bg-white/10 hover:text-white transition-colors"
          >
            <Codicon name="menu" className="text-sm" />
          </button>

          {isMobileMenuOpen && (
            <div
              role="menu"
              data-testid="mobile-menu-dropdown"
              className="fixed left-2 top-[38px] w-[min(280px,calc(100vw-16px))] rounded-[4px] border border-[var(--vscode-menu-border,#3c3c3c)] bg-[var(--vscode-menu-background,#252526)] text-[var(--vscode-menu-foreground,#cccccc)] shadow-[var(--vscode-shadow-dialog)] py-1 text-xs z-[9999] max-h-[calc(100vh-52px)] overflow-y-auto"
            >
              {!mobileSubmenu ? (
                <>
                  <div className="px-3 py-1 font-semibold opacity-60 uppercase text-[10px] tracking-wider border-b border-[var(--vscode-menu-separatorBackground,#333333)]">
                    Menus
                  </div>
                  {MENU_KEYS.map((menu) => (
                    <button
                      key={menu}
                      type="button"
                      role="menuitem"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setMobileSubmenu(menu)}
                      className="flex w-full items-center justify-between px-3 py-1.5 hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-white transition-colors"
                    >
                      <span>{menu}</span>
                      <Codicon name="chevron-right" className="text-xs opacity-70" />
                    </button>
                  ))}
                  <div
                    role="separator"
                    className="my-1 border-t border-[var(--vscode-menu-separatorBackground,#3c3c3c)]"
                  />
                  <button
                    type="button"
                    role="menuitem"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      closeMenus();
                      onOpenCommandPalette();
                    }}
                    className="flex w-full items-center justify-between px-3 py-1.5 hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-white transition-colors"
                  >
                    <span>Command Palette...</span>
                    <span className="text-[10px] opacity-60 font-mono">
                      {normalizeShortcutDisplay('Ctrl/Cmd+Shift+P', isMac)}
                    </span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => setMobileSubmenu(null)}
                    className="flex w-full items-center gap-1.5 px-2.5 py-1.5 font-semibold border-b border-[var(--vscode-menu-separatorBackground,#333333)] hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-white"
                  >
                    <Codicon name="chevron-left" className="text-xs" />
                    <span>{mobileSubmenu}</span>
                  </button>
                  {mobileGroups.map((group, groupIdx) => (
                    <React.Fragment key={group.id}>
                      {groupIdx > 0 && (
                        <div
                          role="separator"
                          className="my-1 border-t border-[var(--vscode-menu-separatorBackground,#3c3c3c)]"
                        />
                      )}
                      {group.items.map((item) => {
                        const isDisabled = item.command.enabled === false;
                        return (
                          <button
                            key={`${group.id}-${item.command.id}`}
                            type="button"
                            role={item.command.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
                            aria-checked={item.command.checked !== undefined ? item.command.checked : undefined}
                            disabled={isDisabled}
                            title={isDisabled ? item.command.disabledReason : item.command.title}
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => executeItem(item.command)}
                            className={`flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left ${
                              isDisabled
                                ? 'opacity-45 cursor-not-allowed'
                                : 'hover:bg-[var(--vscode-menu-selectionBackground,#04395e)] hover:text-white'
                            }`}
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <span className="w-3.5 shrink-0 flex items-center justify-center">
                                {item.command.checked === true ? (
                                  <Codicon name="check" className="text-[11px]" />
                                ) : item.command.iconName ? (
                                  <Codicon name={item.command.iconName} className="text-[11px] opacity-80" />
                                ) : null}
                              </span>
                              <span className="truncate">{item.label}</span>
                            </span>
                            {item.shortcutDisplay && (
                              <span className="text-[10px] opacity-60 font-mono shrink-0">
                                {item.shortcutDisplay}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </React.Fragment>
                  ))}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Center: Command Center */}
      <div
        onClick={onOpenQuickOpen}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpenQuickOpen();
          }
        }}
        className="flex items-center justify-between px-2 sm:px-3 h-[22px] min-w-0 max-w-[460px] flex-1 mx-1.5 sm:mx-2 rounded-[4px] border border-[var(--vscode-commandCenter-border,rgba(255,255,255,0.12))] bg-[var(--vscode-commandCenter-background,rgba(255,255,255,0.05))] hover:bg-[var(--vscode-commandCenter-activeBackground,rgba(255,255,255,0.08))] text-xs text-[var(--vscode-commandCenter-foreground,#cccccc)] transition-all cursor-pointer select-none"
        title={`Quick Open / Search Files (${normalizeShortcutDisplay('Ctrl/Cmd+P', isMac)})`}
        aria-label="Quick Open / Command Search"
      >
        <div className="flex items-center gap-1.5 truncate">
          <Codicon name="search" className="text-xs opacity-60 shrink-0" />
          <span className="truncate text-[11px] font-sans">
            {projectName} - Search files
          </span>
        </div>
        <kbd className="hidden sm:inline-block px-1 py-0.2 text-[9px] text-neutral-400 font-mono rounded bg-white/5 border border-white/10 shrink-0">
          {normalizeShortcutDisplay('Ctrl/Cmd+P', isMac)}
        </kbd>
      </div>

      {/* Right: Controls, WebContainer Status & Layout Toggles */}
      <div className="flex items-center gap-1 shrink-0">
        {webcontainerState.isSupported && (
          <div className="hidden sm:flex items-center gap-1.5 px-2 py-0.5 text-[11px] text-[#cccccc]">
            {webcontainerState.serverUrl ? (
              <>
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                <span className="text-emerald-400 font-mono text-[11px]">
                  {webcontainerState.serverPort ? `:${webcontainerState.serverPort}` : 'Online'}
                </span>
              </>
            ) : webcontainerState.startupStage === 'booting' || webcontainerState.startupStage === 'installing' ? (
              <>
                <Loader2 className="h-2.5 w-2.5 animate-spin text-cyan-400" />
                <span className="text-cyan-400 text-[11px]">Syncing</span>
              </>
            ) : (
              <>
                <span className="h-1.5 w-1.5 rounded-full bg-neutral-400" />
                <span className="text-neutral-400 text-[11px]">WebContainer</span>
              </>
            )}
          </div>
        )}

        {onCloudSync && (
          <Tooltip
            label={
              cloudRevision !== null && cloudRevision !== undefined
                ? `Save to Cloud (Rev ${cloudRevision})`
                : 'Save to Cloud'
            }
            side="bottom"
          >
            <button
              type="button"
              onClick={onCloudSync}
              disabled={isCloudSyncing}
              aria-label="Save to Cloud"
              className="p-1 rounded-[2px] text-[var(--vscode-titleBar-activeForeground,#cccccc)] hover:bg-white/10 hover:text-white transition-colors"
            >
              {isCloudSyncing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#0078d4]" />
              ) : (
                <Cloud className="h-3.5 w-3.5" />
              )}
            </button>
          </Tooltip>
        )}

        {onOpenExportShare && (
          <Tooltip label="Export & Share Project" side="bottom">
            <button
              type="button"
              onClick={onOpenExportShare}
              aria-label="Export and Share Project"
              data-testid="workbench-export-share-btn"
              className="flex items-center gap-1 px-1.5 py-0.5 rounded-[2px] border border-[var(--vscode-commandCenter-border,rgba(255,255,255,0.12))] bg-white/[0.04] text-[11px] text-[var(--vscode-titleBar-activeForeground,#cccccc)] hover:bg-white/10 hover:text-white transition-colors shrink-0"
            >
              <Codicon name="share" className="text-[12px]" />
              <span className="hidden lg:inline">Share</span>
            </button>
          </Tooltip>
        )}

        {onOpenShareBadge && (
          <Tooltip label="Open in GB Coder Link & README Badge" side="bottom">
            <button
              type="button"
              onClick={onOpenShareBadge}
              aria-label="Open in GB Coder Badge & Link"
              data-testid="workbench-open-in-gbcoder-btn"
              className="flex items-center gap-1 px-1.5 py-0.5 rounded-[2px] border border-[var(--vscode-commandCenter-border,rgba(255,255,255,0.12))] bg-white/[0.04] text-[11px] text-[var(--vscode-titleBar-activeForeground,#cccccc)] hover:bg-white/10 hover:text-white transition-colors shrink-0"
            >
              <Codicon name="github" className="text-[12px]" />
              <span className="hidden lg:inline">Badge</span>
            </button>
          </Tooltip>
        )}

        {/* Layout Panel Toggles */}
        <div className="flex items-center border border-[var(--vscode-commandCenter-border,rgba(255,255,255,0.1))] rounded-[3px] bg-white/[0.03] p-0.5">
          <Tooltip label={`Toggle Primary Side Bar (${normalizeShortcutDisplay('Ctrl/Cmd+B', isMac)})`} side="bottom">
            <button
              type="button"
              onClick={onTogglePrimarySidebar}
              aria-label="Toggle Primary Side Bar"
              aria-pressed={layoutState.primarySidebar.visible}
              className={`p-1 rounded-[2px] transition-colors ${
                layoutState.primarySidebar.visible
                  ? 'text-white bg-white/10'
                  : 'text-[var(--vscode-titleBar-activeForeground,#cccccc)] hover:text-white hover:bg-white/5'
              }`}
            >
              <Codicon name="layout-sidebar-left" className="text-sm" />
            </button>
          </Tooltip>

          <Tooltip label={`Toggle Panel (${normalizeShortcutDisplay('Ctrl/Cmd+J', isMac)})`} side="bottom">
            <button
              type="button"
              onClick={onToggleBottomPanel}
              aria-label="Toggle Panel"
              aria-pressed={layoutState.bottomPanel.visible}
              className={`p-1 rounded-[2px] transition-colors ${
                layoutState.bottomPanel.visible
                  ? 'text-white bg-white/10'
                  : 'text-[var(--vscode-tab-inactiveForeground,#999999)] hover:text-white hover:bg-white/5'
              }`}
            >
              <Codicon name="layout-panel" className="text-sm" />
            </button>
          </Tooltip>

          <Tooltip label="Toggle Secondary Side Bar" side="bottom">
            <button
              type="button"
              onClick={onToggleSecondarySidebar}
              aria-label="Toggle Secondary Side Bar"
              aria-pressed={layoutState.secondarySidebar.visible}
              className={`p-1 rounded-[2px] transition-colors ${
                layoutState.secondarySidebar.visible
                  ? 'text-white bg-white/10'
                  : 'text-[var(--vscode-tab-inactiveForeground,#999999)] hover:text-white hover:bg-white/5'
              }`}
            >
              <Codicon name="layout-sidebar-right" className="text-sm" />
            </button>
          </Tooltip>

          {onOpenCustomizeLayout && (
            <Tooltip label="Customize Layout..." side="bottom">
              <button
                type="button"
                onClick={onOpenCustomizeLayout}
                aria-label="Customize Layout"
                className="p-1 rounded-[2px] text-[var(--vscode-titleBar-activeForeground,#cccccc)] hover:bg-white/10 transition-colors"
              >
                <Codicon name="layout" className="text-sm" />
              </button>
            </Tooltip>
          )}
        </div>

        <ThemeToggleButton compact={true} showLabel={false} testId="workbench-theme-toggle" />
        <UserAccountMenu compact={true} />
      </div>
    </header>
  );
};
