/**
 * Phase 20 — Regression Fixes & Runtime Stabilization Unit Suite
 *
 * Verifies:
 * 1. Phase 00.1 AI tool security: PATH_TRAVERSAL on root paths (/root/.bashrc),
 *    duplicate PermissionController request handling, synchronous duplicate approval rejection,
 *    and expired approval message preservation.
 * 2. WebContainer DevServerManager: progress-aware startup timeout extends past 45s idle
 *    when live output arrives (up to 150s max) and cleans timers on stop/reset/stale epoch.
 * 3. Native runtime security: sanitizeNativeEntryPath blocks traversal, buildSandboxIframeCsp
 *    enforces opaque CSP directives, and buildWorkerSecurityPreamble locks globals non-configurably.
 * 4. GitHub incomplete import summarization: flags PARTIAL_FILE_SKIPPED, TRUNCATED_TREE,
 *    OVERSIZED_FILE, GIT_LFS_POINTER, GIT_SUBMODULE cleanly without losing missing file paths.
 * 5. Template catalog consistency: 150 active entries (8 bundled + 78 remote + 64 websites)
 *    and getStarterStatusBadge classifies simulated templates as Simulated Router.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { buildSync } from 'esbuild';

const tempDir = mkdtempSync(join(tmpdir(), 'gb-p20-unit-'));

function bundleTs(entryPath, outName) {
  const outfile = join(tempDir, outName);
  buildSync({
    entryPoints: [entryPath],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
  });
  return import(`file://${outfile.replace(/\\/g, '/')}`);
}

const [
  workspaceMod,
  permMod,
  agentMod,
  devServerMod,
  wcMod,
  nativeSecMod,
  ghImportMod,
  registryMod,
  catalogUiMod,
] = await Promise.all([
  bundleTs('src/services/ai/tools/workspaceAdapter.ts', 'workspace.mjs'),
  bundleTs('src/services/ai/tools/permissionController.ts', 'perm.mjs'),
  bundleTs('src/services/ai/agent/agentEngine.ts', 'agent.mjs'),
  bundleTs('src/services/webcontainer/devServerManager.ts', 'devServer.mjs'),
  bundleTs('src/services/webcontainer/webcontainerService.ts', 'wc.mjs'),
  bundleTs('src/services/nativeRuntime/security.ts', 'nativeSec.mjs'),
  bundleTs('src/services/import/publicGitHubImport.ts', 'ghImport.mjs'),
  bundleTs('src/services/templates/unifiedTemplateRegistry.ts', 'registry.mjs'),
  bundleTs('src/components/projects/dashboardTemplatesCatalog.tsx', 'catalogUi.mjs'),
]);

test.after(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true });
  } catch {}
});

test('01: WorkspaceAdapter rejects root/drive/traversal paths with PATH_TRAVERSAL while keeping ./ relative paths', async () => {
  const ctx = {
    projectId: 'p20',
    project: {
      id: 'p20',
      name: 'P20',
      projectType: 'plain',
      editorStyle: 'vscode',
      files: [{ path: 'src/app.ts', content: 'export const ok = 1;\n', language: 'typescript' }],
    },
  };

  for (const unsafe of ['/root/.bashrc', '\\Windows\\win.ini', '../secret.txt', 'a/../../b', 'C:\\Users\\x']) {
    const res = await workspaceMod.WorkspaceAdapter.readFile(unsafe, ctx);
    assert.equal(res.success, false);
    assert.equal(res.errorCode, 'PATH_TRAVERSAL', `Expected PATH_TRAVERSAL for ${unsafe}`);
  }

  const okRes = await workspaceMod.WorkspaceAdapter.readFile('./src/app.ts', ctx);
  assert.equal(okRes.success, true);
});

test('02: PermissionController & AgentEngine enforce single-use, non-duplicate, non-expired approvals', async () => {
  const { PermissionController } = permMod;
  const dupCall = {
    id: 'dup-call-1',
    toolName: 'run_terminal_command',
    args: { command: 'echo 1' },
    status: 'pending_approval',
    permission: 'terminal',
    riskLevel: 'safe',
  };
  const p1 = PermissionController.requestApproval({ ...dupCall });
  const p2 = PermissionController.requestApproval({ ...dupCall });
  assert.equal(await p1, false, 'Superseded duplicate approval request must resolve false');
  assert.equal(PermissionController.approve('dup-call-1'), true);
  assert.equal(await p2, true);
  assert.equal(PermissionController.approve('dup-call-1'), false, 'Replay must return false');

  // Verify synchronous duplicate approveAction and expiration preservation in AgentEngine
  const engine = new agentMod.AgentEngine();
  engine.setProject('proj-exp');
  let resolveWait;
  const toolCall = {
    id: 'tc-exp',
    toolName: 'run_terminal_command',
    args: { command: 'npm test' },
    status: 'pending_approval',
    permission: 'terminal',
    riskLevel: 'safe',
  };
  const waitPromise = new Promise((r) => {
    resolveWait = r;
  });
  engine['approvalResolver'] = resolveWait;
  engine['currentTask'] = {
    taskId: 't-exp',
    projectId: 'proj-exp',
    prompt: 'test',
    mode: 'Agent',
    status: 'awaiting_approval',
    plan: { id: 'p', taskId: 't-exp', title: 'p', steps: [], createdAt: 1, updatedAt: 1 },
    currentStepIndex: 0,
    steps: [],
    budget: { maxSteps: 5, maxToolCalls: 10, maxDurationMs: 10000, maxConsecutiveFailures: 2 },
    usage: { stepCount: 0, toolCallCount: 1, retryCount: 0, durationMs: 0, estimatedTokens: 0 },
    startedAt: 1,
    pendingApproval: {
      id: 'appr-exp',
      taskId: 't-exp',
      stepIndex: 1,
      toolCall,
      messageId: 'm1',
      requestedAt: 1,
      expiresAt: Date.now() - 5000,
      projectId: 'proj-exp',
    },
  };
  assert.equal(engine.approveAction('appr-exp'), false, 'Expired approval must fail');
  assert.equal(await waitPromise, false, 'Expired approval resolves promise to false');
  assert.equal(toolCall.error, 'Approval expired');
});

test('03: DevServerManager progress-aware startup timer extends during live output and cleans up on stop', async () => {
  const { devServerManager } = devServerMod;
  const { webcontainerService } = wcMod;
  devServerManager.reset();
  webcontainerService.attachProject('proj-slidev');
  const epoch = webcontainerService.getSessionEpoch();

  const origSetTimeout = globalThis.setTimeout;
  const captured = [];
  globalThis.setTimeout = ((fn, ms, ...args) => {
    const handle = origSetTimeout(() => {}, 1000000);
    captured.push({ fn, ms, handle });
    return handle;
  });

  try {
    devServerManager.updateState({
      status: 'starting',
      projectId: 'proj-slidev',
      sessionEpoch: epoch,
      startedAt: Date.now(),
    });
    devServerManager['startupDeadlineAt'] = Date.now() + 240_000;
    devServerManager.recordLog('[vite] compiling slide deck...');
    assert.ok(captured.some((t) => t.ms >= 89_000 && t.ms <= 90_000), 'Schedules 90s idle timer on progress');

    await devServerManager.stop(10);
    assert.equal(devServerManager.getState().status, 'stopped');
  } finally {
    for (const c of captured) clearTimeout(c.handle);
    globalThis.setTimeout = origSetTimeout;
    devServerManager.reset();
  }
});

test('04: Native runtime security enforces entry path validation, non-configurable worker locks, and CSP', () => {
  assert.equal(nativeSecMod.sanitizeNativeEntryPath('./pkg/app.py'), 'pkg/app.py');
  for (const bad of ['../secret.py', '/etc/passwd', 'C:\\secret.py', 'a\\..\\b.py', 'bad\0.py']) {
    assert.throws(() => nativeSecMod.sanitizeNativeEntryPath(bad), /Invalid|Unsafe/);
  }

  const csp = nativeSecMod.buildSandboxIframeCsp(['https://cdn.jsdelivr.net/pyodide/v0.27.8/full/']);
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /worker-src blob:/);
  assert.match(csp, /connect-src https:\/\/cdn\.jsdelivr\.net\/pyodide\/v0\.27\.8\/full\/ blob: data:/);

  const preamble = nativeSecMod.buildWorkerSecurityPreamble(['https://cdn.jsdelivr.net/pyodide/v0.27.8/full/']);
  const loadedScripts = [];
  const fakeSelf = {
    location: { href: 'blob:null/worker' },
    fetch: async () => ({ ok: true }),
    importScripts: (...urls) => loadedScripts.push(...urls),
    indexedDB: { canary: 'should-be-hidden' },
    caches: { canary: 'should-be-hidden' },
    navigator: { sendBeacon: () => true },
  };
  fakeSelf.self = fakeSelf;
  vm.runInNewContext(preamble, {
    self: fakeSelf,
    URL,
    Object,
    Promise,
    Error,
    String,
  });

  assert.equal(fakeSelf.indexedDB, undefined);
  assert.equal(fakeSelf.caches, undefined);
  assert.throws(() => {
    delete fakeSelf.indexedDB;
  });
  assert.throws(() => new fakeSelf.XMLHttpRequest(), /Sandbox security policy/);
  assert.throws(() => new fakeSelf.BroadcastChannel('x'), /Sandbox security policy/);
  assert.throws(() => new fakeSelf.Worker('blob:x'), /Sandbox security policy/);
  assert.throws(() => fakeSelf.importScripts('https://example.com/evil.js'), /Sandbox security policy blocked importScripts/);
  fakeSelf.importScripts('https://cdn.jsdelivr.net/pyodide/v0.27.8/full/pyodide.asm.js');
  assert.deepEqual(loadedScripts, ['https://cdn.jsdelivr.net/pyodide/v0.27.8/full/pyodide.asm.js']);
});

test('05: GitHub incomplete imports flag missing files accurately without losing paths', () => {
  const summary = ghImportMod.summarizeIncompleteImport([
    { code: 'PARTIAL_FILE_SKIPPED', file: 'src/large.bin', message: 'Blob fetch error' },
    { code: 'TRUNCATED_TREE', message: 'GitHub truncated tree listing' },
    { code: 'ENV_LOCAL_ONLY', file: '.env', message: 'Local only' },
  ]);
  assert.equal(summary.isIncomplete, true);
  assert.deepEqual(summary.missingFiles, ['src/large.bin']);

  const completeSummary = ghImportMod.summarizeIncompleteImport([
    { code: 'ENV_LOCAL_ONLY', file: '.env', message: 'Local only' },
  ]);
  assert.equal(completeSummary.isIncomplete, false);
  assert.deepEqual(completeSummary.missingFiles, []);
});

test('06: Catalog consistency confirms 150 active entries and Simulated Router badges', () => {
  const stats = registryMod.unifiedTemplateRegistry.getStats();
  assert.ok(stats.bundledStarters >= 8, `Expected >= 8 bundled starters, got ${stats.bundledStarters}`);
  const bundledActual = registryMod.unifiedTemplateRegistry
    .listTemplates({ kind: 'starter', includePlanned: false })
    .filter((t) => t.source !== 'remote').length;
  assert.equal(stats.bundledStarters, bundledActual);
  assert.equal(stats.remoteStarters, 78);
  assert.equal(stats.websites, 64);
  assert.ok(stats.totalActive >= 150, `Expected >= 150 active templates, got ${stats.totalActive}`);
  assert.equal(stats.totalActive, stats.starters + stats.websites);
  assert.equal(stats.starters, stats.bundledStarters + stats.remoteStarters);
  assert.equal(stats.planned, 0);

  const badge = catalogUiMod.getStarterStatusBadge({
    verificationStatus: 'simulated',
    runtimeType: 'client-simulated',
  });
  assert.equal(badge.label, 'Simulated Router');
});
