import React, { useState, useSyncExternalStore } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  FileCode,
  Loader2,
  RefreshCw,
  ScrollText,
  Settings,
  ShieldAlert,
  WifiOff,
  XCircle,
} from 'lucide-react';
import {
  dependencySyncCoordinator,
  type DependencySyncState,
  type DependencyTargetSyncRecord,
} from '../../services/runtime/dependencySyncCoordinator';

export interface DependencySyncStatusCardProps {
  projectId?: string | null;
  compact?: boolean;
  onSyncNow?: (targetId?: string, opts?: { approveTrust?: boolean; confirmReinit?: boolean }) => void;
  onCancel?: (targetId?: string) => void;
  onOpenManifest?: (manifestPath: string) => void;
  onOpenSettings?: () => void;
  testId?: string;
}

const STATE_LABEL: Record<DependencySyncState, string> = {
  idle: 'Idle',
  'changes-detected': 'Changes Detected',
  validating: 'Validating',
  'awaiting-approval': 'Awaiting Approval',
  queued: 'Queued',
  synchronizing: 'Synchronizing',
  'up-to-date': 'Up To Date',
  failed: 'Failed',
  cancelled: 'Cancelled',
  offline: 'Offline',
  unsupported: 'Unsupported',
};

function stateBadgeClass(state: DependencySyncState): string {
  switch (state) {
    case 'up-to-date':
      return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400';
    case 'synchronizing':
    case 'queued':
    case 'validating':
      return 'border-sky-500/40 bg-sky-500/10 text-sky-400';
    case 'changes-detected':
    case 'awaiting-approval':
    case 'offline':
      return 'border-amber-500/40 bg-amber-500/10 text-amber-400';
    case 'failed':
      return 'border-red-500/40 bg-red-500/10 text-red-400';
    case 'unsupported':
    case 'cancelled':
    case 'idle':
    default:
      return 'border-[var(--vscode-widget-border)] bg-[var(--vscode-editor-background)] text-[var(--vscode-descriptionForeground)]';
  }
}

function StateIcon({ state }: { state: DependencySyncState }) {
  switch (state) {
    case 'up-to-date':
      return <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden />;
    case 'synchronizing':
    case 'validating':
      return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden />;
    case 'queued':
    case 'changes-detected':
      return <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden />;
    case 'awaiting-approval':
      return <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden />;
    case 'offline':
      return <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden />;
    case 'failed':
      return <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />;
    case 'cancelled':
      return <XCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />;
    case 'unsupported':
      return <Ban className="h-3.5 w-3.5 shrink-0" aria-hidden />;
    default:
      return <RefreshCw className="h-3.5 w-3.5 shrink-0" aria-hidden />;
  }
}

