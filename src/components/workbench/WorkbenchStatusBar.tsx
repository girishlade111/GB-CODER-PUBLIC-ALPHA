import React from 'react';
import Codicon from '../ui/Codicon';
import { LayoutPresetId } from '../../services/workbench/workbenchTypes';

import type { RuntimeStatusSummary } from '../../services/runtime/ideRuntimeBridge';

interface WorkbenchStatusBarProps {
  isTerminalOpen: boolean;
  onToggleTerminal: () => void;
  onOpenProblems: () => void;
  onOpenRuntimes?: () => void;
  runtimeSummary?: RuntimeStatusSummary;
  diagnostics: { errorCount: number; warningCount: number };
  activeLanguage?: string | null;
  cursor?: { line: number; column: number };
  dirtyCount?: number;
  currentPreset?: LayoutPresetId;
  webcontainerState: {
    startupStage: string;
    serverPort: number | null;
    serverUrl?: string | null;
    runtimeError?: { message: string } | null;
  };
}

const LANGUAGE_LABELS: Record<string, string> = {
  html: 'HTML',
  css: 'CSS',
  scss: 'SCSS',
  less: 'Less',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  json: 'JSON',
  python: 'Python',
  ruby: 'Ruby',
  go: 'Go',
  rust: 'Rust',
  java: 'Java',
  kotlin: 'Kotlin',
  php: 'PHP',
  csharp: 'C#',
  shell: 'Shell',
  sql: 'SQL',
  graphql: 'GraphQL',
  markdown: 'Markdown',
  yaml: 'YAML',
  ini: 'INI',
  xml: 'XML',
  dockerfile: 'Dockerfile',
  makefile: 'Makefile',
  plaintext: 'Plain Text',
};

