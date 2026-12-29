import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import Codicon from './ui/Codicon';
import {
  type CommandDefinition,
  type CommandUsageStats,
  fuzzyMatchText,
  loadCommandUsageStats,
  matchAndRankCommands,
  normalizeShortcutDisplay,
  recordCommandUsage,
} from '../services/workbench/commandRegistry';
import { detectIsMac } from '../constants/keyboardShortcuts';

export interface PaletteAction {
  id: string;
  title: string;
  section: string;
  icon?: React.ReactNode;
  shortcut?: string;
  keywords?: string[];
  aliases?: string[];
  disabled?: boolean;
  disabledReason?: string;
  checked?: boolean;
  perform: () => void | Promise<void>;
}

export interface PaletteSymbolItem {
  id: string;
  name: string;
  detail?: string;
  kind?: 'function' | 'class' | 'method' | 'variable' | 'interface' | 'type' | 'heading' | 'property';
  path: string;
  line: number;
  column?: number;
}

export type CommandPaletteInitialMode = 'commands' | 'files' | 'line' | 'symbol' | 'workspaceSymbol';

export interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  actions?: PaletteAction[];
  /** Unified authoritative command registry definitions. Takes precedence over `actions` if both provided. */
  commands?: readonly CommandDefinition[];
  onExecuteCommand?: (commandId: string) => void | Promise<void>;
  files?: Array<{ path: string; content?: string }>;
  activeFilePath?: string | null;
  activeFileContent?: string | null;
  onSelectFile?: (path: string) => void;
  onGoToLine?: (line: number, column: number) => void;
  onSelectSymbol?: (symbol: PaletteSymbolItem) => void;
  getEditorSymbols?: () => PaletteSymbolItem[];
  initialMode?: CommandPaletteInitialMode;
  recentFiles?: string[];
  quickInputPosition?: 'top' | 'center';
  /** When true (disposable guest session), suppresses reading/writing recents to localStorage. */
  isGuestSession?: boolean;
  onRestoreFocus?: () => void;
}

interface PaletteDisplayItem {
  id: string;
  title: string;
  titleIndices?: number[];
  subtitle?: string;
  category?: string;
  section: string;
  icon: React.ReactNode;
  shortcut?: string;
  checked?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  onSelect: () => void;
}

const MODE_PREFIX: Record<CommandPaletteInitialMode, string> = {
  commands: '>',
  files: '',
  line: ':',
  symbol: '@',
  workspaceSymbol: '#',
};

const SYMBOL_ICON: Record<NonNullable<PaletteSymbolItem['kind']>, string> = {
  function: 'symbol-method',
  method: 'symbol-method',
  class: 'symbol-class',
  interface: 'symbol-interface',
  type: 'symbol-type-parameter',
  variable: 'symbol-variable',
  heading: 'symbol-key',
  property: 'symbol-property',
};

