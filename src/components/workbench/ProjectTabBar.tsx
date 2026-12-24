import React, { useEffect, useRef, useState } from 'react';
import { Activity, FolderOpen, KeyRound, Plus, X, XCircle } from 'lucide-react';
import Codicon from '../ui/Codicon';

export interface OpenProjectTabItem {
  id: string;
  name: string;
  dirtyCount: number;
  runtimeStatus?: 'idle' | 'starting' | 'running' | 'stopped' | 'error' | 'unsupported';
}

export interface ProjectTabBarProps {
  openProjects: OpenProjectTabItem[];
  activeProjectId: string | null;
  availableProjects: Array<{ id: string; name: string }>;
  maxOpenProjects: number;
  onSelectProject: (projectId: string) => void;
  onCloseProject: (projectId: string) => void;
  onOpenExistingProject: (projectId: string) => void;
  onOpenDashboard?: () => void;
  onOpenResourcePanel?: () => void;
  onOpenEnvCredentials?: () => void;
  onCloseAllProjects?: () => void;
}

const RUNTIME_STATUS_META: Record<
  NonNullable<OpenProjectTabItem['runtimeStatus']>,
  { label: string; dotClass: string }
> = {
  running: { label: 'Runtime running', dotClass: 'bg-emerald-400' },
  starting: { label: 'Runtime starting', dotClass: 'bg-amber-400 animate-pulse' },
  stopped: { label: 'Runtime stopped (will restart on demand)', dotClass: 'bg-neutral-500' },
  error: { label: 'Runtime error', dotClass: 'bg-red-400' },
  unsupported: { label: 'Static preview only (runtime unavailable)', dotClass: 'bg-neutral-600' },
  idle: { label: 'Runtime idle', dotClass: 'bg-neutral-500' },
};