function formatTimestamp(ts: number | null): string {
  if (!ts) return 'Never';
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 5) return 'Just now';
  if (sec < 60) return `${sec}s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function primaryManifestFor(rec: DependencyTargetSyncRecord): string | null {
  const fromSnap = rec.observedSnapshot?.manifestPaths?.[0] ?? rec.installedSnapshot?.manifestPaths?.[0];
  if (fromSnap) return fromSnap;
  if (rec.ecosystem === 'python') {
    return rec.workspaceRoot ? `${rec.workspaceRoot}/requirements.txt` : 'requirements.txt';
  }
  if (rec.ecosystem === 'node') {
    return rec.workspaceRoot ? `${rec.workspaceRoot}/package.json` : 'package.json';
  }
  return null;
}

export const DependencySyncStatusCard: React.FC<DependencySyncStatusCardProps> = ({
  projectId,
  compact = false,
  onSyncNow,
  onCancel,
  onOpenManifest,
  onOpenSettings,
  testId = 'dependency-sync-status-card',
}) => {
  const snapshot = useSyncExternalStore(
    dependencySyncCoordinator.subscribe,
    dependencySyncCoordinator.getSnapshot,
    dependencySyncCoordinator.getSnapshot,
  );
  const [expandedLogsFor, setExpandedLogsFor] = useState<string | null>(null);
  const [expandedChangesFor, setExpandedChangesFor] = useState<string | null>(null);

  const targets = projectId
    ? snapshot.targets.filter((t) => t.projectId === projectId)
    : snapshot.targets;

  if (targets.length === 0) {
    return (
      <section
        className={`rounded border border-[var(--vscode-widget-border)] bg-[var(--vscode-sideBar-background)] ${
          compact ? 'p-2' : 'p-2.5'
        } text-[11px]`}
        data-testid={testId}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <RefreshCw className="h-3.5 w-3.5 shrink-0 text-[var(--vscode-descriptionForeground)]" aria-hidden />
            <span className="font-semibold text-[var(--vscode-foreground)]">Dependency Sync</span>
            <span className="rounded border border-[var(--vscode-widget-border)] px-1.5 py-0.5 text-[10px] text-[var(--vscode-descriptionForeground)]">
              Idle
            </span>
          </div>
          <div className="flex items-center gap-1">
            {onSyncNow && (
              <button
                type="button"
                onClick={() => onSyncNow()}
                data-testid="dep-sync-now-btn"
                className="rounded border border-[var(--vscode-widget-border)] bg-[var(--vscode-button-secondaryBackground)] px-2 py-0.5 text-[10px] font-medium text-[var(--vscode-button-secondaryForeground)] hover:bg-[var(--vscode-button-secondaryHoverBackground)] cursor-pointer"
              >
                Sync Now
              </button>
            )}
            {onOpenSettings && (
              <button
                type="button"
                onClick={onOpenSettings}
                title="Manage dependency sync settings"
                aria-label="Manage dependency sync settings"
                className="rounded border border-[var(--vscode-widget-border)] p-1 text-[var(--vscode-descriptionForeground)] hover:bg-[var(--vscode-list-hoverBackground)] cursor-pointer"
              >
                <Settings className="h-3 w-3" aria-hidden />
              </button>
            )}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      className={`rounded border border-[var(--vscode-widget-border)] bg-[var(--vscode-sideBar-background)] ${
        compact ? 'p-2 space-y-2' : 'p-2.5 space-y-2.5'
      } text-[11px]`}
      data-testid={testId}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-semibold text-[var(--vscode-foreground)]">Dependency Sync</span>
          <span className="text-[10px] text-[var(--vscode-descriptionForeground)]">
            ({targets.length} {targets.length === 1 ? 'scope' : 'scopes'})
          </span>
        </div>
        <div className="flex items-center gap-1">
          {onSyncNow && (
            <button
              type="button"
              onClick={() => onSyncNow()}
              data-testid="dep-sync-all-btn"
              className="rounded border border-[var(--vscode-widget-border)] bg-[var(--vscode-button-secondaryBackground)] px-2 py-0.5 text-[10px] font-medium text-[var(--vscode-button-secondaryForeground)] hover:bg-[var(--vscode-button-secondaryHoverBackground)] cursor-pointer"
            >
              Sync All
            </button>
          )}
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              title="Manage dependency sync settings"
              aria-label="Manage dependency sync settings"
              data-testid="dep-sync-settings-btn"
              className="rounded border border-[var(--vscode-widget-border)] p-1 text-[var(--vscode-descriptionForeground)] hover:bg-[var(--vscode-list-hoverBackground)] cursor-pointer"
            >
              <Settings className="h-3 w-3" aria-hidden />
            </button>
          )}
        </div>
      </div>

      <div className="space-y-2">
        {targets.map((rec) => {
          const isBusy =
            rec.state === 'synchronizing' ||
            rec.state === 'queued' ||
            rec.state === 'validating';
          const canCancel = isBusy || rec.state === 'changes-detected';
          const changeCount = rec.diff?.allChanges.length ?? 0;
          const manifestPath = primaryManifestFor(rec);
          const showLogs = expandedLogsFor === rec.key;
          const showChanges = expandedChangesFor === rec.key;

          return (
            <div
              key={rec.key}
              className="rounded border border-[var(--vscode-widget-border)] bg-[var(--vscode-editor-background)] p-2 space-y-1.5"
              data-testid={`dep-sync-target-${rec.targetId}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  <span
                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${stateBadgeClass(rec.state)}`}
                    data-testid={`dep-sync-state-${rec.targetId}`}
                  >
                    <StateIcon state={rec.state} />
                    {STATE_LABEL[rec.state]}
                  </span>
                  <span className="truncate font-mono text-[10px] text-[var(--vscode-foreground)]">
                    /{rec.workspaceRoot || ''}
                  </span>
                  <span className="rounded border border-[var(--vscode-widget-border)] px-1 py-0.5 text-[9.5px] uppercase text-[var(--vscode-descriptionForeground)]">
                    {rec.packageManager}
                  </span>
                </div>
                <span className="text-[10px] text-[var(--vscode-descriptionForeground)]">
                  Synced: {formatTimestamp(rec.lastInstalledAt)}
                </span>
              </div>

              {rec.progressStage && (
                <p className="text-[10px] text-[var(--vscode-descriptionForeground)] break-words">
                  {rec.progressStage}
                </p>
              )}

              {rec.waitingReason && (
                <p className="text-[10px] text-amber-400 break-words">
                  {rec.waitingReason}
                </p>
              )}

              {rec.error && (
                <p
                  className="text-[10px] text-red-400 break-words"
                  data-testid={`dep-sync-error-${rec.targetId}`}
                >
                  {rec.error}
                </p>
              )}

              {rec.diff && changeCount > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-[10px] text-[var(--vscode-descriptionForeground)]">
                  {rec.diff.added.length > 0 && (
                    <span className="text-emerald-400">+{rec.diff.added.length} added</span>
                  )}
                  {rec.diff.changed.length > 0 && (
                    <span className="text-sky-400">~{rec.diff.changed.length} changed</span>
                  )}
                  {rec.diff.removed.length > 0 && (
                    <span className="text-amber-400">-{rec.diff.removed.length} removed</span>
                  )}
                </div>
              )}

              {rec.rejectedPythonPackages.length > 0 && (
                <p className="text-[10px] text-amber-400 break-words">
                  Unsupported Python packages: {rec.rejectedPythonPackages.map((r) => r.name).join(', ')}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                {rec.state === 'awaiting-approval' && onSyncNow && (
                  <button
                    type="button"
                    onClick={() =>
                      onSyncNow(rec.targetId, {
                        approveTrust: true,
                        confirmReinit: Boolean(rec.approval?.reinitRequired),
                      })
                    }
                    data-testid={`dep-sync-approve-${rec.targetId}`}
                    className="rounded border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300 hover:bg-amber-500/25 cursor-pointer"
                  >
                    {rec.approval?.reinitRequired ? 'Confirm Reset & Sync' : 'Approve & Sync'}
                  </button>
                )}

                {onSyncNow && rec.state !== 'awaiting-approval' && (
                  <button
                    type="button"
                    onClick={() => onSyncNow(rec.targetId)}
                    disabled={isBusy}
                    data-testid={`dep-sync-now-${rec.targetId}`}
                    className="rounded border border-[var(--vscode-widget-border)] bg-[var(--vscode-button-secondaryBackground)] px-2 py-0.5 text-[10px] font-medium text-[var(--vscode-button-secondaryForeground)] hover:bg-[var(--vscode-button-secondaryHoverBackground)] disabled:opacity-50 cursor-pointer"
                  >
                    {rec.state === 'failed' || rec.state === 'offline' ? 'Retry' : 'Sync Now'}
                  </button>
                )}

                {canCancel && onCancel && (
                  <button
                    type="button"
                    onClick={() => onCancel(rec.targetId)}
                    data-testid={`dep-sync-cancel-${rec.targetId}`}
                    className="rounded border border-[var(--vscode-widget-border)] px-2 py-0.5 text-[10px] text-[var(--vscode-foreground)] hover:bg-[var(--vscode-list-hoverBackground)] cursor-pointer"
                  >
                    Cancel
                  </button>
                )}

                {changeCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setExpandedChangesFor(showChanges ? null : rec.key)}
                    aria-expanded={showChanges}
                    className="rounded border border-[var(--vscode-widget-border)] px-2 py-0.5 text-[10px] text-[var(--vscode-foreground)] hover:bg-[var(--vscode-list-hoverBackground)] cursor-pointer"
                  >
                    {showChanges ? 'Hide Changes' : 'Review Changes'}
                  </button>
                )}

                {rec.logs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setExpandedLogsFor(showLogs ? null : rec.key)}
                    aria-expanded={showLogs}
                    className="inline-flex items-center gap-1 rounded border border-[var(--vscode-widget-border)] px-2 py-0.5 text-[10px] text-[var(--vscode-foreground)] hover:bg-[var(--vscode-list-hoverBackground)] cursor-pointer"
                  >
                    <ScrollText className="h-3 w-3" aria-hidden />
                    Logs
                  </button>
                )}

                {manifestPath && onOpenManifest && (
                  <button
                    type="button"
                    onClick={() => onOpenManifest(manifestPath)}
                    className="inline-flex items-center gap-1 rounded border border-[var(--vscode-widget-border)] px-2 py-0.5 text-[10px] text-[var(--vscode-foreground)] hover:bg-[var(--vscode-list-hoverBackground)] cursor-pointer"
                  >
                    <FileCode className="h-3 w-3" aria-hidden />
                    Manifest
                  </button>
                )}
              </div>

              {showChanges && rec.diff && (
                <div className="max-h-36 overflow-y-auto rounded border border-[var(--vscode-widget-border)] bg-[var(--vscode-sideBar-background)] p-1.5 font-mono text-[10px] space-y-0.5">
                  {rec.diff.allChanges.map((item, idx) => (
                    <div key={`${item.group}:${item.name}:${idx}`} className="flex flex-wrap justify-between gap-1">
                      <span
                        className={
                          item.kind === 'added'
                            ? 'text-emerald-400'
                            : item.kind === 'removed'
                              ? 'text-amber-400'
                              : 'text-sky-400'
                        }
                      >
                        {item.kind === 'added' ? '+' : item.kind === 'removed' ? '-' : '~'} {item.name} ({item.group})
                      </span>
                      <span className="text-[var(--vscode-descriptionForeground)]">
                        {item.kind === 'changed'
                          ? `${item.previousSpec ?? ''} -> ${item.nextSpec ?? ''}`
                          : item.nextSpec ?? item.previousSpec ?? ''}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {showLogs && rec.logs.length > 0 && (
                <pre className="max-h-40 overflow-y-auto rounded border border-[var(--vscode-widget-border)] bg-[var(--vscode-sideBar-background)] p-1.5 font-mono text-[10px] whitespace-pre-wrap break-words text-[var(--vscode-foreground)]">
                  {rec.logs.slice(-40).join('\n')}
                </pre>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
};

export default DependencySyncStatusCard;
