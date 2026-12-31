import React from 'react';
import {
  AlertTriangle,
  ExternalLink,
  FolderGit2,
  Play,
  ShieldAlert,
  Terminal,
} from 'lucide-react';
import { VscBadge, VscButton, VscCard, VscDialog } from '../ui/vscPrimitives';
import type { ProjectCommandInfo } from '../../services/webcontainer/projectCommandDetection';
import type { LifecycleHookInspection } from '../../services/webcontainer/runtimeTrust';
import type { FrameworkRuntimeSupport } from '../../services/import/projectDetection';
import { summarizeIncompleteImport } from '../../services/import/publicGitHubImport';

export interface RepositoryTrustIdentity {
  fullName: string;
  url: string;
  ref: string;
  commitSha?: string;
  subdirectory?: string;
  isPrivate?: boolean;
  importKind?:
    | 'public-snapshot'
    | 'authenticated-snapshot'
    | 'authenticated-clone'
    | 'authenticated-pull'
    | 'archive'
    | 'local';
}

export interface RepositoryTrustDialogProps {
  isOpen: boolean;
  onClose: () => void;
  repository: RepositoryTrustIdentity;
  frameworkLabel: string;
  runtimeSupport?: FrameworkRuntimeSupport;
  commandInfo: ProjectCommandInfo;
  lifecycleHooks: LifecycleHookInspection;
  warnings?: Array<{ code?: string; file?: string; message: string }>;
  isIncomplete?: boolean;
  missingFiles?: string[];
  mode?: 'import' | 'ide';
  isSubmitting?: boolean;
  onImportOnly: () => void;
  onTrustAndRun: () => void;
}

const SUPPORT_BADGE: Record<
  FrameworkRuntimeSupport,
  { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }
> = {
  verified: { label: 'Compatible', tone: 'success' },
  experimental: { label: 'Experimental', tone: 'warning' },
  not_implemented: { label: 'Limited Runtime', tone: 'warning' },
  unsupported: { label: 'Edit Only (Unsupported Runtime)', tone: 'danger' },
  unverified: { label: 'Generic Workspace', tone: 'neutral' },
};

