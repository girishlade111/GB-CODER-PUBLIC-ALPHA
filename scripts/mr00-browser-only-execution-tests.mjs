/**
 * MR-00 Targeted Verification Suite — Browser-Only Execution Foundation
 *
 * Verifies:
 * 1. Permanent browser-only execution policy & typed errors
 * 2. Remote execution blocking & endpoint detection
 * 3. Legacy E2B removal (files, dependency, lockfile, barrel exports, server/vite 410 guards)
 * 4. Unified runtime trust authorization & stale consent invalidation (source, revision, config)
 * 5. AI TerminalAdapter authorization, path traversal rejection, and secret redaction
 * 6. NativeRuntimeManager trust gating across activateProject, execute, and reset
 * 7. Preservation of existing local runtime detection & generic sandboxTerminal seam
 * 8. Future runtime licensing metadata validation contract
 *
 * Usage: node scripts/mr00-browser-only-execution-tests.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = resolve(process.cwd());
const tempDir = mkdtempSync(join(tmpdir(), 'gbcoder-mr00-'));

// Stub minimal browser globals so runtimeTrust / webcontainerService / nativeRuntime load safely in Node.
const memoryStorage = new Map();
globalThis.localStorage = {
  getItem: (k) => (memoryStorage.has(k) ? memoryStorage.get(k) : null),
  setItem: (k, v) => memoryStorage.set(k, String(v)),
  removeItem: (k) => memoryStorage.delete(k),
  clear: () => memoryStorage.clear(),
};
globalThis.window = {
  localStorage: globalThis.localStorage,
  location: { href: 'https://code.ladestack.in/app/?trust=true&trusted=1&autoRun=1', search: '?trust=true&trusted=1&autoRun=1', origin: 'https://code.ladestack.in' },
  crossOriginIsolated: false,
  isSecureContext: true,
};

async function bundleAndImport(entrySource, fileName) {
  const outfile = join(tempDir, fileName);
  const stubWebContainerPlugin = {
    name: 'stub-webcontainer-api',
    setup(build) {
      build.onResolve({ filter: /^@webcontainer\/api$/ }, () => ({
        path: 'webcontainer-stub',
        namespace: 'stub',
      }));
      build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
        contents: `
          export class WebContainer {
            static async boot() {
              throw new Error('WebContainer unavailable in Node test environment');
            }
          }
        `,
        loader: 'js',
      }));
    },
  };
  await esbuild.build({
    stdin: {
      contents: entrySource,
      resolveDir: ROOT,
      sourcefile: fileName,
      loader: 'ts',
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    outfile,
    plugins: [stubWebContainerPlugin],
    logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href);
}

const modules = await bundleAndImport(
  `
  export * from './src/services/runtime/executionPolicy.ts';
  export * from './src/services/webcontainer/runtimeTrust.ts';
  export { TerminalAdapter } from './src/services/ai/tools/terminalAdapter.ts';
  export {
    nativeRuntimeManager,
    detectNativeRuntimeFromFiles,
  } from './src/services/nativeRuntime/nativeRuntimeManager.ts';
  export { sandboxTerminal } from './src/services/sandboxTerminal.ts';
  export { sanitizeRuntimeErrorMessage } from './src/services/webcontainer/webcontainerService.ts';
  `,
  'mr00-bundle.mjs',
);

const {
  EXECUTION_MODE,
  REMOTE_EXECUTION_ALLOWED,
  RuntimePolicyError,
  assertBrowserOnlyExecution,
  isRemoteExecutionEndpoint,
  createUnsupportedRuntimeError,
  createRuntimeUnavailableError,
  isAuthorizedWorkspacePath,
  sanitizeRuntimeEnv,
  redactRuntimeSecrets,
  authorizeExecution,
  RUNTIME_LICENSING_POLICY_NOTES,
  validateRuntimeRegistrationMetadata,
  runtimeTrustRegistry,
  computeExecutionConfigHash,
  TerminalAdapter,
  nativeRuntimeManager,
  detectNativeRuntimeFromFiles,
  sandboxTerminal,
  sanitizeRuntimeErrorMessage,
} = modules;

after(() => {
  TerminalAdapter.setMockRunner(null);
  nativeRuntimeManager.dispose();
  runtimeTrustRegistry.clear();
  rmSync(tempDir, { recursive: true, force: true });
});

describe('MR-00 — Browser-Only Execution Foundation', () => {
  test('1. Execution policy permanently enforces browser-only mode', () => {
    assert.equal(EXECUTION_MODE, 'browser-only');
    assert.equal(REMOTE_EXECUTION_ALLOWED, false);
    assert.throws(
      () => assertBrowserOnlyExecution('e2b provision'),
      (err) => err instanceof RuntimePolicyError && err.code === 'REMOTE_EXECUTION_DISABLED' && err.recoverable === false,
    );
  });

  test('2. Remote execution endpoint detection catches legacy routes and allows non-execution APIs', () => {
    assert.equal(isRemoteExecutionEndpoint('/api/sandbox/create'), true);
    assert.equal(isRemoteExecutionEndpoint('/api/sandbox/exec'), true);
    assert.equal(isRemoteExecutionEndpoint('api/sandbox/start'), true);
    assert.equal(isRemoteExecutionEndpoint('https://code.ladestack.in/api/sandbox/logs'), true);
    assert.equal(isRemoteExecutionEndpoint('https://api.e2b.dev/sandboxes'), true);
    assert.equal(isRemoteExecutionEndpoint('/api/ai'), false);
    assert.equal(isRemoteExecutionEndpoint('/api/share'), false);
    assert.equal(isRemoteExecutionEndpoint('https://cdn.jsdelivr.net/pyodide/v0.27.8/full/'), false);
  });

  test('3. Typed unsupported and unavailable runtime errors', () => {
    const unsupported = createUnsupportedRuntimeError('rust');
    assert.equal(unsupported instanceof RuntimePolicyError, true);
    assert.equal(unsupported.code, 'UNSUPPORTED_RUNTIME');
    assert.equal(unsupported.recoverable, false);
    assert.match(unsupported.message, /does not fall back to remote servers/i);

    const unavailable = createRuntimeUnavailableError('webcontainer', 'COOP/COEP missing');
    assert.equal(unavailable instanceof RuntimePolicyError, true);
    assert.equal(unavailable.code, 'RUNTIME_UNAVAILABLE');
    assert.equal(unavailable.recoverable, true);
  });

  test('4. authorizeExecution blocks remote-exec, passive auto-detect, and path traversal', () => {
    const remoteRes = authorizeExecution({ projectId: 'p1', intent: 'remote-exec' });
    assert.equal(remoteRes.allowed, false);
    assert.equal(remoteRes.errorCode, 'REMOTE_EXECUTION_DISABLED');

    const detectRes = authorizeExecution({ projectId: 'p1', intent: 'auto-detect' });
    assert.equal(detectRes.allowed, false);

    assert.equal(isAuthorizedWorkspacePath('src/app'), true);
    assert.equal(isAuthorizedWorkspacePath('.'), true);
    assert.equal(isAuthorizedWorkspacePath('../secret'), false);
    assert.equal(isAuthorizedWorkspacePath('/etc/passwd'), false);
    assert.equal(isAuthorizedWorkspacePath('C:\\Windows\\System32'), false);
    assert.equal(isAuthorizedWorkspacePath('a\0b'), false);

    const pathRes = authorizeExecution({ projectId: 'p1', intent: 'terminal', targetPath: '../../etc' });
    assert.equal(pathRes.allowed, false);
    assert.equal(pathRes.errorCode, 'EXECUTION_DENIED_UNAUTHORIZED_PATH');
  });

  test('5. Runtime trust enforces consent, ignores URL params, and invalidates stale consent', () => {
    runtimeTrustRegistry.clear();
    const filesV1 = [
      { path: 'package.json', content: JSON.stringify({ name: 'demo', scripts: { postinstall: 'echo hi' } }), language: 'json' },
    ];
    const projectId = 'gh-untrusted-1';

    // Even though window.location has ?trust=true&trusted=1&autoRun=1, untrusted repo stays blocked.
    const blocked = authorizeExecution({
      projectId,
      intent: 'install',
      files: filesV1,
      trustLevel: 'untrusted',
      importSource: { repoFullName: 'org/repo', commitSha: 'aaa111' },
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.errorCode, 'EXECUTION_DENIED_UNTRUSTED');
    assert.equal(blocked.useIgnoreScripts, true);

    // Grant scoped consent.
    runtimeTrustRegistry.grantConsent(projectId, {
      source: 'org/repo',
      sourceRevision: 'aaa111',
      executionConfigHash: computeExecutionConfigHash(filesV1),
    });
    const allowed = authorizeExecution({
      projectId,
      intent: 'user-run',
      files: filesV1,
      trustLevel: 'untrusted',
      importSource: { repoFullName: 'org/repo', commitSha: 'aaa111' },
    });
    assert.equal(allowed.allowed, true);

    // Config change invalidates consent.
    const filesV2 = [
      { path: 'package.json', content: JSON.stringify({ name: 'demo', scripts: { postinstall: 'curl evil' } }), language: 'json' },
    ];
    const staleConfig = authorizeExecution({
      projectId,
      intent: 'user-run',
      files: filesV2,
      trustLevel: 'untrusted',
      importSource: { repoFullName: 'org/repo', commitSha: 'aaa111' },
    });
    assert.equal(staleConfig.allowed, false);
    assert.equal(staleConfig.errorCode, 'EXECUTION_DENIED_CONSENT_STALE');

    // Re-grant then verify source repo change invalidates consent even when recordTrustLevel is omitted.
    runtimeTrustRegistry.grantConsent(projectId, {
      source: 'org/repo',
      sourceRevision: 'aaa111',
      executionConfigHash: computeExecutionConfigHash(filesV2),
    });
    const staleSource = authorizeExecution({
      projectId,
      intent: 'native-run',
      files: filesV2,
      importSource: { repoFullName: 'evil/fork', commitSha: 'aaa111' },
    });
    assert.equal(staleSource.allowed, false);
    assert.equal(staleSource.errorCode, 'EXECUTION_DENIED_CONSENT_STALE');

    // Re-grant then verify commitSha change invalidates consent.
    runtimeTrustRegistry.grantConsent(projectId, {
      source: 'evil/fork',
      sourceRevision: 'aaa111',
      executionConfigHash: computeExecutionConfigHash(filesV2),
    });
    const staleRev = authorizeExecution({
      projectId,
      intent: 'native-run',
      files: filesV2,
      importSource: { repoFullName: 'evil/fork', commitSha: 'bbb222' },
    });
    assert.equal(staleRev.allowed, false);
    assert.equal(staleRev.errorCode, 'EXECUTION_DENIED_CONSENT_STALE');
  });

  test('6. AI TerminalAdapter enforces trust, rejects traversal cwd, and redacts secrets', async () => {
    runtimeTrustRegistry.clear();
    const untrustedId = 'ai-untrusted-proj';
    runtimeTrustRegistry.setTrust(untrustedId, 'untrusted', { userConsented: false });

    const denied = await TerminalAdapter.executeCommand({
      projectId: untrustedId,
      command: 'echo hello',
    });
    assert.equal(denied.success, false);
    assert.equal(denied.errorCode, 'PERMISSION_DENIED');

    const trustedId = 'ai-trusted-proj';
    runtimeTrustRegistry.setTrust(trustedId, 'trusted', { userConsented: true });

    const badCwd = await TerminalAdapter.executeCommand({
      projectId: trustedId,
      command: 'ls',
      cwd: '../../etc',
    });
    assert.equal(badCwd.success, false);
    assert.equal(badCwd.errorCode, 'PATH_TRAVERSAL');

    TerminalAdapter.setMockRunner(async () => ({
      exitCode: 0,
      stdout: 'ghp_123456789012345678901234567890123456 e2b_secretkey123456789 sb_secret_abcdefghijklmnop Bearer abc.def.ghi',
      stderr: '',
    }));
    const ok = await TerminalAdapter.executeCommand({
      projectId: trustedId,
      command: 'echo test',
    });
    assert.equal(ok.success, true);
    assert.equal(ok.result.stdout.includes('ghp_123456'), false);
    assert.equal(ok.result.stdout.includes('e2b_secretkey'), false);
    assert.equal(ok.result.stdout.includes('sb_secret_'), false);
    assert.equal(ok.result.stdout.includes('abc.def.ghi'), false);
    TerminalAdapter.setMockRunner(null);
  });

  test('7. Secret env sanitization and runtime error redaction', () => {
    const clean = sanitizeRuntimeEnv({
      NODE_ENV: 'development',
      PORT: '5173',
      GITHUB_TOKEN: 'secret',
      GH_TOKEN: 'secret',
      E2B_API_KEY: 'e2b_123',
      SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_xyz',
      OPENAI_API_KEY: 'sk-123',
      USER_COOKIE: 'sid=1',
      UNDEFINED_VAR: undefined,
    });
    assert.deepEqual(clean, { NODE_ENV: 'development', PORT: '5173' });

    const redacted = sanitizeRuntimeErrorMessage('Failed with e2b_abcdef12345678 and ghp_abcdefghijklmnopqrstuvwxyz0123456789');
    assert.equal(redacted.includes('e2b_abcdef'), false);
    assert.equal(redacted.includes('ghp_abcdef'), false);
    assert.match(redactRuntimeSecrets('https://example.com?token=mysecretvalue&ok=1'), /token=\[REDACTED\]/);
  });

  test('8. NativeRuntimeManager blocks untrusted activateProject, stale execute, and untrusted reset', async () => {
    runtimeTrustRegistry.clear();
    const projectId = 'native-untrusted';
    const pyFilesV1 = [{ path: 'main.py', content: 'print(1)', language: 'python' }];

    await nativeRuntimeManager.activateProject({
      projectId,
      runtimeId: 'python',
      files: pyFilesV1,
      trustLevel: 'untrusted',
      autoRun: true,
    });
    const snap1 = nativeRuntimeManager.getSnapshot();
    assert.equal(snap1.status, 'idle');
    assert.match(snap1.stageLabel, /trust approval/i);

    // Untrusted reset must stay blocked and not initialize worker.
    await nativeRuntimeManager.reset(pyFilesV1);
    const snapReset = nativeRuntimeManager.getSnapshot();
    assert.equal(snapReset.status, 'idle');
    assert.match(snapReset.stageLabel, /trust approval/i);

    // Grant consent for v1, then mutate execution-relevant file (package.json) and verify execute() blocks.
    const pkgV1 = [
      { path: 'package.json', content: '{"name":"py","scripts":{"a":"1"}}', language: 'json' },
      ...pyFilesV1,
    ];
    runtimeTrustRegistry.grantConsent(projectId, {
      source: 'org/py',
      sourceRevision: 'rev1',
      executionConfigHash: computeExecutionConfigHash(pkgV1),
    });
    const pkgV2 = [
      { path: 'package.json', content: '{"name":"py","scripts":{"a":"evil"}}', language: 'json' },
      ...pyFilesV1,
    ];
    const execRes = await nativeRuntimeManager.execute({}, pkgV2);
    assert.equal(execRes.ok, false);
    assert.equal(execRes.exitCode, 1);
    assert.match(execRes.error || execRes.stderr, /untrusted|consent/i);
  });

  test('9. Legacy E2B files, dependency, and barrel exports are removed; local seams preserved', () => {
    assert.equal(existsSync(join(ROOT, 'api/sandbox')), false);
    assert.equal(existsSync(join(ROOT, 'src/services/sandbox/sandboxSession.ts')), false);
    assert.equal(existsSync(join(ROOT, 'src/components/sandbox/SandboxPanel.tsx')), false);

    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    assert.equal(pkg.dependencies?.e2b, undefined);
    assert.equal(pkg.devDependencies?.e2b, undefined);

    const lockText = readFileSync(join(ROOT, 'package-lock.json'), 'utf8');
    assert.equal(/"node_modules\/e2b"/.test(lockText), false);

    const barrel = readFileSync(join(ROOT, 'src/features/fullstack/fullstackFeature.ts'), 'utf8');
    assert.equal(barrel.includes('SandboxPanel'), false);
    assert.equal(barrel.includes('sandboxSession'), false);
    assert.equal(barrel.includes('E2B_KEY_STORAGE'), false);
    assert.equal(barrel.includes('VSCodeMode'), true);

    const viteCfg = readFileSync(join(ROOT, 'vite.config.ts'), 'utf8');
    assert.match(viteCfg, /REMOTE_EXECUTION_DISABLED/);
    assert.match(viteCfg, /410/);

    const serverCfg = readFileSync(join(ROOT, 'server/index.js'), 'utf8');
    assert.match(serverCfg, /REMOTE_EXECUTION_DISABLED/);
    assert.match(serverCfg, /410/);

    // Preserved local terminal seam & passive native detection
    assert.equal(typeof sandboxTerminal.setConnector, 'function');
    assert.equal(sandboxTerminal.isAvailable(), false);
    assert.equal(detectNativeRuntimeFromFiles([{ path: 'main.py', content: 'print(1)', language: 'python' }]), 'python');
    assert.equal(detectNativeRuntimeFromFiles([{ path: 'index.php', content: '<?php', language: 'php' }]), 'php');
    assert.equal(detectNativeRuntimeFromFiles([{ path: 'wp-config.php', content: '<?php', language: 'php' }]), 'wordpress');
    assert.equal(detectNativeRuntimeFromFiles([{ path: 'query.jq', content: '.', language: 'plaintext' }]), 'jq');
  });

  test('10. Future runtime licensing metadata validation & WebContainer review flag', () => {
    const missing = validateRuntimeRegistrationMetadata({ runtimeId: 'ruby' });
    assert.equal(missing.valid, false);
    assert.ok(missing.missing.includes('licenseSpdx'));
    assert.ok(missing.missing.includes('commercialUseStatus'));

    const valid = validateRuntimeRegistrationMetadata({
      runtimeId: 'python',
      upstreamSource: 'https://github.com/pyodide/pyodide',
      pinnedVersion: '0.27.8',
      licenseSpdx: 'MPL-2.0',
      commercialUseStatus: 'approved',
      redistributionStatus: 'cdn-fetched',
      browserCompatibility: ['Chromium', 'Firefox', 'Safari'],
      limitations: ['No native C extensions outside Pyodide wheels'],
      integrityRequirement: 'Pinned immutable version URL on jsDelivr',
    });
    assert.equal(valid.valid, true);
    assert.equal(valid.missing.length, 0);

    const wcReview = RUNTIME_LICENSING_POLICY_NOTES.unresolvedReviews.find(
      (item) => item.dependency === '@webcontainer/api',
    );
    assert.ok(wcReview);
    assert.equal(wcReview.status, 'review-required');
  });
});
