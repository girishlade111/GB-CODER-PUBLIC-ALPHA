/**
 * Console Session Runner (FEATURE-012).
 *
 * Thin execution router that dispatches interactive console inputs strictly
 * through the existing FEATURE-011 ProjectStartupCoordinator and
 * NativeRuntimeManager. Never boots runtimes outside the coordinator, never
 * guesses cross-runtime commands, and guards every async response against
 * stale generations, closed sessions, and project switches.
 */

import { runtimeTrustRegistry } from '../webcontainer/runtimeTrust.ts';
import { nativeRuntimeManager } from '../nativeRuntime/nativeRuntimeManager.ts';
import { projectStartupCoordinator } from './projectStartupCoordinator.ts';
import {
  terminalProfileSessionStore,
  type UnifiedConsoleSession,
} from './terminalProfiles.ts';
import type { NativeExecutionRequest, NativeExecutionResult } from '../nativeRuntime/types.ts';

let requestSeq = 1;

function isResponseStillValid(
  sessionId: string,
  expectedGeneration: number,
  expectedRequestId: number,
): boolean {
  const current = terminalProfileSessionStore.getSession(sessionId);
  if (!current || current.disposed) return false;
  if (current.runtimeGeneration !== expectedGeneration) return false;
  if (current.pendingRequestId !== expectedRequestId) return false;
  return true;
}

export async function initializeConsoleRuntime(
  sessionId: string,
): Promise<{ ok: boolean; stage: string; detail?: string }> {
  const session = terminalProfileSessionStore.getSession(sessionId);
  if (!session || session.disposed) {
    return { ok: false, stage: 'disposed', detail: 'Session is closed.' };
  }

  const trust = runtimeTrustRegistry.canExecute(session.projectId);
  if (!trust.allowed) {
    const reason = trust.reason || 'Execution blocked until project is trusted.';
    terminalProfileSessionStore.setSessionStatus(sessionId, 'awaiting_trust', reason);
    return { ok: false, stage: 'awaiting_trust', detail: reason };
  }

  terminalProfileSessionStore.setSessionStatus(
    sessionId,
    'initializing',
    `Requesting ${session.runtimeId} initialization via scheduler...`,
  );

  const result = await projectStartupCoordinator.startTarget(session.projectId, session.targetId, {
    explicitUser: true,
  });

  if (!result) {
    const detail = `Target "${session.targetId}" is not registered in the current execution plan.`;
    terminalProfileSessionStore.setSessionStatus(sessionId, 'error', detail);
    return { ok: false, stage: 'error', detail };
  }

  if (result.stage === 'queued' || result.stage === 'waiting_resources') {
    const detail =
      result.resourceReason ||
      'Waiting for runtime capacity. Stop another runtime or adjust concurrency limit.';
    terminalProfileSessionStore.setSessionStatus(sessionId, result.stage, detail);
    return { ok: false, stage: result.stage, detail };
  }

  if (result.stage === 'awaiting_trust') {
    const detail = result.error?.message || 'Trust approval required before initialization.';
    terminalProfileSessionStore.setSessionStatus(sessionId, 'awaiting_trust', detail);
    return { ok: false, stage: 'awaiting_trust', detail };
  }

  if (result.stage === 'failed') {
    const detail = result.error?.message || 'Runtime initialization failed.';
    terminalProfileSessionStore.setSessionStatus(sessionId, 'error', detail);
    terminalProfileSessionStore.appendEntry(sessionId, 'stderr', detail);
    return { ok: false, stage: 'error', detail };
  }

  if (result.stage === 'cancelled' || result.stage === 'stopped') {
    const detail = result.idleReason || 'Runtime initialization cancelled.';
    terminalProfileSessionStore.setSessionStatus(sessionId, 'stopped', detail);
    return { ok: false, stage: 'stopped', detail };
  }

  terminalProfileSessionStore.setSessionStatus(sessionId, 'ready', null, {
    runtimeGeneration: session.runtimeGeneration,
  });
  return { ok: true, stage: result.stage };
}

export async function cancelQueuedConsoleRuntime(sessionId: string): Promise<void> {
  const session = terminalProfileSessionStore.getSession(sessionId);
  if (!session) return;
  projectStartupCoordinator.cancelTarget(session.projectId, session.targetId);
  terminalProfileSessionStore.setSessionStatus(sessionId, 'stopped', 'Initialization cancelled by user.');
}

function buildNativeRequest(
  session: UnifiedConsoleSession,
  rawInput: string,
  options?: { overrideMode?: NativeExecutionRequest['mode']; entryFile?: string },
): NativeExecutionRequest {
  if (session.profileId === 'jq') {
    const base: NativeExecutionRequest = {
      mode: 'script',
      jqFilter: rawInput,
      jqFlags: session.jqFlags,
      cwd: session.rootDir || undefined,
    };
    if (session.jqInputMode === 'inline') {
      base.jqInputJson = session.jqInlineJson || '{}';
    } else if (session.jqInputPath) {
      base.jqInputPath = session.jqInputPath;
    }
    return base;
  }

  if (options?.overrideMode === 'script' && options.entryFile) {
    return {
      mode: 'script',
      entryFile: options.entryFile,
      cwd: session.rootDir || undefined,
    };
  }

  if (session.profileId === 'swi-prolog') {
    return {
      mode: 'query',
      query: rawInput,
      code: rawInput,
      cwd: session.rootDir || undefined,
    };
  }

  return {
    mode: 'repl',
    code: rawInput,
    namespaceId: session.namespaceId,
    cwd: session.rootDir || undefined,
  };
}