export const RepositoryTrustDialog: React.FC<RepositoryTrustDialogProps> = ({
  isOpen,
  onClose,
  repository,
  frameworkLabel,
  runtimeSupport = 'unverified',
  commandInfo,
  lifecycleHooks,
  warnings = [],
  isIncomplete = false,
  missingFiles = [],
  mode = 'import',
  isSubmitting = false,
  onImportOnly,
  onTrustAndRun,
}) => {
  if (!isOpen) return null;

  const badge = SUPPORT_BADGE[runtimeSupport] ?? SUPPORT_BADGE.unverified;
  const summarized = summarizeIncompleteImport(warnings);
  const derivedMissingFiles = missingFiles.length > 0 ? missingFiles : summarized.missingFiles;
  const incompleteImport =
    isIncomplete || derivedMissingFiles.length > 0 || summarized.isIncomplete;
  const isWasmNativeRuntime =
    runtimeSupport !== 'unsupported' &&
    ['python', 'php', 'wordpress', 'jq'].includes(commandInfo.frameworkInfo?.primaryFramework ?? '');
  const isUnsupportedRuntime =
    runtimeSupport === 'unsupported' ||
    (commandInfo.executionKind === 'unsupported' && !isWasmNativeRuntime);
  const isStaticNoPkg = !commandInfo.hasManifest && commandInfo.isStaticProject;
  const shortSha = repository.commitSha ? repository.commitSha.slice(0, 7) : undefined;

  /*
   * A target with no runnable entry point (no dev/start/serve script, not a
   * static site, not a WASM-native language) cannot execute in the browser at
   * all. Trust & Run is withheld for those and the reason is stated, rather than
   * offering a button that would only fail after consent.
   */
  const isNonRunnableTarget =
    !isWasmNativeRuntime && commandInfo.executionKind === 'missing-script';
  const executionBlockedReason = isUnsupportedRuntime
    ? commandInfo.runtimeWarning ||
      'This project cannot execute automatically in browser WebContainers. You can import it for source inspection and editing.'
    : isNonRunnableTarget
      ? commandInfo.hasManifest
        ? 'No dev, start, or serve script was found in package.json, so there is nothing to run. Import it to edit the source; run scripts manually in the Terminal if you add one.'
        : 'No runnable entry point (HTML page, dev script, or WASM runtime) was detected in this repository. Import it to edit the files.'
      : null;
  const canTrustAndRun = !isUnsupportedRuntime && !isNonRunnableTarget;

  const installDisplay = isWasmNativeRuntime
    ? 'None required (isolated browser WebAssembly Worker)'
    : isStaticNoPkg
      ? 'None required (static site without package.json)'
      : commandInfo.hasManifest
        ? commandInfo.installCommand
        : 'None detected';

  const startupDisplay = isWasmNativeRuntime
    ? `Browser WASM Sandbox (${frameworkLabel})`
    : isStaticNoPkg
      ? 'Built-in WebContainer static HTTP server (port 4173)'
      : commandInfo.devCommand
        ? commandInfo.devCommand
        : commandInfo.executionKind === 'cli-only'
          ? 'CLI / library project (run scripts manually in Terminal)'
          : 'No dev/start/serve script detected';

  return (
    <VscDialog
      isOpen={isOpen}
      onClose={() => {
        if (!isSubmitting) onClose();
      }}
      title="Review Repository Trust & Execution"
      subtitle="External repositories are untrusted by default until you explicitly allow execution"
      icon={<ShieldAlert className="h-4 w-4 text-warning" aria-hidden />}
      testId="repository-trust-dialog"
      maxWidthClass="max-w-2xl"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-content-muted">
            Trust is scoped to this local project and source revision.
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <VscButton
              variant={isUnsupportedRuntime || incompleteImport ? 'primary' : 'secondary'}
              size="sm"
              disabled={isSubmitting}
              onClick={onImportOnly}
              data-testid="trust-dialog-import-only"
            >
              {mode === 'import' ? 'Import Only' : 'Keep Edit-Only'}
            </VscButton>
            {canTrustAndRun && (
              <VscButton
                variant={incompleteImport ? 'secondary' : 'primary'}
                size="sm"
                loading={isSubmitting}
                disabled={isSubmitting || incompleteImport}
                onClick={onTrustAndRun}
                icon={<Play className="h-3.5 w-3.5" aria-hidden />}
                title={
                  incompleteImport
                    ? 'Execution is disabled for incomplete repository imports.'
                    : undefined
                }
                data-testid="trust-dialog-trust-and-run"
              >
                Trust &amp; Run
              </VscButton>
            )}
          </div>
        </div>
      }
    >
      <div className="space-y-3.5 text-xs">
        {/* Repository Identity */}
        <VscCard className="p-3 bg-surface-base space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <FolderGit2 className="h-4 w-4 text-accent shrink-0" aria-hidden />
              <span className="font-semibold text-content-primary truncate" data-testid="trust-repo-name">
                {repository.fullName}
              </span>
              <VscBadge tone="neutral">
                {repository.importKind === 'authenticated-clone'
                  ? 'Git Clone'
                  : repository.importKind === 'public-snapshot' ||
                      repository.importKind === 'authenticated-snapshot'
                    ? 'Source Snapshot'
                    : 'Imported Repo'}
              </VscBadge>
              {repository.isPrivate && (
                <VscBadge tone="warning">Private (Local Only)</VscBadge>
              )}
            </div>
            <a
              href={repository.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline shrink-0"
            >
              <span>View on GitHub</span>
              <ExternalLink className="h-3 w-3" aria-hidden />
            </a>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-content-secondary font-mono">
            <span>Ref: {repository.ref}</span>
            {shortSha && <span>Commit: {shortSha}</span>}
            {repository.subdirectory && <span>Subdirectory: {repository.subdirectory}</span>}
          </div>
          <p className="text-[11px] text-content-muted">
            {repository.importKind === 'authenticated-clone'
              ? 'Git clone initializes local branch history and origin remote tracking (credentials are never saved in project metadata). No scripts have been executed.'
              : 'Source snapshot import copies workspace files at this revision without downloading full Git history. No scripts have been executed.'}
          </p>
        </VscCard>

        {/* Detected Commands & Compatibility */}
        <VscCard className="p-3 bg-surface-base space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Terminal className="h-3.5 w-3.5 text-accent shrink-0" aria-hidden />
              <span className="font-semibold text-content-primary">
                Detected Stack &amp; Commands
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <VscBadge tone="neutral">{frameworkLabel}</VscBadge>
              <VscBadge tone={badge.tone}>{badge.label}</VscBadge>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 rounded-[4px] border border-stroke-subtle bg-surface-canvas p-2.5 text-[11px]">
            <div className="flex flex-col gap-0.5 sm:flex-row sm:items-center sm:justify-between">
              <span className="text-content-muted">Install command</span>
              <code className="font-mono text-content-primary break-all" data-testid="trust-install-cmd">
                {installDisplay}
              </code>
            </div>
            <div className="flex flex-col gap-0.5 sm:flex-row sm:items-center sm:justify-between border-t border-stroke-subtle pt-1.5">
              <span className="text-content-muted">Startup command</span>
              <code className="font-mono text-content-primary break-all" data-testid="trust-start-cmd">
                {startupDisplay}
              </code>
            </div>
          </div>

          {executionBlockedReason && (
            <div
              className="flex items-start gap-2 rounded-[4px] border border-danger/30 bg-danger-subtle p-2.5 text-[11px] text-danger"
              data-testid="trust-execution-blocked-reason"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>{executionBlockedReason}</span>
            </div>
          )}
        </VscCard>

        {/* Lifecycle Hook Warnings */}
        {(lifecycleHooks.hasLifecycleHooks || lifecycleHooks.parseError) && (
          <VscCard
            className="p-3 border-warning/40 bg-warning-subtle/40 space-y-2"
            data-testid="trust-lifecycle-warnings"
          >
            <div className="flex items-center gap-2 font-semibold text-warning">
              <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
              <span>Package Install Lifecycle Scripts Detected</span>
            </div>
            {lifecycleHooks.parseError && (
              <p className="text-[11px] text-danger">
                Could not parse package.json cleanly: {lifecycleHooks.parseError}
              </p>
            )}
            {lifecycleHooks.hooks.length > 0 && (
              <>
                <p className="text-[11px] text-content-secondary leading-relaxed">
                  These scripts run automatically during dependency installation if you grant
                  execution trust. Review them carefully before choosing Trust &amp; Run:
                </p>
                <ul className="space-y-1.5">
                  {lifecycleHooks.hooks.map((hook, idx) => (
                    <li
                      key={`${hook.path}-${hook.scriptName}-${idx}`}
                      className="rounded-[4px] border border-stroke-subtle bg-surface-canvas px-2.5 py-1.5 font-mono text-[11px]"
                    >
                      <span className="font-semibold text-warning">{hook.scriptName}</span>
                      <span className="text-content-muted"> ({hook.path}): </span>
                      <span className="text-content-primary break-all">{hook.command}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </VscCard>
        )}

        {incompleteImport && (
          <VscCard
            className="p-3 border-warning/50 bg-warning-subtle/30 space-y-1.5"
            data-testid="trust-incomplete-import-warning"
          >
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-warning">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <span>Incomplete Repository Import</span>
            </div>
            <p className="text-[11px] text-content-secondary leading-snug">
              Some repository files were skipped or omitted during import. Execution stays disabled
              by default and partial projects may fail to install or start cleanly.
            </p>
            {derivedMissingFiles.length > 0 && (
              <ul className="max-h-24 overflow-y-auto space-y-0.5 font-mono text-[10.5px] text-content-primary">
                {derivedMissingFiles.slice(0, 10).map((filePath) => (
                  <li key={filePath}>- {filePath}</li>
                ))}
                {derivedMissingFiles.length > 10 && (
                  <li className="text-content-muted">
                    + {derivedMissingFiles.length - 10} more missing file(s)
                  </li>
                )}
              </ul>
            )}
          </VscCard>
        )}

        {/* Additional Extraction / Compatibility Warnings */}
        {warnings.length > 0 && (
          <VscCard className="p-3 bg-surface-base space-y-1.5" data-testid="trust-additional-warnings">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-content-primary">
              <AlertTriangle className="h-3.5 w-3.5 text-warning shrink-0" aria-hidden />
              <span>Import Notices ({warnings.length})</span>
            </div>
            <ul className="max-h-28 overflow-y-auto space-y-1 text-[11px] text-content-secondary">
              {warnings.slice(0, 8).map((w, idx) => (
                <li key={idx} className="leading-snug">
                  - {w.message}
                </li>
              ))}
              {warnings.length > 8 && (
                <li className="text-content-muted">
                  + {warnings.length - 8} more notice(s)
                </li>
              )}
            </ul>
          </VscCard>
        )}

        {!lifecycleHooks.hasLifecycleHooks && canTrustAndRun && !incompleteImport && (
          <div className="flex items-start gap-2 rounded-[4px] border border-stroke-subtle bg-surface-base p-2.5 text-[11px] text-content-secondary">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 text-warning shrink-0" aria-hidden />
            <span>
              No npm install lifecycle hooks (preinstall/postinstall/prepare) were found in
              package.json. That does not prove this project is safe: transitive dependencies can
              still run install hooks, and dev/start scripts, build configs, and app code execute
              arbitrary JavaScript inside WebContainer. Choose Import Only to edit without running
              code, or Trust &amp; Run to execute it in the browser sandbox.
            </span>
          </div>
        )}
      </div>
    </VscDialog>
  );
};

export default RepositoryTrustDialog;
