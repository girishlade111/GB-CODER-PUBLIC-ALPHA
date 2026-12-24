import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Activity, Square, X } from 'lucide-react';
import type { ResourceSnapshot } from '../../services/runtime/runtimeScheduler';

export interface WorkspaceResourceProjectItem {
  id: string;
  name: string;
  runtimeType: string;
  runtimeState: 'idle' | 'starting' | 'running' | 'stopped' | 'error' | 'unsupported';
  lastActivityAt: number | null;
  openFileCount: number | null;
  dirtyCount: number;
  estimatedMemoryMb: number | null;
  isActive: boolean;
}

export interface WorkspaceResourcePanelProps {
  isOpen: boolean;
  onClose: () => void;
  projects: WorkspaceResourceProjectItem[];
  schedulerSnapshot: ResourceSnapshot;
  maxOpenProjects: number;
  onStopRuntime?: (projectId: string) => void;
  onCloseProject: (projectId: string) => void;
  onSelectProject: (projectId: string) => void;
}

function formatTime(epoch: number | null): string {
  if (!epoch || !Number.isFinite(epoch)) return 'Unavailable';
  try {
    return new Date(epoch).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return 'Unavailable';
  }
}

/**
 * On-demand Workspace Resource Panel (Phase 07B / Issue #167).
 *
 * Clearly labels scheduler memory figures as tier estimates, and reports
 * "Unavailable" wherever per-project memory cannot be reliably measured.
 * Never fabricates resource statistics.
 */
export const WorkspaceResourcePanel: React.FC<WorkspaceResourcePanelProps> = ({
  isOpen,
  onClose,
  projects,
  schedulerSnapshot,
  maxOpenProjects,
  onStopRuntime,
  onCloseProject,
  onSelectProject,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const content = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="workspace-resource-panel-title"
      data-testid="workspace-resource-panel"
      className="fixed inset-0 z-[100000] flex items-center justify-center bg-black/65 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-[6px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-menu-background,#252526)] text-xs text-[var(--vscode-editor-foreground,#e5e5e5)] shadow-2xl">
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-4">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-[var(--vscode-button-background,#0078d4)]" />
            <h2 id="workspace-resource-panel-title" className="text-xs font-semibold">
              Workspace Resource Monitor
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close resource monitor"
            data-testid="resource-panel-close-btn"
            className="rounded-[2px] p-1 text-[var(--vscode-tab-inactiveForeground,#999999)] hover:bg-white/10 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-4">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-[var(--vscode-tab-inactiveForeground,#888888)]">
                Open Projects
              </div>
              <div className="mt-1 text-sm font-semibold tabular-nums">
                {projects.length} / {maxOpenProjects}
              </div>
            </div>
            <div className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-[var(--vscode-tab-inactiveForeground,#888888)]">
                Active Runtimes
              </div>
              <div className="mt-1 text-sm font-semibold tabular-nums">
                {schedulerSnapshot.activeCount}
              </div>
            </div>
            <div className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-[var(--vscode-tab-inactiveForeground,#888888)]">
                Est. Runtime Memory
              </div>
              <div className="mt-1 text-sm font-semibold tabular-nums">
                {schedulerSnapshot.activeCount > 0 || schedulerSnapshot.idleCount > 0
                  ? `~${schedulerSnapshot.estimatedTotalMemoryMb} MB est.`
                  : '0 MB est.'}
              </div>
            </div>
            <div className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-[var(--vscode-tab-inactiveForeground,#888888)]">
                Device Memory
              </div>
              <div className="mt-1 text-sm font-semibold tabular-nums">
                {schedulerSnapshot.deviceMemoryGb !== null
                  ? `${schedulerSnapshot.deviceMemoryGb} GB (reported)`
                  : 'Unavailable'}
              </div>
            </div>
          </div>

          {schedulerSnapshot.warnings.length > 0 && (
            <div className="rounded-[4px] border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-[11px] text-amber-200">
              {schedulerSnapshot.warnings.map((w, idx) => (
                <div key={idx}>{w}</div>
              ))}
            </div>
          )}

          <div className="space-y-2">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--vscode-tab-inactiveForeground,#999999)]">
              Open Projects (memory values are scheduler tier estimates, never exact heap measurements)
            </div>
            {projects.length === 0 ? (
              <div className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-3 text-[11px] text-[var(--vscode-tab-inactiveForeground,#999999)]">
                No open workspace projects.
              </div>
            ) : (
              projects.map((proj) => (
                <div
                  key={proj.id}
                  data-testid={`resource-project-row-${proj.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-3 py-2.5"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectProject(proj.id);
                          onClose();
                        }}
                        className="truncate text-left font-medium hover:underline"
                      >
                        {proj.name}
                      </button>
                      {proj.isActive && (
                        <span className="rounded-[2px] border border-[var(--vscode-focusBorder,#0078d4)] px-1 text-[10px]">
                          Active
                        </span>
                      )}
                      {proj.dirtyCount > 0 && (
                        <span className="rounded-[2px] border border-amber-500/50 px-1 text-[10px] text-amber-200">
                          {proj.dirtyCount} unsaved
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] text-[var(--vscode-tab-inactiveForeground,#aaaaaa)]">
                      <span>Runtime: {proj.runtimeType}</span>
                      <span>State: {proj.runtimeState}</span>
                      <span>Open files: {proj.openFileCount !== null ? proj.openFileCount : 'Unavailable'}</span>
                      <span>Last activity: {formatTime(proj.lastActivityAt)}</span>
                      <span>
                        Memory:{' '}
                        {proj.estimatedMemoryMb !== null
                          ? `~${proj.estimatedMemoryMb} MB (Estimate)`
                          : 'Unavailable'}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {onStopRuntime && (proj.runtimeState === 'running' || proj.runtimeState === 'starting') && (
                      <button
                        type="button"
                        onClick={() => onStopRuntime(proj.id)}
                        className="flex items-center gap-1 rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] px-2 py-1 text-[11px] hover:bg-white/10"
                      >
                        <Square className="h-3 w-3" />
                        <span>Stop</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onCloseProject(proj.id);
                      }}
                      data-testid={`resource-close-project-${proj.id}`}
                      className="rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] px-2 py-1 text-[11px] hover:bg-white/10"
                    >
                      Close Tab
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};

export default WorkspaceResourcePanel;