function appendNativeResult(
  sessionId: string,
  expectedGen: number,
  res: NativeExecutionResult,
  profileId: UnifiedConsoleSession['profileId'],
): void {
  if (res.stdout) {
    const outText =
      profileId === 'jq' && !res.stderr && res.stdout.trim()
        ? res.stdout.trimEnd()
        : res.stdout;
    terminalProfileSessionStore.appendEntry(sessionId, 'stdout', outText, expectedGen);
  }
  if (res.cellExpressionResult !== undefined && res.cellExpressionResult !== null && res.cellExpressionResult !== '') {
    terminalProfileSessionStore.appendEntry(sessionId, 'result', String(res.cellExpressionResult), expectedGen);
  }
  if (res.stderr) {
    terminalProfileSessionStore.appendEntry(sessionId, 'stderr', res.stderr.trimEnd(), expectedGen);
  } else if (!res.ok && res.error) {
    terminalProfileSessionStore.appendEntry(sessionId, 'stderr', res.error, expectedGen);
  }
}

export async function executeConsoleInput(
  sessionId: string,
  rawInput: string,
  options?: { overrideMode?: NativeExecutionRequest['mode']; entryFile?: string; displayLabel?: string },
): Promise<{ ok: boolean; queued?: boolean; error?: string }> {
  const session = terminalProfileSessionStore.getSession(sessionId);
  if (!session || session.disposed) {
    return { ok: false, error: 'Session is closed.' };
  }
  if (session.readOnly) {
    return { ok: false, error: 'This output session is read-only.' };
  }
  if (session.pendingRequestId !== null) {
    return { ok: false, error: 'Session is busy running another command.' };
  }

  const trimmed = rawInput.trim();
  if (!trimmed && !options?.entryFile) {
    return { ok: true };
  }

  const trust = runtimeTrustRegistry.canExecute(session.projectId);
  if (!trust.allowed) {
    const reason = trust.reason || 'Execution blocked until project is trusted.';
    terminalProfileSessionStore.setSessionStatus(sessionId, 'awaiting_trust', reason);
    terminalProfileSessionStore.appendEntry(sessionId, 'stderr', reason);
    return { ok: false, error: reason };
  }

  // Client-side JSON syntax validation for jq inline input (keeps error crisp without losing filter)
  if (session.profileId === 'jq' && session.jqInputMode === 'inline') {
    const candidateJson = (session.jqInlineJson || '{}').trim();
    try {
      JSON.parse(candidateJson);
    } catch (err) {
      const msg = `Invalid JSON input: ${err instanceof Error ? err.message : String(err)}`;
      terminalProfileSessionStore.recordHistory(sessionId, trimmed);
      terminalProfileSessionStore.appendEntry(sessionId, 'stdin', trimmed);
      terminalProfileSessionStore.appendEntry(sessionId, 'stderr', msg);
      return { ok: false, error: msg };
    }
  }

  const reqId = requestSeq++;
  const expectedGen = session.runtimeGeneration;

  terminalProfileSessionStore.recordHistory(sessionId, options?.displayLabel || rawInput);
  terminalProfileSessionStore.appendEntry(
    sessionId,
    'stdin',
    options?.displayLabel || rawInput,
    expectedGen,
  );
  terminalProfileSessionStore.setSessionStatus(sessionId, 'busy', null, {
    pendingRequestId: reqId,
    exitCode: null,
  });

  // Ensure target runtime is active through FEATURE-011 scheduler first
  const targets = projectStartupCoordinator.getProjectTargets(session.projectId);
  const currentTarget = targets.find((t) => t.targetId === session.targetId);
  const isTargetReady =
    currentTarget && (currentTarget.stage === 'ready' || currentTarget.stage === 'running');

  if (!isTargetReady) {
    const initRes = await initializeConsoleRuntime(sessionId);
    if (!isResponseStillValid(sessionId, expectedGen, reqId)) {
      return { ok: false, error: 'Session closed or restarted during initialization.' };
    }
    if (!initRes.ok) {
      terminalProfileSessionStore.setSessionStatus(
        sessionId,
        initRes.stage === 'queued' || initRes.stage === 'waiting_resources'
          ? initRes.stage
          : initRes.stage === 'awaiting_trust'
            ? 'awaiting_trust'
            : initRes.stage === 'stopped'
              ? 'stopped'
              : 'error',
        initRes.detail ?? null,
        { pendingRequestId: null },
      );
      return {
        ok: false,
        queued: initRes.stage === 'queued' || initRes.stage === 'waiting_resources',
        error: initRes.detail,
      };
    }
    terminalProfileSessionStore.setSessionStatus(sessionId, 'busy', null, {
      pendingRequestId: reqId,
    });
  }

  try {
    const request = buildNativeRequest(session, rawInput, options);
    const res = await projectStartupCoordinator.executeNativeTarget(
      session.projectId,
      session.targetId,
      request,
    );

    if (!isResponseStillValid(sessionId, expectedGen, reqId)) {
      return { ok: false, error: 'Discarded stale response from previous session generation.' };
    }

    appendNativeResult(sessionId, expectedGen, res, session.profileId);

    const postTarget = projectStartupCoordinator
      .getProjectTargets(session.projectId)
      .find((t) => t.targetId === session.targetId);
    const nextStatus =
      postTarget?.stage === 'queued' || postTarget?.stage === 'waiting_resources'
        ? postTarget.stage
        : postTarget?.stage === 'stopped' || postTarget?.stage === 'cancelled'
          ? 'disconnected'
          : 'ready';

    terminalProfileSessionStore.setSessionStatus(sessionId, nextStatus, null, {
      pendingRequestId: null,
      exitCode: res.exitCode,
    });

    return { ok: res.ok, error: res.ok ? undefined : (res.error || res.stderr || undefined) };
  } catch (err) {
    if (!isResponseStillValid(sessionId, expectedGen, reqId)) {
      return { ok: false, error: 'Session closed during execution.' };
    }
    const msg = err instanceof Error ? err.message : String(err);
    terminalProfileSessionStore.appendEntry(sessionId, 'stderr', msg, expectedGen);
    terminalProfileSessionStore.setSessionStatus(sessionId, 'error', msg, {
      pendingRequestId: null,
      exitCode: 1,
    });
    return { ok: false, error: msg };
  }
}