export const WorkbenchStatusBar: React.FC<WorkbenchStatusBarProps> = ({
  isTerminalOpen,
  onToggleTerminal,
  onOpenProblems,
  onOpenRuntimes,
  runtimeSummary,
  diagnostics,
  activeLanguage,
  cursor,
  dirtyCount = 0,
  currentPreset: _currentPreset = 'DEFAULT',
  webcontainerState,
}) => {
  return (
    <footer
      className="flex h-[22px] shrink-0 items-center justify-between border-t border-[#2b2b2b] bg-[#181818] text-[11px] text-[#cccccc] select-none z-10 font-sans"
      data-testid="vscode-status-bar"
    >
      {/* Left items: VS Code Remote Badge, Git branch, Problems, Terminal */}
      <div className="flex h-full items-center">
        {/* Browser-Only Runtime Badge */}
        <button
          type="button"
          onClick={onOpenRuntimes}
          data-testid="status-bar-runtimes-badge"
          className="flex h-full items-center gap-1 bg-[#0078d4] hover:bg-[#026ec1] px-2 sm:px-2.5 text-white font-medium transition-colors cursor-pointer"
          title={
            runtimeSummary && runtimeSummary.runningEngineIds.length > 0
              ? `Active browser runtimes: ${runtimeSummary.runningEngineIds.join(', ')}`
              : 'Browser-Only Runtime Manager'
          }
        >
          <Codicon name="server-process" className="text-[12px]" />
          <span className="hidden sm:inline text-[11px] font-medium tracking-tight">
            {runtimeSummary && runtimeSummary.activeSessionCount > 0
              ? `${runtimeSummary.activeSessionCount} Runtime${runtimeSummary.activeSessionCount === 1 ? '' : 's'}`
              : 'Runtimes'}
          </span>
        </button>

        {/* Source Control Branch */}
        <button
          type="button"
          className="hidden sm:flex h-full items-center gap-1 hover:bg-white/10 px-2 text-[#cccccc] transition-colors"
          title="Current Git Branch: main"
        >
          <Codicon name="source-control" className="text-[12px] text-[#999999]" />
          <span>main</span>
        </button>

        {/* Problems Diagnostics (Errors & Warnings) */}
        <button
          type="button"
          onClick={onOpenProblems}
          title={`Problems: ${diagnostics.errorCount} errors, ${diagnostics.warningCount} warnings`}
          aria-label={`Problems: ${diagnostics.errorCount} errors, ${diagnostics.warningCount} warnings`}
          className="flex h-full items-center gap-2 hover:bg-white/10 px-2 text-[#cccccc] transition-colors"
        >
          <span className="flex items-center gap-0.5">
            <Codicon name="error" className="text-[12px] text-[#f14c4c]" />
            <span className="text-[11px] text-[#cccccc]">{diagnostics.errorCount}</span>
          </span>
          <span className="flex items-center gap-0.5">
            <Codicon name="warning" className="text-[12px] text-[#cca700]" />
            <span className="text-[11px] text-[#cccccc]">{diagnostics.warningCount}</span>
          </span>
        </button>

        {/* Terminal Toggle Button */}
        <button
          type="button"
          onClick={onToggleTerminal}
          data-testid="vscode-terminal-toggle"
          aria-pressed={isTerminalOpen}
          title="Toggle Terminal Panel (Ctrl+`)"
          className="flex h-full items-center gap-1 hover:bg-white/10 px-2 text-[#cccccc] transition-colors"
        >
          <Codicon name="terminal" className="text-[12px] text-[#999999]" />
          <span>Terminal</span>
        </button>

        {/* Unsaved Files Badge */}
        {dirtyCount > 0 && (
          <span
            className="flex items-center gap-1 px-2 text-[10px] text-[#0078d4] font-medium"
            title={`${dirtyCount} unsaved files`}
          >
            <span>●</span> {dirtyCount} unsaved
          </span>
        )}
      </div>

      {/* Right items: Language, Cursor, Encoding, Indentation, WebContainer Port, Notifications */}
      <div className="flex h-full items-center">
        {/* Language Mode */}
        {activeLanguage && (
          <button
            type="button"
            data-testid="status-language"
            className="flex h-full items-center hover:bg-white/10 px-2 text-[#cccccc] transition-colors"
          >
            {LANGUAGE_LABELS[activeLanguage] ?? activeLanguage}
          </button>
        )}

        {/* Cursor Coordinates (only when an editor model is active) */}
        {activeLanguage && cursor && (
          <button
            type="button"
            data-testid="status-cursor"
            className="hidden sm:flex h-full items-center hover:bg-white/10 px-2 text-[#cccccc] transition-colors"
          >
            Ln {cursor.line}, Col {cursor.column}
          </button>
        )}

        {/* Indentation (only when an editor model is active) */}
        {activeLanguage && (
          <span
            data-testid="status-indentation"
            className="hidden md:flex h-full items-center hover:bg-white/10 px-2 text-[#999999] cursor-pointer transition-colors"
          >
            Spaces: 2
          </span>
        )}

        {/* Encoding (only when an editor model is active) */}
        {activeLanguage && (
          <span
            data-testid="status-encoding"
            className="hidden md:flex h-full items-center hover:bg-white/10 px-2 text-[#999999] cursor-pointer transition-colors"
          >
            UTF-8
          </span>
        )}

        {/* Runtime & Dev Server Status */}
        <button
          type="button"
          onClick={onOpenRuntimes}
          className="flex h-full items-center gap-1 hover:bg-white/10 px-2 text-[#cccccc] cursor-pointer transition-colors"
          title={
            runtimeSummary && runtimeSummary.conflictCount > 0
              ? `${runtimeSummary.conflictCount} filesystem sync conflict(s): click to resolve`
              : webcontainerState.startupStage === 'ready'
              ? `Dev Server running on port ${webcontainerState.serverPort || 5173}`
              : webcontainerState.startupStage === 'error'
              ? `Runtime Error: ${webcontainerState.runtimeError?.message || 'Check terminal'}`
              : runtimeSummary
              ? `Runtimes: ${runtimeSummary.label}`
              : `WebContainer: ${webcontainerState.startupStage}`
          }
          data-testid="status-bar-runtime-status"
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              runtimeSummary && runtimeSummary.conflictCount > 0
                ? 'bg-[#cca700]'
                : runtimeSummary?.hasErrors || webcontainerState.startupStage === 'error'
                ? 'bg-[#f14c4c]'
                : runtimeSummary?.hasDownloading ||
                  webcontainerState.startupStage === 'installing' ||
                  webcontainerState.startupStage === 'booting'
                ? 'bg-[#0078d4] animate-pulse'
                : (runtimeSummary && runtimeSummary.activeSessionCount > 0) ||
                  webcontainerState.startupStage === 'ready'
                ? 'bg-[#4ec9b0]'
                : 'bg-[#6e7681]'
            }`}
          />
          {runtimeSummary && runtimeSummary.conflictCount > 0
            ? runtimeSummary.label
            : webcontainerState.startupStage === 'ready'
            ? `Port ${webcontainerState.serverPort || 5173}`
            : webcontainerState.startupStage === 'installing'
            ? 'Installing...'
            : webcontainerState.startupStage === 'starting_server'
            ? 'Starting Server...'
            : webcontainerState.startupStage === 'mounting_files'
            ? 'Mounting Files...'
            : webcontainerState.startupStage === 'booting'
            ? 'Booting Runtime...'
            : webcontainerState.startupStage === 'error'
            ? 'Runtime Error'
            : runtimeSummary
            ? runtimeSummary.label
            : 'Standby'}
        </button>

        {/* Notifications Bell */}
        <button
          type="button"
          className="flex h-full items-center hover:bg-white/10 px-2 text-[#999999] hover:text-[#cccccc] transition-colors"
          title="No Notifications"
        >
          <Codicon name="bell" className="text-[12px]" />
        </button>
      </div>
    </footer>
  );
};