function parseSymbolsFromContent(path: string, content: string, maxItems = 120): PaletteSymbolItem[] {
  const results: PaletteSymbolItem[] = [];
  if (!content) return results;
  const lines = content.split(/\r?\n/);
  const ext = path.split('.').pop()?.toLowerCase() ?? '';

  for (let i = 0; i < lines.length && results.length < maxItems; i++) {
    const line = lines[i];
    const lineNum = i + 1;

    if (ext === 'md' || ext === 'mdx') {
      const m = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
      if (m) {
        results.push({
          id: `${path}:${lineNum}:${m[2]}`,
          name: m[2],
          detail: `H${m[1].length}`,
          kind: 'heading',
          path,
          line: lineNum,
          column: 1,
        });
      }
      continue;
    }

    if (ext === 'css' || ext === 'scss' || ext === 'less') {
      const m = /^\s*([.#@][A-Za-z0-9_-]+(?:\s*,\s*[.#@]?[A-Za-z0-9_-]+)*)\s*\{/.exec(line);
      if (m) {
        results.push({
          id: `${path}:${lineNum}:${m[1]}`,
          name: m[1].trim(),
          kind: 'property',
          path,
          line: lineNum,
          column: 1,
        });
      }
      continue;
    }

    if (ext === 'html' || ext === 'htm') {
      const m = /id=["']([^"']+)["']/.exec(line);
      if (m) {
        results.push({
          id: `${path}:${lineNum}:#${m[1]}`,
          name: `#${m[1]}`,
          detail: 'HTML id',
          kind: 'property',
          path,
          line: lineNum,
          column: (m.index ?? 0) + 1,
        });
      }
      continue;
    }

    if (ext === 'py') {
      const fnMatch = /^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(line);
      if (fnMatch) {
        results.push({
          id: `${path}:${lineNum}:${fnMatch[1]}`,
          name: fnMatch[1],
          kind: 'function',
          path,
          line: lineNum,
          column: (fnMatch.index ?? 0) + 1,
        });
        continue;
      }
      const clsMatch = /^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line);
      if (clsMatch) {
        results.push({
          id: `${path}:${lineNum}:${clsMatch[1]}`,
          name: clsMatch[1],
          kind: 'class',
          path,
          line: lineNum,
          column: (clsMatch.index ?? 0) + 1,
        });
      }
      continue;
    }

    // JS / TS / JSX / TSX / general C-like declarations
    const fnMatch = /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)/.exec(line);
    if (fnMatch) {
      results.push({
        id: `${path}:${lineNum}:${fnMatch[1]}`,
        name: fnMatch[1],
        kind: 'function',
        path,
        line: lineNum,
        column: (fnMatch.index ?? 0) + 1,
      });
      continue;
    }
    const clsMatch = /^\s*(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(line);
    if (clsMatch) {
      results.push({
        id: `${path}:${lineNum}:${clsMatch[1]}`,
        name: clsMatch[1],
        kind: 'class',
        path,
        line: lineNum,
        column: (clsMatch.index ?? 0) + 1,
      });
      continue;
    }
    const ifaceMatch = /^\s*(?:export\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(line);
    if (ifaceMatch) {
      results.push({
        id: `${path}:${lineNum}:${ifaceMatch[1]}`,
        name: ifaceMatch[1],
        kind: 'interface',
        path,
        line: lineNum,
        column: (ifaceMatch.index ?? 0) + 1,
      });
      continue;
    }
    const typeMatch = /^\s*(?:export\s+)?type\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=/.exec(line);
    if (typeMatch) {
      results.push({
        id: `${path}:${lineNum}:${typeMatch[1]}`,
        name: typeMatch[1],
        kind: 'type',
        path,
        line: lineNum,
        column: (typeMatch.index ?? 0) + 1,
      });
      continue;
    }
    const arrowMatch = /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\(|function\b|React\.memo|React\.forwardRef)/.exec(line);
    if (arrowMatch) {
      results.push({
        id: `${path}:${lineNum}:${arrowMatch[1]}`,
        name: arrowMatch[1],
        kind: 'function',
        path,
        line: lineNum,
        column: (arrowMatch.index ?? 0) + 1,
      });
    }
  }
  return results;
}

function HighlightedText({ text, indices }: { text: string; indices?: number[] }) {
  if (!indices || indices.length === 0) return <>{text}</>;
  const hitSet = new Set(indices);
  const parts: React.ReactNode[] = [];
  let i = 0;
  while (i < text.length) {
    const isHit = hitSet.has(i);
    let j = i + 1;
    while (j < text.length && hitSet.has(j) === isHit) j++;
    const slice = text.slice(i, j);
    parts.push(
      isHit ? (
        <mark key={i} className="bg-transparent font-semibold text-[var(--vscode-textLink-activeForeground,#3794ff)] underline decoration-transparent">
          {slice}
        </mark>
      ) : (
        <React.Fragment key={i}>{slice}</React.Fragment>
      ),
    );
    i = j;
  }
  return <>{parts}</>;
}

const CommandPalette: React.FC<CommandPaletteProps> = ({
  isOpen,
  onClose,
  actions = [],
  commands,
  onExecuteCommand,
  files = [],
  activeFilePath = null,
  activeFileContent = null,
  onSelectFile,
  onGoToLine,
  onSelectSymbol,
  getEditorSymbols,
  initialMode = 'commands',
  recentFiles: propRecentFiles,
  quickInputPosition = 'top',
  isGuestSession = false,
  onRestoreFocus,
}) => {
  const isMac = useMemo(() => detectIsMac(), []);
  const [query, setQuery] = useState(MODE_PREFIX[initialMode]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const executedActionRef = useRef(false);

  // Synchronously reset state during render when opened or mode changed
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  const [prevInitialMode, setPrevInitialMode] = useState(initialMode);

  if (isOpen !== prevIsOpen || initialMode !== prevInitialMode) {
    setPrevIsOpen(isOpen);
    setPrevInitialMode(initialMode);
    if (isOpen) {
      setQuery(MODE_PREFIX[initialMode]);
      setSelectedIndex(0);
    }
  }

  const [usageStats, setUsageStats] = useState<CommandUsageStats>(() =>
    loadCommandUsageStats(isGuestSession),
  );

  const [recentFilePaths, setRecentFilePaths] = useState<string[]>(() => {
    if (isGuestSession) return [];
    try {
      const stored = localStorage.getItem('gbcoder_recent_files');
      return stored ? JSON.parse(stored) : [];
    } catch {
      return [];
    }
  });

  // Normalize commands list from either `commands` or legacy `actions`
  const normalizedCommands = useMemo<CommandDefinition[]>(() => {
    if (commands && commands.length > 0) return [...commands];
    return actions.map((a) => ({
      id: a.id,
      title: a.title,
      category: a.section || 'Commands',
      aliases: a.aliases,
      keywords: a.keywords,
      shortcut: a.shortcut,
      checked: a.checked,
      enabled: !a.disabled,
      disabledReason: a.disabledReason,
      perform: a.perform,
    }));
  }, [commands, actions]);

  // Capture focus on open and focus input
  useEffect(() => {
    if (!isOpen) return;
    executedActionRef.current = false;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      active !== document.body &&
      active !== document.documentElement &&
      !active.closest('[data-testid="command-palette-modal"]')
    ) {
      lastFocusedRef.current = active;
    } else {
      lastFocusedRef.current = null;
    }

    const timer = setTimeout(() => {
      inputRef.current?.focus();
      const len = MODE_PREFIX[initialMode].length;
      if (len > 0) {
        inputRef.current?.setSelectionRange(len, len);
      }
    }, 20);
    return () => clearTimeout(timer);
  }, [isOpen, initialMode]);

  const dismissPalette = useCallback(() => {
    onClose();
    if (!executedActionRef.current) {
      const prev = lastFocusedRef.current;
      lastFocusedRef.current = null;
      requestAnimationFrame(() => {
        if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
        if (prev && prev.isConnected && prev !== document.body && prev !== document.documentElement) {
          prev.focus();
          return;
        }
        onRestoreFocus?.();
      });
    }
  }, [onClose, onRestoreFocus]);

  // Parse active mode from query prefix
  const mode = useMemo<'commands' | 'files' | 'line' | 'symbol' | 'workspaceSymbol'>(() => {
    if (query.startsWith('>')) return 'commands';
    if (query.startsWith(':')) return 'line';
    if (query.startsWith('@')) return 'symbol';
    if (query.startsWith('#')) return 'workspaceSymbol';
    return 'files';
  }, [query]);

  const cleanQuery = mode === 'files' ? query.trim() : query.slice(1).trim();

  // Icon map for legacy actions
  const legacyIconMap = useMemo(() => {
    const map = new Map<string, React.ReactNode>();
    for (const a of actions) {
      if (a.icon) map.set(a.id, a.icon);
    }
    return map;
  }, [actions]);

  const runCommand = useCallback(
    (cmd: CommandDefinition) => {
      if (cmd.enabled === false) return;
      executedActionRef.current = true;
      setUsageStats((prev) => recordCommandUsage(cmd.id, prev, isGuestSession));
      onClose();
      if (onExecuteCommand) {
        void onExecuteCommand(cmd.id);
      } else {
        void cmd.perform();
      }
    },
    [isGuestSession, onClose, onExecuteCommand],
  );

  const selectFile = useCallback(
    (path: string) => {
      executedActionRef.current = true;
      const combinedRecent = propRecentFiles ?? recentFilePaths;
      if (!isGuestSession) {
        const next = [path, ...combinedRecent.filter((p) => p !== path)].slice(0, 15);
        setRecentFilePaths(next);
        try {
          localStorage.setItem('gbcoder_recent_files', JSON.stringify(next));
        } catch {
          // Ignore
        }
      }
      onSelectFile?.(path);
      onClose();
    },
    [isGuestSession, onClose, onSelectFile, propRecentFiles, recentFilePaths],
  );

  const displayItems = useMemo<PaletteDisplayItem[]>(() => {
    // 1. Commands Mode (">")
    if (mode === 'commands') {
      const scored = matchAndRankCommands(normalizedCommands, cleanQuery, usageStats);
      const recentSet = new Set(cleanQuery ? [] : usageStats.recent);

      return scored.map(({ command, titleIndices }) => {
        const isRecent = !cleanQuery && recentSet.has(command.id);
        const iconNode =
          legacyIconMap.get(command.id) ?? (
            <Codicon
              name={command.iconName || (command.checked ? 'check' : 'terminal')}
              className="text-[14px] opacity-80"
            />
          );
        return {
          id: command.id,
          title: command.title,
          titleIndices,
          category: command.category,
          section: isRecent ? 'recently used' : command.category || 'commands',
          icon: iconNode,
          shortcut: normalizeShortcutDisplay(command.shortcut, isMac),
          checked: command.checked,
          disabled: command.enabled === false,
          disabledReason: command.disabledReason,
          onSelect: () => runCommand(command),
        };
      });
    }

    // 2. Go to Line/Column Mode (":")
    if (mode === 'line') {
      const match = /^(\d*)(?::(\d*))?$/.exec(cleanQuery);
      const totalLines = activeFileContent ? activeFileContent.split(/\r?\n/).length : null;
      const parsedLine = match && match[1] ? Math.max(1, parseInt(match[1], 10)) : null;
      const parsedCol = match && match[2] ? Math.max(1, parseInt(match[2], 10)) : 1;

      if (!activeFilePath) {
        return [
          {
            id: 'line-no-file',
            title: 'No active file open',
            section: 'go to line',
            icon: <Codicon name="info" className="text-[14px]" />,
            disabled: true,
            disabledReason: 'Open a file first',
            onSelect: () => {},
          },
        ];
      }

      if (!parsedLine) {
        return [
          {
            id: 'line-hint',
            title: totalLines
              ? `Type a line number between 1 and ${totalLines} (append :column optionally)`
              : 'Type a line number (e.g. 42 or 42:8)',
            subtitle: activeFilePath,
            section: 'go to line',
            icon: <Codicon name="list-ordered" className="text-[14px]" />,
            disabled: true,
            onSelect: () => {},
          },
        ];
      }

      const clampedLine = totalLines ? Math.min(parsedLine, totalLines) : parsedLine;
      return [
        {
          id: `goto-line-${clampedLine}-${parsedCol}`,
          title: `Go to line ${clampedLine}, column ${parsedCol}`,
          subtitle: activeFilePath,
          section: 'go to line',
          icon: <Codicon name="arrow-right" className="text-[14px]" />,
          onSelect: () => {
            executedActionRef.current = true;
            onGoToLine?.(clampedLine, parsedCol);
            onClose();
          },
        },
      ];
    }

    // 3. Go to Symbol in Editor Mode ("@")
    if (mode === 'symbol') {
      const symbols =
        getEditorSymbols?.() ??
        (activeFilePath && activeFileContent
          ? parseSymbolsFromContent(activeFilePath, activeFileContent)
          : []);

      const filtered = symbols
        .map((s) => ({ symbol: s, match: fuzzyMatchText(cleanQuery, s.name) }))
        .filter((x) => !cleanQuery || x.match.matched)
        .sort((a, b) => b.match.score - a.match.score || a.symbol.line - b.symbol.line);

      return filtered.map(({ symbol, match }) => ({
        id: symbol.id,
        title: symbol.name,
        titleIndices: match.indices,
        subtitle: `line ${symbol.line}${symbol.detail ? ` (${symbol.detail})` : ''}`,
        section: 'symbols in editor',
        icon: <Codicon name={SYMBOL_ICON[symbol.kind ?? 'variable']} className="text-[14px] opacity-85" />,
        onSelect: () => {
          executedActionRef.current = true;
          if (onSelectSymbol) {
            onSelectSymbol(symbol);
          } else {
            onGoToLine?.(symbol.line, symbol.column ?? 1);
          }
          onClose();
        },
      }));
    }

    // 4. Go to Symbol in Workspace Mode ("#")
    if (mode === 'workspaceSymbol') {
      const allSymbols: PaletteSymbolItem[] = [];
      for (const f of files) {
        if (!f.content) continue;
        const found = parseSymbolsFromContent(f.path, f.content, 40);
        allSymbols.push(...found);
        if (allSymbols.length >= 250) break;
      }

      const filtered = allSymbols
        .map((s) => ({ symbol: s, match: fuzzyMatchText(cleanQuery, s.name) }))
        .filter((x) => !cleanQuery || x.match.matched)
        .sort((a, b) => b.match.score - a.match.score)
        .slice(0, 80);

      return filtered.map(({ symbol, match }) => ({
        id: `ws-${symbol.id}`,
        title: symbol.name,
        titleIndices: match.indices,
        subtitle: `${symbol.path}:${symbol.line}`,
        section: 'workspace symbols',
        icon: <Codicon name={SYMBOL_ICON[symbol.kind ?? 'variable']} className="text-[14px] opacity-85" />,
        onSelect: () => {
          executedActionRef.current = true;
          if (onSelectSymbol) {
            onSelectSymbol(symbol);
          } else {
            onSelectFile?.(symbol.path);
          }
          onClose();
        },
      }));
    }

    // 5. Files / Quick Open Mode
    const combinedRecent = propRecentFiles ?? recentFilePaths;

    if (!cleanQuery) {
      const defaultQuickActions: PaletteDisplayItem[] = [
        {
          id: 'quickopen.showCommands',
          title: 'Show and Run Commands',
          subtitle: 'type >',
          section: 'quick actions',
          icon: <Codicon name="terminal" className="text-[14px] opacity-85" />,
          shortcut: normalizeShortcutDisplay('Ctrl/Cmd+Shift+P', isMac),
          onSelect: () => setQuery('>'),
        },
        {
          id: 'quickopen.gotoLine',
          title: 'Go to Line/Column',
          subtitle: 'type :',
          section: 'quick actions',
          icon: <Codicon name="list-ordered" className="text-[14px] opacity-85" />,
          shortcut: normalizeShortcutDisplay('Ctrl/Cmd+G', isMac),
          onSelect: () => setQuery(':'),
        },
        {
          id: 'quickopen.gotoSymbol',
          title: 'Go to Symbol in Editor',
          subtitle: 'type @',
          section: 'quick actions',
          icon: <Codicon name="symbol-method" className="text-[14px] opacity-85" />,
          shortcut: normalizeShortcutDisplay('Ctrl/Cmd+Shift+O', isMac),
          onSelect: () => setQuery('@'),
        },
        {
          id: 'quickopen.workspaceSymbol',
          title: 'Go to Symbol in Workspace',
          subtitle: 'type #',
          section: 'quick actions',
          icon: <Codicon name="symbol-class" className="text-[14px] opacity-85" />,
          shortcut: normalizeShortcutDisplay('Ctrl/Cmd+T', isMac),
          onSelect: () => setQuery('#'),
        },
      ];

      const recentFileItems = combinedRecent
        .filter((p) => files.some((f) => f.path === p))
        .slice(0, 8)
        .map((p): PaletteDisplayItem => {
          const parts = p.split('/');
          const fileName = parts.pop() || p;
          const dirPath = parts.join('/');
          return {
            id: `file-${p}`,
            title: fileName,
            subtitle: dirPath || undefined,
            section: 'recently opened',
            icon: <Codicon name="file" className="text-[14px] opacity-80" />,
            onSelect: () => selectFile(p),
          };
        });

      const recentSet = new Set(recentFileItems.map((r) => r.id));
      const remainingFiles = files
        .filter((f) => !recentSet.has(`file-${f.path}`))
        .slice(0, 30)
        .map((f): PaletteDisplayItem => {
          const parts = f.path.split('/');
          const fileName = parts.pop() || f.path;
          const dirPath = parts.join('/');
          return {
            id: `file-${f.path}`,
            title: fileName,
            subtitle: dirPath || undefined,
            section: 'workspace files',
            icon: <Codicon name="file-code" className="text-[14px] opacity-80" />,
            onSelect: () => selectFile(f.path),
          };
        });

      return [...defaultQuickActions, ...recentFileItems, ...remainingFiles];
    }

    // Check inline "file:line" syntax
    const lineRefMatch = /^([^:]+):(\d+)(?::(\d+))?$/.exec(cleanQuery);
    const fileQuery = lineRefMatch ? lineRefMatch[1].trim() : cleanQuery;
    const fileLine = lineRefMatch ? parseInt(lineRefMatch[2], 10) : null;
    const fileCol = lineRefMatch && lineRefMatch[3] ? parseInt(lineRefMatch[3], 10) : 1;

    const matched = files
      .map((f) => {
        const parts = f.path.split('/');
        const fileName = parts[parts.length - 1] || f.path;
        const nameMatch = fuzzyMatchText(fileQuery, fileName);
        const pathMatch = fuzzyMatchText(fileQuery, f.path);
        const score = Math.max(
          nameMatch.matched ? nameMatch.score * 1.15 : 0,
          pathMatch.matched ? pathMatch.score : 0,
        );
        return { f, fileName, parts, nameMatch, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.f.path.localeCompare(b.f.path));

    return matched.map(({ f, fileName, parts, nameMatch }) => {
      const dirPath = parts.slice(0, -1).join('/');
      return {
        id: `file-${f.path}`,
        title: fileName,
        titleIndices: nameMatch.matched ? nameMatch.indices : undefined,
        subtitle: fileLine
          ? `${dirPath ? `${dirPath} ` : ''}(line ${fileLine})`
          : dirPath || undefined,
        section: 'files',
        icon: <Codicon name="file-code" className="text-[14px] opacity-80" />,
        onSelect: () => {
          executedActionRef.current = true;
          selectFile(f.path);
          if (fileLine && onGoToLine) {
            setTimeout(() => onGoToLine(fileLine, fileCol), 80);
          }
        },
      };
    });
  }, [
    mode,
    cleanQuery,
    normalizedCommands,
    usageStats,
    legacyIconMap,
    isMac,
    runCommand,
    activeFileContent,
    activeFilePath,
    onGoToLine,
    onClose,
    getEditorSymbols,
    onSelectSymbol,
    files,
    propRecentFiles,
    recentFilePaths,
    selectFile,
    onSelectFile,
  ]);

  // Clamp selected index
  useEffect(() => {
    if (selectedIndex >= displayItems.length) {
      setSelectedIndex(Math.max(0, displayItems.length - 1));
    }
  }, [displayItems.length, selectedIndex]);

  // Scroll active item into view
  useEffect(() => {
    if (isOpen && listRef.current) {
      const selectedEl = listRef.current.querySelector('[data-selected="true"]');
      if (selectedEl) {
        selectedEl.scrollIntoView({ block: 'nearest' });
      }
    }
  }, [selectedIndex, isOpen]);

  // Keyboard navigation when palette is open
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        dismissPalette();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) =>
          displayItems.length === 0 ? 0 : Math.min(displayItems.length - 1, prev + 1),
        );
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) => Math.max(0, prev - 1));
      } else if (e.key === 'Home') {
        e.preventDefault();
        setSelectedIndex(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        setSelectedIndex(Math.max(0, displayItems.length - 1));
      } else if (e.key === 'PageDown') {
        e.preventDefault();
        setSelectedIndex((prev) =>
          displayItems.length === 0 ? 0 : Math.min(displayItems.length - 1, prev + 8),
        );
      } else if (e.key === 'PageUp') {
        e.preventDefault();
        setSelectedIndex((prev) => Math.max(0, prev - 8));
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isOpen, dismissPalette, displayItems.length]);

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const item = displayItems[selectedIndex];
      if (item && !item.disabled) {
        item.onSelect();
      }
    }
  };

  if (!isOpen) return null;

  // Group items preserving rank order for first appearance of each section
  const grouped: Array<[string, PaletteDisplayItem[]]> = [];
  const groupIndex = new Map<string, number>();
  for (const item of displayItems) {
    const idx = groupIndex.get(item.section);
    if (idx === undefined) {
      groupIndex.set(item.section, grouped.length);
      grouped.push([item.section, [item]]);
    } else {
      grouped[idx][1].push(item);
    }
  }

  let flatIndex = 0;
  const activeOptionId = displayItems[selectedIndex]
    ? `palette-opt-${displayItems[selectedIndex].id.replace(/[^a-zA-Z0-9_-]/g, '_')}`
    : undefined;

  const placeholderText =
    mode === 'commands'
      ? 'Type a command to run...'
      : mode === 'line'
        ? 'Go to line[:column] in active file'
        : mode === 'symbol'
          ? 'Go to symbol in active editor...'
          : mode === 'workspaceSymbol'
            ? 'Go to symbol across workspace...'
            : 'Search files (> commands, : line, @ symbol, # workspace symbol)';

  const content = (
    <div
      className={`fixed inset-0 z-[99999] flex justify-center bg-black/40 select-none ${
        quickInputPosition === 'center' ? 'items-center pb-[12vh]' : 'items-start pt-2 sm:pt-6'
      }`}
      onClick={dismissPalette}
      role="dialog"
      aria-modal="true"
      aria-label="Quick Open and Command Palette"
      data-testid="command-palette-modal"
    >
      <div
        className="w-[640px] max-w-[95vw] shadow-[var(--vscode-shadow-dialog)] rounded-[6px] overflow-hidden border border-[var(--vscode-menu-border)] bg-[var(--vscode-menu-background)] text-[var(--vscode-menu-foreground)] font-sans"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mode pills + Input */}
        <div className="p-2 border-b border-[var(--vscode-sideBar-border)] bg-[var(--vscode-editor-background)] space-y-1.5">
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-listbox"
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            aria-label="Command palette search"
            data-testid="command-palette-input"
            className="w-full bg-[var(--vscode-input-background)] border border-[var(--vscode-input-border)] focus:border-[var(--vscode-focusBorder)] rounded-[3px] px-2.5 py-1.5 text-[13px] text-[var(--vscode-input-foreground)] placeholder-[var(--vscode-input-placeholderForeground)] outline-none font-sans"
            placeholder={placeholderText}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleInputKeyDown}
          />
          <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-[10px] text-[var(--vscode-tab-inactiveForeground)]">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: 'commands', label: '> Commands' },
                  { id: 'files', label: 'Files' },
                  { id: 'line', label: ': Line' },
                  { id: 'symbol', label: '@ Symbol' },
                  { id: 'workspaceSymbol', label: '# Workspace' },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => {
                    setQuery(MODE_PREFIX[pill.id]);
                    setSelectedIndex(0);
                    inputRef.current?.focus();
                  }}
                  className={`rounded-[2px] px-1.5 py-0.5 transition-colors ${
                    mode === pill.id
                      ? 'bg-[var(--vscode-list-activeSelectionBackground)] text-[var(--vscode-list-activeSelectionForeground)]'
                      : 'hover:bg-[var(--vscode-list-hoverBackground)]'
                  }`}
                >
                  {pill.label}
                </button>
              ))}
            </div>
            <span className="hidden sm:inline opacity-75">
              Enter to run, Esc to close
            </span>
          </div>
        </div>

        {/* Results List */}
        <div
          id="command-palette-listbox"
          ref={listRef}
          role="listbox"
          aria-label="Palette results"
          className="max-h-[55vh] overflow-y-auto py-1 font-sans"
        >
          {grouped.map(([section, items]) => (
            <div key={section} className="mb-1">
              <div className="flex items-center justify-between px-3 py-0.5 text-[10px] uppercase tracking-wider text-[var(--vscode-tab-inactiveForeground)]">
                <span className="font-semibold">{section}</span>
              </div>
              {items.map((item) => {
                const currentIndex = flatIndex++;
                const isSelected = currentIndex === selectedIndex;
                const optionId = `palette-opt-${item.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

                return (
                  <div
                    key={item.id}
                    id={optionId}
                    data-selected={isSelected}
                    data-command-id={item.id}
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={item.disabled || undefined}
                    className={`flex items-center justify-between px-2.5 py-1.5 mx-1 rounded-[3px] text-[12px] transition-colors ${
                      item.disabled
                        ? 'opacity-55 cursor-not-allowed'
                        : 'cursor-pointer'
                    } ${
                      isSelected
                        ? 'bg-[var(--vscode-list-activeSelectionBackground)] text-[var(--vscode-list-activeSelectionForeground)]'
                        : 'text-[var(--vscode-menu-foreground)] hover:bg-[var(--vscode-list-hoverBackground)]'
                    }`}
                    onClick={() => {
                      if (!item.disabled) item.onSelect();
                    }}
                    onMouseEnter={() => setSelectedIndex(currentIndex)}
                  >
                    <div className="flex items-center gap-2 truncate min-w-0">
                      <span className="shrink-0 flex items-center justify-center w-4">
                        {item.checked ? (
                          <Codicon name="check" className="text-[13px]" />
                        ) : (
                          item.icon
                        )}
                      </span>
                      <span className="truncate">
                        <HighlightedText text={item.title} indices={item.titleIndices} />
                      </span>
                      {item.subtitle && (
                        <span
                          className={`truncate text-[11px] ml-1 ${
                            isSelected ? 'opacity-80' : 'text-[var(--vscode-tab-inactiveForeground)]'
                          }`}
                        >
                          {item.subtitle}
                        </span>
                      )}
                      {item.disabled && item.disabledReason && (
                        <span className="truncate text-[10px] ml-1 italic opacity-80">
                          ({item.disabledReason})
                        </span>
                      )}
                    </div>

                    {item.shortcut && (
                      <kbd
                        className={`text-[10px] shrink-0 ml-3 font-mono px-1.5 py-0.5 rounded-[2px] border ${
                          isSelected
                            ? 'border-white/25 bg-white/10 text-[var(--vscode-list-activeSelectionForeground)]'
                            : 'border-[var(--vscode-sideBar-border)] bg-[var(--vscode-editor-background)] text-[var(--vscode-tab-inactiveForeground)]'
                        }`}
                      >
                        {item.shortcut}
                      </kbd>
                    )}
                  </div>
                );
              })}
            </div>
          ))}

          {displayItems.length === 0 && (
            <div className="px-4 py-8 text-center text-xs text-[var(--vscode-tab-inactiveForeground)] font-sans">
              No matching{' '}
              {mode === 'commands'
                ? 'commands'
                : mode === 'symbol' || mode === 'workspaceSymbol'
                  ? 'symbols'
                  : 'files'}{' '}
              found for &quot;{cleanQuery}&quot;
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};

export default CommandPalette;
