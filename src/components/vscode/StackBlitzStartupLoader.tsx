import React, { useEffect, useState } from 'react';
import Codicon from '../ui/Codicon';
import {
  ProjectStartupStage,
  WebContainerRuntimeError,
  WebContainerBootDiagnostics,
} from '../../services/webcontainer/webcontainerService';
import type { ProjectStartupSnapshot } from '../../services/runtime/projectStartupCoordinator';

export const SLOW_STARTUP_NOTICE_MS = 30_000;

interface StackBlitzStartupLoaderProps {
  stage: ProjectStartupStage;
  serverPort?: number | null;
  runtimeError?: WebContainerRuntimeError | null;
  bootDiagnostics?: WebContainerBootDiagnostics | null;
  activeProjectId?: string | null;
  sessionEpoch?: number;
  coordinatorSnapshot?: ProjectStartupSnapshot | null;
  onOpenTerminal?: () => void;
  onRestart?: () => void;
  onRetryBoot?: () => void;
  onReloadPage?: () => void;
  onRetryInstall?: () => void;
  onStartDevServer?: () => void;
  onInstallDependencies?: () => void;
  onCancel?: () => void;
  onRetryFailedStage?: () => void;
  onStartManually?: () => void;
  onSelectTarget?: (targetId: string) => void;
  onOpenRuntimeSettings?: () => void;
  onOpenRestrictedMode?: () => void;
  operationPending?: boolean;
  trustRequired?: boolean;
  trustReason?: string;
  onReviewTrust?: () => void;
}

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export const StackBlitzStartupLoader: React.FC<StackBlitzStartupLoaderProps> = ({
  stage,
  serverPort,
  runtimeError,
  bootDiagnostics,
  activeProjectId,
  sessionEpoch,
  coordinatorSnapshot,
  onOpenTerminal,
  onRestart,
  onRetryBoot,
  onReloadPage,
  onRetryInstall,
  onStartDevServer,
  onInstallDependencies,
  onCancel,
  onRetryFailedStage,
  onStartManually,
  onSelectTarget,
  onOpenRuntimeSettings,
  onOpenRestrictedMode,
  operationPending = false,
  trustRequired = false,
  trustReason,
  onReviewTrust,
}) => {
  const [slowNoticeVisible, setSlowNoticeVisible] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [liveElapsedMs, setLiveElapsedMs] = useState(0);

  const coordStage =
    coordinatorSnapshot && (!activeProjectId || coordinatorSnapshot.projectId === activeProjectId)
      ? coordinatorSnapshot.stage
      : null;

  const isCoordWorking =
    coordStage === 'detecting_project' ||
    coordStage === 'preparing_runtime' ||
    coordStage === 'mounting_workspace' ||
    coordStage === 'installing_dependencies' ||
    coordStage === 'starting_server' ||
    coordStage === 'opening_preview';

  useEffect(() => {
    const startedAt = coordinatorSnapshot?.startedAt;
    if (!startedAt || !isCoordWorking) {
      setLiveElapsedMs(coordinatorSnapshot?.elapsedMs ?? 0);
      return;
    }
    const tick = () => setLiveElapsedMs(Math.max(0, Date.now() - startedAt));
    tick();
    const id = setInterval(tick, 500);
    return () => clearInterval(id);
  }, [coordinatorSnapshot?.startedAt, coordinatorSnapshot?.elapsedMs, isCoordWorking]);

  useEffect(() => {
    setSlowNoticeVisible(false);
    const trackSlow =
      !trustRequired &&
      (stage === 'booting' ||
        stage === 'mounting_files' ||
        stage === 'installing' ||
        stage === 'starting_server' ||
        isCoordWorking);
    if (!trackSlow) return;

    const timer = setTimeout(() => {
      setSlowNoticeVisible(true);
    }, SLOW_STARTUP_NOTICE_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [stage, activeProjectId, sessionEpoch, trustRequired, isCoordWorking]);

  if (trustRequired) {
    return (
      <div
        className="relative flex h-full w-full flex-col items-center justify-center bg-[#1f1f1f] p-6 text-center select-none"
        data-testid="trust-required-banner"
      >
        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-md bg-[#252526] border border-[#cca700]/40">
          <Codicon name="shield" className="text-[#cca700] text-[28px]" />
        </div>
        <h2 className="text-[13px] font-semibold text-[#cccccc] tracking-normal">
          Execution Paused (Trust Required)
        </h2>
        <p className="mt-1.5 max-w-sm text-[11px] leading-relaxed text-[#999999]">
          {trustReason ||
            'This imported repository is in edit-only mode. Review commands and lifecycle hooks before authorizing dependency installation or execution.'}
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
          {onReviewTrust && (
            <button
              type="button"
              onClick={onReviewTrust}
              className="flex items-center gap-1.5 rounded-[2px] bg-[#0078d4] hover:bg-[#026ec1] px-3 py-1.5 text-[11px] font-medium text-white transition-colors"
              data-testid="review-trust-btn"
            >
              <Codicon name="shield" className="text-[12px]" />
              Review &amp; Trust Project
            </button>
          )}
          {onOpenRestrictedMode && (
            <button
              type="button"
              onClick={onOpenRestrictedMode}
              className="flex items-center gap-1.5 rounded-[2px] bg-[#313131] hover:bg-[#3c3c3c] border border-[#3c3c3c] px-3 py-1.5 text-[11px] font-normal text-[#cccccc] transition-colors"
              data-testid="loader-restricted-mode-btn"
            >
              <Codicon name="lock" className="text-[12px]" />
              Restricted Mode
            </button>
          )}
          {onOpenTerminal && (
            <button
              type="button"
              onClick={onOpenTerminal}
              className="flex items-center gap-1.5 rounded-[2px] bg-[#313131] hover:bg-[#3c3c3c] border border-[#3c3c3c] px-3 py-1.5 text-[11px] font-normal text-[#cccccc] transition-colors"
              data-testid="loader-view-terminal-btn"
            >
              <Codicon name="terminal" className="text-[12px]" />
              Open Terminal
            </button>
          )}
        </div>
      </div>
    );
  }

  const isBooting = stage === 'booting' || coordStage === 'preparing_runtime';
  const isDetecting = coordStage === 'detecting_project';
  const isMounting = stage === 'mounting_files' || coordStage === 'mounting_workspace';
  const isRuntimeReady = stage === 'runtime_ready';
  const isInstalling = stage === 'installing' || coordStage === 'installing_dependencies';
  const isStarting = stage === 'starting_server' || coordStage === 'starting_server';
  const isOpeningPreview = coordStage === 'opening_preview';
  const isReady = stage === 'ready' || coordStage === 'ready';
  const isError = stage === 'error' || coordStage === 'error' || coordStage === 'unsupported';
  const isAwaitingManual = coordStage === 'awaiting_manual';
  const isAwaitingTarget = coordStage === 'awaiting_target';
  const isCancelled = coordStage === 'cancelled';

  const isNonRecoverableError =
    coordStage === 'unsupported' ||
    coordinatorSnapshot?.error?.recoverable === false ||
    (isError && runtimeError?.recoverable === false && runtimeError?.phase !== 'boot');

  const isWorking =
    isDetecting ||
    isBooting ||
    isMounting ||
    isInstalling ||
    isStarting ||
    isOpeningPreview ||
    operationPending;

  const errorPhase = runtimeError?.phase;
  const failedCoordStage = coordinatorSnapshot?.failedStage;
  const isBootError = isError && (errorPhase === 'boot' || failedCoordStage === 'preparing_runtime');
  const isMountError = isError && (errorPhase === 'mount' || failedCoordStage === 'mounting_workspace');
  const isInstallError = isError && (errorPhase === 'install' || failedCoordStage === 'installing_dependencies');
  const isServerError = isError && (errorPhase === 'server' || failedCoordStage === 'starting_server');
  const canRetryBoot = isBootError && !isNonRecoverableError && runtimeError?.recoverable !== false;
  const isStarted = stage !== 'idle' || (coordStage !== null && coordStage !== 'idle' && !isAwaitingManual);

  const errorHeading = (() => {
    if (coordStage === 'unsupported') return 'Unsupported Browser Runtime';
    if (isNonRecoverableError) return 'Native / Edit-Only Workspace';
    if (isBootError) {
      switch (runtimeError?.code) {
        case 'missing_isolation':
          return 'Cross-Origin Isolation Required';
        case 'unsupported_browser':
          return 'Unsupported Browser Environment';
        case 'boot_timeout':
          return 'WebContainer Boot Timed Out';
        case 'network_error':
          return 'WebContainer Network Error';
        case 'single_instance_conflict':
          return 'WebContainer Instance Locked';
        default:
          return 'WebContainer Boot Failed';
      }
    }
    return 'WebContainer Runtime Notice';
  })();

  const stepDetectDone =
    coordStage !== null
      ? coordStage !== 'idle' && coordStage !== 'detecting_project'
      : isStarted;
  const stepDetectActive = isDetecting;

  const step1Done =
    isStarted &&
    !isDetecting &&
    !isBooting &&
    !isBootError &&
    !isAwaitingManual &&
    !isAwaitingTarget &&
    !isCancelled;
  const step1Active = isBooting;
  const step1Error = isBootError;

  const step2Done =
    step1Done &&
    !isMounting &&
    !isMountError &&
    !isBootError;
  const step2Active = isMounting;
  const step2Error = isMountError;

  const step3Done =
    step2Done &&
    !isInstalling &&
    (isStarting || isOpeningPreview || isReady) &&
    !isInstallError;
  const step3Active = isInstalling;
  const step3Error = isInstallError;

  const step4Done = isStarted && (isOpeningPreview || isReady) && !isServerError;
  const step4Active = isStarting;
  const step4Error = isServerError;

  const stepPreviewDone = isStarted && isReady && !isOpeningPreview;
  const stepPreviewActive = isOpeningPreview;

  const runtimeLabel = coordinatorSnapshot?.runtimeLabel && coordinatorSnapshot.runtimeLabel !== 'None'
    ? coordinatorSnapshot.runtimeLabel
    : null;
  const frameworkLabel = coordinatorSnapshot?.frameworkLabel && coordinatorSnapshot.frameworkLabel !== 'Unknown'
    ? coordinatorSnapshot.frameworkLabel
    : null;
  const modeLabel = coordinatorSnapshot?.effectiveMode === 'smart-auto'
    ? 'Smart Auto'
    : coordinatorSnapshot?.effectiveMode === 'automatic'
      ? 'Automatic'
      : coordinatorSnapshot?.effectiveMode === 'manual'
        ? 'Manual'
        : null;

  const renderStepIcon = (err: boolean, active: boolean, done: boolean) => {
    if (err) return <Codicon name="error" className="text-[#f14c4c] text-[13px] shrink-0" />;
    if (active) return <Codicon name="loading" className="text-[#0078d4] text-[13px] shrink-0 animate-spin" />;
    if (done) return <Codicon name="pass-filled" className="text-[#4ec9b0] text-[13px] shrink-0" />;
    return <Codicon name="circle-outline" className="text-[#6e7681] text-[13px] shrink-0" />;
  };

  const stepTextClass = (err: boolean, active: boolean, done: boolean) =>
    active
      ? 'font-medium text-[#cccccc]'
      : err
      ? 'font-medium text-[#f14c4c]'
      : done
      ? 'text-[#999999]'
      : 'text-[#6e7681]';

  return (
    <div
      className="relative flex h-full w-full flex-col items-center justify-center bg-[#1f1f1f] p-6 text-center select-none"
      data-testid="stackblitz-startup-loader"
    >
      {/* VS Code Subtle Top Indeterminate Progress Line */}
      {isWorking && (
        <div className="absolute top-0 inset-x-0 h-[2px] bg-[#2b2b2b] overflow-hidden">
          <div className="h-full w-1/3 bg-[#0078d4] animate-pulse" />
        </div>
      )}

      {/* VS Code Clean Simple Browser Icon */}
      <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-md bg-[#252526] border border-[#2b2b2b]">
        {isError ? (
          <Codicon name="error" className="text-[#f14c4c] text-[28px]" />
        ) : isWorking ? (
          <Codicon name="loading" className="text-[#0078d4] text-[28px] animate-spin" />
        ) : isAwaitingManual || isAwaitingTarget ? (
          <Codicon name="play-circle" className="text-[#cca700] text-[28px]" />
        ) : (
          <Codicon name="browser" className="text-[#999999] text-[28px]" />
        )}
      </div>

      {/* Metadata pills */}
      {(runtimeLabel || frameworkLabel || modeLabel || liveElapsedMs > 0) && (
        <div
          className="mb-2 flex flex-wrap items-center justify-center gap-1.5 text-[10px]"
          data-testid="loader-runtime-meta"
        >
          {frameworkLabel && (
            <span className="rounded-[2px] border border-[#3c3c3c] bg-[#252526] px-1.5 py-0.5 text-[#cccccc]">
              {frameworkLabel}
            </span>
          )}
          {runtimeLabel && (
            <span className="rounded-[2px] border border-[#3c3c3c] bg-[#252526] px-1.5 py-0.5 text-[#9cdcfe]">
              {runtimeLabel}
            </span>
          )}
          {modeLabel && (
            <span className="rounded-[2px] border border-[#3c3c3c] bg-[#252526] px-1.5 py-0.5 text-[#999999]">
              {modeLabel}
            </span>
          )}
          {liveElapsedMs > 0 && (
            <span className="rounded-[2px] border border-[#3c3c3c] bg-[#252526] px-1.5 py-0.5 font-mono text-[#999999]">
              {formatElapsed(liveElapsedMs)}
            </span>
          )}
        </div>
      )}

      {/* Main Title */}
      <h2 className="text-[13px] font-semibold text-[#cccccc] tracking-normal">
        {isReady
          ? 'Development Server Live'
          : isError
          ? errorHeading
          : isCancelled
          ? 'Startup Cancelled'
          : isAwaitingTarget
          ? 'Select Runnable Target'
          : isAwaitingManual
          ? coordinatorSnapshot?.explicitlyStopped
            ? 'Runtime Stopped'
            : coordinatorSnapshot?.resourceEvaluation?.decision === 'recommend-manual'
            ? 'Manual Start Recommended'
            : 'Manual Startup Mode'
          : isOpeningPreview
          ? 'Opening Preview...'
          : isStarting
          ? 'Starting Development Server...'
          : isInstalling
          ? 'Installing Dependencies...'
          : isMounting
          ? 'Mounting Project Files...'
          : isDetecting
          ? 'Detecting Project...'
          : isBooting
          ? 'Preparing Runtime...'
          : isRuntimeReady
          ? 'WebContainer Runtime Ready'
          : 'Simple Browser Standby'}
      </h2>

      <p className="mt-1.5 max-w-sm text-[11px] leading-relaxed text-[#999999]">
        {isReady
          ? serverPort
            ? `Listening for connections on port ${serverPort}.`
            : coordinatorSnapshot?.message || 'Listening for connections.'
          : isError
          ? coordinatorSnapshot?.error?.message || runtimeError?.details || runtimeError?.message || 'Check terminal output for details or retry the operation.'
          : isAwaitingManual || isAwaitingTarget || isCancelled
          ? coordinatorSnapshot?.message || 'Automatic startup paused. Start manually when ready.'
          : isOpeningPreview
          ? 'Server is listening. Loading rendered application...'
          : isStarting
          ? 'Spawning development process inside runtime...'
          : isInstalling
          ? coordinatorSnapshot?.message || 'Installing dependencies in background...'
          : isMounting
          ? 'Synchronizing workspace files to container filesystem...'
          : isDetecting
          ? 'Inspecting project manifests, frameworks, and runtime capabilities...'
          : isBooting
          ? coordinatorSnapshot?.message || 'Booting virtual container environment...'
          : isRuntimeReady
          ? coordinatorSnapshot?.missingDependencies
            ? 'Dependencies are missing and Auto Install is disabled. Install dependencies to continue.'
            : 'Environment mounted. Start development server or edit source files.'
          : 'No active dev server. Launch a preview below or open Terminal.'}
      </p>

      {/* Advisory resource estimate notice */}
      {isAwaitingManual &&
        coordinatorSnapshot?.resourceEvaluation?.decision === 'recommend-manual' &&
        coordinatorSnapshot.resourceEvaluation.advisoryRisks.length > 0 && (
          <div
            data-testid="loader-resource-advisory"
            className="mt-3 w-full max-w-sm rounded border border-[#cca700]/40 bg-[#252526] px-3 py-2 text-left text-[10.5px] leading-relaxed text-[#cccccc]"
          >
            <div className="font-medium text-[#cca700] mb-1">
              Browser resource estimate advisory
            </div>
            <ul className="list-disc pl-4 space-y-0.5 text-[#bbbbbb]">
              {coordinatorSnapshot.resourceEvaluation.advisoryRisks.map((risk, i) => (
                <li key={i}>{risk}</li>
              ))}
            </ul>
            <div className="mt-1 text-[10px] text-[#888888]">
              Values are conservative browser estimates, not exact free RAM. You can still start manually.
            </div>
          </div>
        )}

      {/* Compact Real Stage Checklist (no fabricated percentages) */}
      <div className="mt-5 flex w-full max-w-[290px] flex-col gap-2 rounded border border-[#2b2b2b] bg-[#181818] p-3 text-left">
        <div className="flex items-center gap-2 text-[11px]">
          {renderStepIcon(false, stepDetectActive, stepDetectDone)}
          <span className={stepTextClass(false, stepDetectActive, stepDetectDone)}>
            Detecting project
          </span>
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          {renderStepIcon(step1Error, step1Active, step1Done)}
          <span className={stepTextClass(step1Error, step1Active, step1Done)}>
            Preparing runtime
          </span>
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          {renderStepIcon(step2Error, step2Active, step2Done)}
          <span className={stepTextClass(step2Error, step2Active, step2Done)}>
            Mounting workspace
          </span>
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          {renderStepIcon(step3Error, step3Active, step3Done)}
          <span className={stepTextClass(step3Error, step3Active, step3Done)}>
            Installing dependencies
          </span>
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          {renderStepIcon(step4Error, step4Active, step4Done)}
          <span className={stepTextClass(step4Error, step4Active, step4Done)}>
            Starting development server
          </span>
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          {renderStepIcon(false, stepPreviewActive, stepPreviewDone)}
          <span className={stepTextClass(false, stepPreviewActive, stepPreviewDone)}>
            Opening Preview
          </span>
        </div>
      </div>

      {slowNoticeVisible && isWorking && (
        <div
          role="status"
          aria-live="polite"
          data-testid="loader-slow-notice"
          className="mt-4 max-w-sm rounded border border-[#cca700]/40 bg-[#252526] px-3 py-2 text-[11px] leading-relaxed text-[#cccccc]"
        >
          <span className="font-medium text-[#cca700]">
            {isInstalling
              ? 'Dependency installation is taking longer than usual.'
              : 'Development server startup is still in progress.'}
          </span>{' '}
          Heavy frameworks (such as Slidev, Docusaurus, or Next.js) may need extra time on first cold install/compile. Inspect live progress in Terminal or restart if stalled.
        </div>
      )}

      {/* Monorepo / Multi-Target Picker */}
      {isAwaitingTarget &&
        onSelectTarget &&
        (coordinatorSnapshot?.candidateTargets?.length ?? 0) > 0 && (
          <div
            data-testid="loader-target-picker"
            className="mt-3 w-full max-w-sm rounded border border-[#2b2b2b] bg-[#181818] p-2.5 text-left space-y-1.5"
          >
            <div className="text-[10.5px] font-medium text-[#cccccc]">
              Choose target to launch:
            </div>
            {coordinatorSnapshot!.candidateTargets.map((target) => (
              <button
                key={target.id}
                type="button"
                onClick={() => onSelectTarget(target.id)}
                data-testid={`loader-target-${target.path.replace(/[^a-zA-Z0-9_-]/g, '-')}`}
                className="flex w-full items-center justify-between gap-2 rounded-[2px] border border-[#3c3c3c] bg-[#252526] hover:bg-[#313131] px-2.5 py-1.5 text-left text-[11px] text-[#cccccc] transition-colors"
              >
                <span className="truncate font-medium">{target.label}</span>
                <span className="shrink-0 font-mono text-[10px] text-[#9cdcfe]">
                  {target.command || target.runtimeId}
                </span>
              </button>
            ))}
          </div>
        )}

      {/* Stage-Aware Action Buttons */}
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        {isWorking && onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="flex items-center gap-1.5 rounded-[2px] bg-[#313131] hover:bg-[#3c3c3c] border border-[#3c3c3c] px-3 py-1 text-[11px] font-normal text-[#cccccc] transition-colors shadow-none"
            data-testid="loader-cancel-btn"
          >
            <Codicon name="debug-stop" className="text-[12px]" />
            Cancel
          </button>
        )}
        {(isAwaitingManual || isCancelled) && onStartManually && (
          <button
            type="button"
            onClick={onStartManually}
            className="flex items-center gap-1.5 rounded-[2px] bg-[#0078d4] hover:bg-[#026ec1] px-3 py-1 text-[11px] font-medium text-white transition-colors shadow-none"
            data-testid="loader-start-manually-btn"
          >
            <Codicon name="play" className="text-[12px]" />
            Start Manually
          </button>
        )}
        {isError && !isNonRecoverableError && onRetryFailedStage && coordinatorSnapshot?.failedStage && (
          <button
            type="button"
            onClick={onRetryFailedStage}
            disabled={operationPending || isBooting}
            className="flex items-center gap-1.5 rounded-[2px] bg-[#0078d4] hover:bg-[#026ec1] px-3 py-1 text-[11px] font-normal text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-none"
            data-testid="loader-retry-stage-btn"
          >
            <Codicon name="refresh" className="text-[12px]" />
            Retry Failed Stage
          </button>
        )}
        {(canRetryBoot || isMountError) && (onRetryBoot || onRestart) && !onRetryFailedStage && (
          <button
            type="button"
            onClick={onRetryBoot ?? onRestart}
            disabled={operationPending || isBooting}
            className="flex items-center gap-1.5 rounded-[2px] bg-[#0078d4] hover:bg-[#026ec1] px-3 py-1 text-[11px] font-normal text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-none"
            data-testid="loader-retry-boot-btn"
          >
            <Codicon name={operationPending || isBooting ? 'loading' : 'refresh'} className={`text-[12px] ${operationPending || isBooting ? 'animate-spin' : ''}`} />
            {operationPending || isBooting ? 'Retrying...' : 'Retry WebContainer'}
          </button>
        )}
        {isBootError && runtimeError?.requiresReloadHint && onReloadPage && (
          <button
            type="button"
            onClick={onReloadPage}
            disabled={operationPending}
            className="flex items-center gap-1.5 rounded-[2px] bg-[#313131] hover:bg-[#3c3c3c] border border-[#3c3c3c] px-3 py-1 text-[11px] font-normal text-[#cccccc] transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-none"
            data-testid="loader-reload-page-btn"
          >
            <Codicon name="debug-restart" className="text-[12px]" />
            Reload Page
          </button>
        )}
        {!isNonRecoverableError && !isBootError && !isMountError && onStartDevServer && !isReady && !isStarting && !isInstalling && (
          <button
            type="button"
            onClick={onStartDevServer}
            disabled={operationPending || isBooting || isMounting}
            className="flex items-center gap-1.5 rounded-[2px] bg-[#0078d4] hover:bg-[#026ec1] px-3 py-1 text-[11px] font-normal text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-none"
            data-testid="loader-start-server-btn"
          >
            <Codicon name="play" className="text-[12px]" />
            Start Dev Server
          </button>
        )}
        {!isNonRecoverableError && !isBootError && !isMountError && onInstallDependencies && !isReady && !isStarting && !isInstalling && (
          <button
            type="button"
            onClick={onInstallDependencies}
            disabled={operationPending || isBooting || isMounting}
            className="flex items-center gap-1.5 rounded-[2px] bg-[#313131] hover:bg-[#3c3c3c] border border-[#3c3c3c] px-3 py-1 text-[11px] font-normal text-[#cccccc] transition-colors disabled:opacity-50 disabled:cursor-not-allowed shadow-none"
            data-testid="loader-install-deps-btn"
          >
            <Codicon name="cloud-download" className="text-[12px]" />
            Install Dependencies
          </button>
        )}
        {!isNonRecoverableError && onRetryInstall && isError && errorPhase === 'install' && (
          <button
            type="button"
            onClick={onRetryInstall}
            disabled={operationPending}
            className="flex items-center gap-1.5 rounded-[2px] bg-[#0078d4] hover:bg-[#026ec1] px-3 py-1 text-[11px] font-normal text-white transition-colors shadow-none"
            data-testid="loader-retry-install-btn"
          >
            <Codicon name="refresh" className="text-[12px]" />
            Retry Installation
          </button>
        )}
        {!isNonRecoverableError && !isBootError && !isMountError && onRestart && (
          <button
            type="button"
            onClick={onRestart}
            disabled={operationPending}
            className="flex items-center gap-1.5 rounded-[2px] bg-[#313131] hover:bg-[#3c3c3c] border border-[#3c3c3c] px-3 py-1 text-[11px] font-normal text-[#cccccc] transition-colors shadow-none"
            data-testid="loader-restart-btn"
          >
            <Codicon name="debug-restart" className="text-[12px]" />
            {isError ? 'Restart Process' : 'Restart Server'}
          </button>
        )}
        {isError && (
          <button
            type="button"
            onClick={() => setShowDiagnostics((prev) => !prev)}
            aria-expanded={showDiagnostics}
            className="flex items-center gap-1.5 rounded-[2px] bg-[#313131] hover:bg-[#3c3c3c] border border-[#3c3c3c] px-3 py-1 text-[11px] font-normal text-[#cccccc] transition-colors shadow-none"
            data-testid="loader-diagnostics-btn"
          >
            <Codicon name="info" className="text-[12px]" />
            {showDiagnostics ? 'Hide Diagnostics' : 'View Diagnostics'}
          </button>
        )}
        {onOpenRuntimeSettings && (
          <button
            type="button"
            onClick={onOpenRuntimeSettings}
            className="flex items-center gap-1.5 rounded-[2px] bg-[#313131] hover:bg-[#3c3c3c] border border-[#3c3c3c] px-3 py-1 text-[11px] font-normal text-[#cccccc] transition-colors shadow-none"
            data-testid="loader-runtime-settings-btn"
          >
            <Codicon name="settings-gear" className="text-[12px]" />
            Runtime Settings
          </button>
        )}
        {onOpenTerminal && (
          <button
            type="button"
            onClick={onOpenTerminal}
            className="flex items-center gap-1.5 rounded-[2px] bg-[#313131] hover:bg-[#3c3c3c] border border-[#3c3c3c] px-3 py-1 text-[11px] font-normal text-[#cccccc] transition-colors shadow-none"
            data-testid="loader-view-terminal-btn"
          >
            <Codicon name="terminal" className="text-[12px]" />
            Open Terminal
          </button>
        )}
      </div>

      {isError && showDiagnostics && (
        <div
          data-testid="loader-diagnostics-panel"
          className="mt-4 w-full max-w-sm rounded border border-[#2b2b2b] bg-[#181818] p-3 text-left font-mono text-[10px] leading-relaxed text-[#cccccc] select-text overflow-x-auto"
        >
          <div>phase: {coordinatorSnapshot?.error?.stage ?? runtimeError?.phase ?? 'unknown'}</div>
          <div>code: {coordinatorSnapshot?.error?.code ?? runtimeError?.code ?? 'unknown'}</div>
          <div>message: {coordinatorSnapshot?.error?.message ?? runtimeError?.message ?? 'n/a'}</div>
          {coordinatorSnapshot && (
            <>
              <div>runtime: {coordinatorSnapshot.selectedRuntimeId} | mode: {coordinatorSnapshot.effectiveMode} ({coordinatorSnapshot.modeSource})</div>
              <div>boots: {coordinatorSnapshot.metrics.bootCount} | installs: {coordinatorSnapshot.metrics.installCount} | servers: {coordinatorSnapshot.metrics.serverStartCount}</div>
            </>
          )}
          {bootDiagnostics && (
            <>
              <div>stage: {bootDiagnostics.startupStage} | status: {bootDiagnostics.status}</div>
              <div>isolated: {String(bootDiagnostics.crossOriginIsolated)} | SAB: {String(bootDiagnostics.hasSharedArrayBuffer)} | secure: {String(bootDiagnostics.isSecureContext)}</div>
              <div>swControlled: {String(bootDiagnostics.serviceWorkerControlled)} | bootCalls: {bootDiagnostics.bootCallCount}</div>
              <div>pendingRawBoot: {String(bootDiagnostics.hasPendingRawBoot)} | timedOutPending: {String(bootDiagnostics.bootTimedOutPending)}</div>
              {bootDiagnostics.lastBootDurationMs !== null && (
                <div>lastBootMs: {bootDiagnostics.lastBootDurationMs}</div>
              )}
            </>
          )}
        </div>
      )}
      {isNonRecoverableError && (
        <p
          className="mt-3 max-w-sm text-[10.5px] leading-relaxed text-[#999999]"
          data-testid="edit-only-capabilities-note"
        >
          Source editing, project persistence, ZIP export, and Git workflows remain active.
        </p>
      )}
    </div>
  );
};

export default StackBlitzStartupLoader;