export const ProjectTabBar: React.FC<ProjectTabBarProps> = ({
  openProjects,
  activeProjectId,
  availableProjects,
  maxOpenProjects,
  onSelectProject,
  onCloseProject,
  onOpenExistingProject,
  onOpenDashboard,
  onOpenResourcePanel,
  onOpenEnvCredentials,
  onCloseAllProjects,
}) => {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [query, setQuery] = useState('');
  const pickerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!pickerOpen) return;
    const handleOutside = (event: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) {
        setPickerOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [pickerOpen]);

  const atLimit = openProjects.length >= maxOpenProjects;
  const nearLimit = openProjects.length >= Math.max(2, maxOpenProjects - 1);
  const openIdSet = new Set(openProjects.map((p) => p.id));

  const filteredProjects = availableProjects.filter((p) => {
    if (!query.trim()) return true;
    return p.name.toLowerCase().includes(query.trim().toLowerCase());
  });

  if (openProjects.length === 0) return null;

  return (
    <div
      className="flex h-[30px] shrink-0 items-center justify-between gap-1 border-b border-[var(--vscode-panel-border,#2b2b2b)] bg-[var(--vscode-editorGroupHeader-tabsBackground,#181818)] px-1.5 text-[11px] select-none z-20 font-sans"
      data-testid="project-tab-bar"
      aria-label="Open projects"
    >
      <div
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto scrollbar-none"
        role="tablist"
        aria-label="Workspace project tabs"
      >
        {openProjects.map((proj) => {
          const isActive = proj.id === activeProjectId;
          const statusMeta = RUNTIME_STATUS_META[proj.runtimeStatus ?? 'idle'];
          return (
            <div
              key={proj.id}
              role="tab"
              aria-selected={isActive}
              tabIndex={0}
              data-testid={`project-tab-${proj.id}`}
              data-active={isActive ? 'true' : 'false'}
              data-project-name={proj.name}
              onClick={() => onSelectProject(proj.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectProject(proj.id);
                }
              }}
              className={`group flex h-[24px] max-w-[190px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[3px] border px-2 transition-colors ${
                isActive
                  ? 'border-[var(--vscode-focusBorder,#0078d4)] bg-[var(--vscode-editor-background,#1f1f1f)] text-[var(--vscode-editor-foreground,#ffffff)] font-medium'
                  : 'border-transparent bg-transparent text-[var(--vscode-tab-inactiveForeground,#999999)] hover:border-[var(--vscode-panel-border,#2b2b2b)] hover:bg-white/5 hover:text-[var(--vscode-editor-foreground,#e5e5e5)]'
              }`}
              title={`${proj.name}${proj.dirtyCount > 0 ? ` (${proj.dirtyCount} unsaved)` : ''} : ${statusMeta.label}`}
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusMeta.dotClass}`}
                aria-hidden="true"
                title={statusMeta.label}
              />
              <Codicon name="project" className="shrink-0 text-[11px] opacity-80" />
              <span className="truncate">{proj.name}</span>
              {proj.dirtyCount > 0 && (
                <span
                  className="ml-0.5 flex h-2 w-2 shrink-0 rounded-full bg-amber-400"
                  data-testid={`project-tab-dirty-${proj.id}`}
                  aria-label={`${proj.dirtyCount} unsaved changes`}
                  title={`${proj.dirtyCount} unsaved file(s)`}
                />
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseProject(proj.id);
                }}
                aria-label={`Close project ${proj.name}`}
                data-testid={`project-tab-close-${proj.id}`}
                className="ml-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] text-[var(--vscode-tab-inactiveForeground,#999999)] opacity-75 hover:bg-white/10 hover:text-[var(--vscode-editor-foreground,#ffffff)] hover:opacity-100"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}

        <div className="relative shrink-0" ref={pickerRef}>
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setPickerOpen((prev) => !prev);
            }}
            data-testid="project-tab-add-btn"
            aria-label="Open another project"
            aria-expanded={pickerOpen}
            className="flex h-[24px] w-[24px] items-center justify-center rounded-[3px] border border-transparent text-[var(--vscode-tab-inactiveForeground,#999999)] hover:border-[var(--vscode-panel-border,#2b2b2b)] hover:bg-white/10 hover:text-[var(--vscode-editor-foreground,#ffffff)]"
            title={
              atLimit
                ? `Open project limit reached (${openProjects.length}/${maxOpenProjects}). Switch or close a tab.`
                : 'Open existing project in a new tab'
            }
          >
            <Plus className="h-3.5 w-3.5" />
          </button>

          {pickerOpen && (
            <div
              className="absolute left-0 top-full mt-1 w-64 rounded-[4px] border border-[var(--vscode-menu-border,#3c3c3c)] bg-[var(--vscode-menu-background,#252526)] p-2 text-xs text-[var(--vscode-menu-foreground,#cccccc)] shadow-2xl z-50"
              data-testid="project-tab-picker"
              role="dialog"
              aria-label="Open project in workspace"
            >
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter saved projects..."
                autoFocus
                className="mb-1.5 w-full rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1f1f1f)] px-2 py-1 text-[11px] text-[var(--vscode-input-foreground,#ffffff)] focus:border-[var(--vscode-focusBorder,#0078d4)] focus:outline-none"
                data-testid="project-tab-picker-search"
              />
              {atLimit && (
                <div className="mb-1.5 rounded-[2px] border border-amber-500/40 bg-amber-950/50 px-2 py-1 text-[10px] text-amber-200">
                  Limit reached ({openProjects.length}/{maxOpenProjects}). Close a tab before opening another new project.
                </div>
              )}
              <div className="max-h-48 overflow-y-auto space-y-0.5">
                {filteredProjects.length === 0 ? (
                  <div className="px-2 py-2 text-[11px] text-[var(--vscode-tab-inactiveForeground,#999999)]">
                    No matching projects found.
                  </div>
                ) : (
                  filteredProjects.map((item) => {
                    const alreadyOpen = openIdSet.has(item.id);
                    const disabled = !alreadyOpen && atLimit;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          setPickerOpen(false);
                          if (alreadyOpen) {
                            onSelectProject(item.id);
                          } else {
                            onOpenExistingProject(item.id);
                          }
                        }}
                        data-testid={`project-picker-item-${item.id}`}
                        className={`flex w-full items-center justify-between gap-2 rounded-[2px] px-2 py-1 text-left text-[11px] transition-colors ${
                          disabled
                            ? 'cursor-not-allowed opacity-45'
                            : 'hover:bg-[var(--vscode-list-hoverBackground,#2a2d2e)] hover:text-white'
                        }`}
                      >
                        <span className="truncate">{item.name}</span>
                        <span className="shrink-0 text-[10px] opacity-65">
                          {alreadyOpen ? 'Open' : 'Open tab'}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
              {onOpenDashboard && (
                <button
                  type="button"
                  onClick={() => {
                    setPickerOpen(false);
                    onOpenDashboard();
                  }}
                  className="mt-1.5 flex w-full items-center gap-1.5 rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] px-2 py-1 text-[11px] hover:bg-white/10"
                >
                  <FolderOpen className="h-3 w-3" />
                  <span>Open Project Dashboard</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        {onOpenEnvCredentials && (
          <button
            type="button"
            onClick={onOpenEnvCredentials}
            data-testid="project-env-creds-btn"
            aria-label="Project environment variables and credentials"
            title="Project Settings: Environment Variables & Credentials"
            className="flex h-[22px] w-[22px] items-center justify-center rounded-[2px] text-[var(--vscode-tab-inactiveForeground,#888888)] hover:bg-white/10 hover:text-white"
          >
            <KeyRound className="h-3 w-3" />
          </button>
        )}
        {onCloseAllProjects && openProjects.length > 1 && (
          <button
            type="button"
            onClick={onCloseAllProjects}
            data-testid="project-close-all-btn"
            aria-label="Close all project tabs"
            title="Close All Open Project Tabs"
            className="flex h-[22px] w-[22px] items-center justify-center rounded-[2px] text-[var(--vscode-tab-inactiveForeground,#888888)] hover:bg-white/10 hover:text-white"
          >
            <XCircle className="h-3 w-3" />
          </button>
        )}
        {onOpenResourcePanel ? (
        <button
          type="button"
          onClick={onOpenResourcePanel}
          className={`flex shrink-0 items-center gap-1 rounded-[2px] px-1.5 py-0.5 text-[10px] tabular-nums hover:bg-white/10 ${
            atLimit
              ? 'text-amber-300'
              : nearLimit
                ? 'text-amber-200/80'
                : 'text-[var(--vscode-tab-inactiveForeground,#888888)] hover:text-white'
          }`}
          data-testid="project-tab-limit"
          title="Open Workspace Resource Monitor"
          aria-label={`Open workspace resource monitor (${openProjects.length} of ${maxOpenProjects} projects)`}
        >
          <Activity className="h-3 w-3" />
          <span>
            {openProjects.length}/{maxOpenProjects} projects
          </span>
        </button>
      ) : (
        <div
          className={`flex shrink-0 items-center gap-1.5 px-1.5 text-[10px] tabular-nums ${
            atLimit
              ? 'text-amber-300'
              : nearLimit
                ? 'text-amber-200/80'
                : 'text-[var(--vscode-tab-inactiveForeground,#888888)]'
          }`}
          data-testid="project-tab-limit"
          title="Open project tabs out of configured workspace limit"
        >
          <span>
            {openProjects.length}/{maxOpenProjects} projects
          </span>
        </div>
      )}
      </div>
    </div>
  );
};

export default ProjectTabBar;