export async function resetPythonConsoleNamespace(sessionId: string): Promise<boolean> {
  const session = terminalProfileSessionStore.getSession(sessionId);
  if (!session || session.disposed) return false;
  const newGen = terminalProfileSessionStore.bumpGeneration(sessionId, true);
  let cleared = false;
  try {
    cleared = await nativeRuntimeManager.resetPythonNamespace(
      session.projectId,
      session.targetId,
      session.namespaceId,
    );
  } catch {
    cleared = false;
  }
  terminalProfileSessionStore.appendEntry(
    sessionId,
    'system',
    cleared
      ? 'Interpreter namespace reset. Variables and imports in this console were cleared.'
      : 'Interpreter namespace rotated. Next execution starts with clean session variables.',
    newGen,
  );
  terminalProfileSessionStore.setSessionStatus(sessionId, 'ready', null, {
    pendingRequestId: null,
    exitCode: null,
  });
  return true;
}

export async function restartConsoleRuntime(sessionId: string): Promise<boolean> {
  const session = terminalProfileSessionStore.getSession(sessionId);
  if (!session || session.disposed) return false;
  const newGen = terminalProfileSessionStore.bumpGeneration(sessionId, true);
  terminalProfileSessionStore.setSessionStatus(
    sessionId,
    'initializing',
    'Restarting runtime worker (previous interpreter state is cleared)...',
    { pendingRequestId: null },
  );
  terminalProfileSessionStore.appendEntry(
    sessionId,
    'system',
    'Restarting runtime worker. Previous in-memory state does not survive worker restart.',
    newGen,
  );

  const res = await projectStartupCoordinator.restartTarget(session.projectId, session.targetId);
  const latest = terminalProfileSessionStore.getSession(sessionId);
  if (!latest || latest.disposed || latest.runtimeGeneration !== newGen) {
    return false;
  }

  if (!res || res.stage === 'failed' || res.stage === 'queued' || res.stage === 'waiting_resources') {
    const detail = res?.error?.message || res?.resourceReason || 'Runtime restart failed.';
    terminalProfileSessionStore.setSessionStatus(
      sessionId,
      res?.stage === 'queued' || res?.stage === 'waiting_resources' ? res.stage : 'error',
      detail,
      { pendingRequestId: null },
    );
    return false;
  }

  terminalProfileSessionStore.setSessionStatus(sessionId, 'ready', null, {
    pendingRequestId: null,
    exitCode: null,
  });
  terminalProfileSessionStore.appendEntry(
    sessionId,
    'system',
    `${session.title} worker restarted and ready.`,
    newGen,
  );
  return true;
}

export async function interruptConsoleExecution(sessionId: string): Promise<boolean> {
  const session = terminalProfileSessionStore.getSession(sessionId);
  if (!session || session.disposed) return false;
  const newGen = terminalProfileSessionStore.bumpGeneration(sessionId, true);
  nativeRuntimeManager.cancelTarget(session.projectId, session.targetId);
  terminalProfileSessionStore.setSessionStatus(
    sessionId,
    'stopped',
    'Execution interrupted (worker terminated). Previous interpreter state was lost; click Reconnect to resume.',
    { pendingRequestId: null },
  );
  terminalProfileSessionStore.appendEntry(
    sessionId,
    'system',
    'Interrupted execution by terminating the runtime worker. Unrelated runtimes were not affected. Click Reconnect to start a fresh interpreter.',
    newGen,
  );
  return true;
}
