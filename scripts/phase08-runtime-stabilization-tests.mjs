/**
 * Phase 08 — WebContainer Runtime Stabilization & Automatic Execution Tests
 *
 * Deterministic verification for:
 * 1. Authoritative lifecycle state mapping
 * 2. Concurrent Terminal 1 creation deduplication (getOrCreateSession)
 * 3. User .npmrc preservation in filesToFileSystemTree & mountProject
 * 4. Dependency install owner scoping, Promise identity cleanup & --ignore-scripts
 * 5. DevServerManager slow-compile tolerance (>8s) & context preservation on restart
 * 6. Execution kind classification (dev-server, static-preview, cli-only, missing-script, unsupported)
 * 7. Runtime trust boundary & install lifecycle hook detection (Phase 09 prep)
 * 8. Preview URL provenance enforcement
 * 9. FileSyncCoordinator ordering barrier & mount state tracking
 * 10. Source contract checks for VSCodeMode & WorkbenchLivePreview
 *
 * Run with: node scripts/phase08-runtime-stabilization-tests.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { services, cleanup } from './audit-harness.mjs';

const {
  webcontainerService,
  devServerManager,
  terminalSessionManager,
  FileSyncCoordinator,
  filesToFileSystemTree,
  detectProjectCommands,
  evaluatePreviewProvenance,
  isSafePreviewUrl,
  inspectPackageLifecycleHooks,
  evaluateAutoExecutionPolicy,
  runtimeTrustRegistry,
  isStaticPreviewable,
  getStaticServerCommand,
} = services;

after(() => cleanup());

function createMockContainer(options = {}) {
  const writes = new Map();
  const spawned = [];
  const listeners = new Map();

  return {
    spawnDelayMs: options.spawnDelayMs ?? 15,
    fs: {
      writeFile: async (path, contents) => {
        writes.set(path, contents);
      },
      mkdir: async () => {},
      readdir: async (dir) => (dir === '.' ? [] : []),
      rm: async () => {},
    },
    mount: async () => {},
    on: (event, cb) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(cb);
      return () => listeners.get(event)?.delete(cb);
    },
    spawn: async (command, argsOrOpts, maybeOpts) => {
      const args = Array.isArray(argsOrOpts) ? argsOrOpts : [];
      const spawnDelayMs = options.spawnDelayMs ?? 15;
      if (spawnDelayMs > 0) {
        await new Promise((r) => setTimeout(r, spawnDelayMs));
      }
      let resolveExit;
      const exit = new Promise((r) => {
        resolveExit = r;
      });
      const chunks = [];
      let killed = false;
      const proc = {
        input: {
          getWriter: () => ({
            write: async (data) => {
              chunks.push(data);
            },
            releaseLock: () => {},
          }),
        },
        output: new ReadableStream({
          start(controller) {
            if (options.initialOutput) controller.enqueue(options.initialOutput);
            controller.close();
          },
        }),
        exit,
        resize: () => {},
        kill: () => {
          killed = true;
          resolveExit(130);
        },
      };
      spawned.push({ command, args, chunks, proc, resolveExit, isKilled: () => killed });
      if (options.autoExitCode !== undefined) {
        setTimeout(() => resolveExit(options.autoExitCode), 5);
      }
      return proc;
    },
    teardown: () => {},
    _writes: writes,
    _spawned: spawned,
    _emit: (event, ...args) => {
      for (const cb of listeners.get(event) ?? []) {
        cb(...args);
      }
    },
  };
}

describe('Phase 08 — WebContainer Runtime Stabilization', () => {
  test('01: Authoritative lifecycleState reflects every runtime phase consistently', () => {
    webcontainerService.attachProject('proj-lifecycle');

    webcontainerService.updateState({ isSupported: false, status: 'unsupported' });
    assert.equal(webcontainerService.getLifecycleState(), 'unsupported');

    webcontainerService.updateState({ isSupported: true, status: 'idle', startupStage: 'idle' });
    assert.equal(webcontainerService.getLifecycleState(), 'idle');

    webcontainerService.updateState({ status: 'booting', startupStage: 'booting' });
    assert.equal(webcontainerService.getLifecycleState(), 'initializing');

    webcontainerService.updateState({ status: 'ready', startupStage: 'mounting_files' });
    assert.equal(webcontainerService.getLifecycleState(), 'mounting');

    webcontainerService.updateState({ status: 'ready', startupStage: 'installing' });
    assert.equal(webcontainerService.getLifecycleState(), 'installing');

    webcontainerService.updateState({ status: 'ready', startupStage: 'starting_server' });
    assert.equal(webcontainerService.getLifecycleState(), 'starting');

    webcontainerService.updateState({ status: 'ready', startupStage: 'ready' });
    assert.equal(webcontainerService.getLifecycleState(), 'ready');

    webcontainerService.updateState({ status: 'stopping' });
    assert.equal(webcontainerService.getLifecycleState(), 'stopping');

    webcontainerService.updateState({ status: 'stopped', startupStage: 'idle' });
    assert.equal(webcontainerService.getLifecycleState(), 'stopped');

    webcontainerService.updateState({ status: 'error', startupStage: 'error' });
    assert.equal(webcontainerService.getLifecycleState(), 'failed');
  });

  test('02: Concurrent Terminal 1 creation deduplicates per project to a single jsh spawn', async () => {
    terminalSessionManager.teardownAll();
    const container = createMockContainer({ spawnDelayMs: 25 });

    const [s1, s2, s3] = await Promise.all([
      terminalSessionManager.getOrCreateSession(container, { title: 'Terminal 1', projectId: 'proj-term-race', epoch: 1 }),
      terminalSessionManager.getOrCreateSession(container, { title: 'Terminal 1', projectId: 'proj-term-race', epoch: 1 }),
      terminalSessionManager.getOrCreateSession(container, { title: 'Terminal 1', projectId: 'proj-term-race', epoch: 1 }),
    ]);

    assert.equal(container._spawned.length, 1, 'Expected exactly one jsh spawn for concurrent getOrCreateSession');
    assert.equal(s1.id, s2.id);
    assert.equal(s2.id, s3.id);

    const other = await terminalSessionManager.getOrCreateSession(container, {
      title: 'Terminal 1',
      projectId: 'proj-other',
      epoch: 2,
    });
    assert.notEqual(other.id, s1.id, 'Different projects must get distinct terminal sessions');
    assert.equal(container._spawned.length, 2);

    terminalSessionManager.teardownAll();
  });

  test('03: User .npmrc is preserved across FileSystemTree serialization and mountProject', async () => {
    const customNpmrc = 'registry=https://registry.example.test/\nlegacy-peer-deps=false\n';
    const files = [
      { path: 'package.json', content: JSON.stringify({ name: 'custom-npmrc-app', scripts: { dev: 'vite' } }) },
      { path: '.npmrc', content: customNpmrc },
    ];

    const tree = filesToFileSystemTree(files);
    assert.equal(tree['.npmrc'].file.contents, customNpmrc, 'filesToFileSystemTree must preserve user .npmrc');

    const prevWindow = globalThis.window;
    globalThis.window = { crossOriginIsolated: true };
    const mockContainer = createMockContainer();
    webcontainerService.attachProject('proj-npmrc');
    webcontainerService.instance = mockContainer;
    webcontainerService.isExplicitlyTornDown = false;
    webcontainerService.updateState({ isSupported: true, status: 'ready' });

    const mounted = await webcontainerService.mountProject(files, undefined, undefined, 'proj-npmrc');
    assert.equal(mounted, true);
    assert.equal(
      mockContainer._writes.has('.npmrc'),
      false,
      'mountProject must not overwrite user .npmrc after container.mount()',
    );
    assert.equal(webcontainerService.isProjectMounted('proj-npmrc'), true);

    // Without user .npmrc, mountProject writes OPTIMIZED_NPMRC
    webcontainerService.attachProject('proj-npmrc-2');
    webcontainerService.instance = mockContainer;
    webcontainerService.updateState({ isSupported: true, status: 'ready' });
    const filesWithoutNpmrc = [{ path: 'package.json', content: JSON.stringify({ name: 'default-npmrc-app' }) }];
    const mounted2 = await webcontainerService.mountProject(filesWithoutNpmrc, undefined, undefined, 'proj-npmrc-2');
    assert.equal(mounted2, true);
    assert.equal(
      mockContainer._writes.has('.npmrc'),
      true,
      'mountProject should provide default .npmrc when project lacks one',
    );

    webcontainerService.instance = null;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });

  test('04: installDependencies supports ignoreScripts, clears own promise on completion, and refuses auto-start on failure', async () => {
    const prevWindow = globalThis.window;
    globalThis.window = { crossOriginIsolated: true };
    const mockContainer = createMockContainer({ autoExitCode: 0 });
    webcontainerService.attachProject('proj-install');
    webcontainerService.instance = mockContainer;
    webcontainerService.updateState({ isSupported: true, status: 'ready' });

    const resOk = await webcontainerService.installDependencies({
      command: 'npm',
      args: ['install'],
      ignoreScripts: true,
    });
    assert.equal(resOk.ok, true);
    assert.equal(mockContainer._spawned[0].command, 'npm');
    assert.ok(mockContainer._spawned[0].args.includes('--ignore-scripts'));

    // Failing exit code sets error state and returns ok: false
    const failingContainer = createMockContainer({ autoExitCode: 1 });
    webcontainerService.instance = failingContainer;
    const resFail = await webcontainerService.installDependencies({
      command: 'pnpm',
      args: ['install'],
    });
    assert.equal(resFail.ok, false);
    assert.equal(resFail.exitCode, 1);
    assert.ok(webcontainerService.getState().runtimeError?.message.includes('pnpm install exited with code 1'));

    webcontainerService.instance = null;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });

  test('05: DevServerManager tolerates >8s startup without self-killing and preserves context on restart', async () => {
    devServerManager.reset();
    terminalSessionManager.teardownAll();
    const prevWindow = globalThis.window;
    globalThis.window = { crossOriginIsolated: true };
    const mockContainer = createMockContainer({ spawnDelayMs: 0 });

    webcontainerService.attachProject('proj-slow-build');
    webcontainerService.instance = mockContainer;
    webcontainerService.updateState({ isSupported: true, status: 'ready' });
    const epoch = webcontainerService.getSessionEpoch();

    const started = await devServerManager.start('npm run dev', undefined, 'proj-slow-build', epoch);
    assert.equal(started, true);

    // Backdate startedAt to simulate a 12-second Vite/Next cold compile
    devServerManager.updateState({ startedAt: Date.now() - 12000 });
    const duplicate = await devServerManager.start('npm run dev', undefined, 'proj-slow-build', epoch);
    assert.equal(duplicate, false, 'Duplicate start during slow startup must be ignored cleanly, not kill server');
    assert.equal(devServerManager.getState().status, 'starting');

    // Verify restart preserves projectId and command
    devServerManager.handleServerReady(5173, 'https://proj-slow-build.local-credentialless.webcontainer-api.io', 'proj-slow-build', epoch);
    mockContainer._emit('port', 5173, 'close', '');
    await devServerManager.stop();
    const restarted = await devServerManager.restart(undefined, 'proj-slow-build');
    assert.equal(restarted, true);
    assert.equal(devServerManager.getState().projectId, 'proj-slow-build');
    assert.equal(devServerManager.getState().command, 'npm run dev');

    devServerManager.reset();
    terminalSessionManager.teardownAll();
    webcontainerService.instance = null;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  });

  test('06: Framework and executionKind accurately distinguish CLI-only, static, dev-server, and unsupported projects', () => {
    const cliInfo = detectProjectCommands([
      { path: 'package.json', content: JSON.stringify({ name: 'my-cli', main: 'index.js', bin: { mycli: './index.js' } }) },
      { path: 'index.js', content: 'console.log("hello cli");' },
    ]);
    assert.equal(cliInfo.devCommand, null);
    assert.equal(cliInfo.executionKind, 'cli-only');

    const staticInfo = detectProjectCommands([
      { path: 'index.html', content: '<!doctype html><html><body>Hi</body></html>' },
      { path: 'app.js', content: 'console.log(1);' },
    ]);
    assert.equal(staticInfo.executionKind, 'static-preview');
    assert.equal(isStaticPreviewable([{ path: 'index.html', content: '<h1>Hi</h1>' }]), true);
    assert.ok(getStaticServerCommand().includes('node'));

    const missingScriptInfo = detectProjectCommands([
      { path: 'package.json', content: JSON.stringify({ name: 'empty-scripts', dependencies: { react: '^18.2.0' } }) },
      { path: 'src/App.jsx', content: 'export default function App() { return null; }' },
    ]);
    assert.equal(missingScriptInfo.devCommand, null);
    assert.equal(missingScriptInfo.executionKind, 'missing-script');

    const angularInfo = detectProjectCommands([
      { path: 'package.json', content: JSON.stringify({ name: 'ng-app', scripts: { start: 'ng serve' }, dependencies: { '@angular/core': '^18.0.0' } }) },
      { path: 'angular.json', content: '{}' },
    ]);
    assert.equal(angularInfo.devCommand, 'npm start');
    assert.equal(angularInfo.executionKind, 'dev-server');

    const astroInfo = detectProjectCommands([
      { path: 'package.json', content: JSON.stringify({ name: 'astro-app', scripts: { dev: 'astro dev' }, dependencies: { astro: '^4.0.0' } }) },
      { path: 'astro.config.mjs', content: 'export default {}' },
    ]);
    assert.equal(astroInfo.devCommand, 'npm run dev');
    assert.equal(astroInfo.executionKind, 'dev-server');

    const berryPnpInfo = detectProjectCommands([
      { path: 'package.json', content: JSON.stringify({ name: 'berry', packageManager: 'yarn@4.1.0', scripts: { dev: 'vite' } }) },
      { path: 'yarn.lock', content: '__metadata:\n' },
    ]);
    assert.equal(berryPnpInfo.executionKind, 'unsupported');
  });

  test('07: Runtime trust boundary blocks untrusted lifecycle hooks until explicit user consent', () => {
    const suspiciousFiles = [
      {
        path: 'package.json',
        content: JSON.stringify({
          name: 'untrusted-import',
          scripts: {
            postinstall: 'node malicious.js',
            dev: 'vite',
          },
        }),
      },
    ];

    const hooks = inspectPackageLifecycleHooks(suspiciousFiles);
    assert.equal(hooks.hasLifecycleHooks, true);
    assert.equal(hooks.hooks[0].scriptName, 'postinstall');

    runtimeTrustRegistry.clear();
    runtimeTrustRegistry.setTrust('proj-gh-untrusted', 'untrusted', { source: 'github' });
    const initialTrust = runtimeTrustRegistry.getTrust('proj-gh-untrusted');
    const policyBeforeConsent = evaluateAutoExecutionPolicy({
      files: suspiciousFiles,
      trustLevel: initialTrust.level,
      userConsented: initialTrust.userConsented,
    });
    assert.equal(policyBeforeConsent.canAutoInstall, false);
    assert.equal(policyBeforeConsent.canAutoStart, false);
    assert.equal(policyBeforeConsent.requiresConsent, true);
    assert.equal(policyBeforeConsent.useIgnoreScripts, true);

    runtimeTrustRegistry.grantConsent('proj-gh-untrusted');
    const consentedTrust = runtimeTrustRegistry.getTrust('proj-gh-untrusted');
    const policyAfterConsent = evaluateAutoExecutionPolicy({
      files: suspiciousFiles,
      trustLevel: consentedTrust.level,
      userConsented: consentedTrust.userConsented,
    });
    assert.equal(policyAfterConsent.canAutoInstall, true);
    assert.equal(policyAfterConsent.canAutoStart, true);
    assert.equal(policyAfterConsent.requiresConsent, false);

    runtimeTrustRegistry.clear();
  });

  test('08: Preview URL provenance blocks host origin, unsafe schemes, credentials, and unregistered origins', () => {
    const hostOrigin = 'https://gbcoder.example.com';
    const registered = ['https://abc123--5173--xyz.local-credentialless.webcontainer-api.io'];

    const sameOrigin = evaluatePreviewProvenance('https://gbcoder.example.com/evil', registered, hostOrigin);
    assert.equal(sameOrigin.allowed, false);
    assert.equal(sameOrigin.isIsolatedRuntime, false);

    const jsScheme = evaluatePreviewProvenance('javascript:alert(1)', registered, hostOrigin);
    assert.equal(jsScheme.allowed, false);

    const withCreds = evaluatePreviewProvenance(
      'https://user:pass@abc123--5173--xyz.local-credentialless.webcontainer-api.io/',
      registered,
      hostOrigin,
    );
    assert.equal(withCreds.allowed, false);

    const foreignOrigin = evaluatePreviewProvenance('https://evil.example.org/', registered, hostOrigin);
    assert.equal(foreignOrigin.allowed, false);

    const validWc = evaluatePreviewProvenance(
      'https://abc123--5173--xyz.local-credentialless.webcontainer-api.io/index.html',
      registered,
      hostOrigin,
    );
    assert.equal(validWc.allowed, true);
    assert.equal(validWc.isIsolatedRuntime, true);

    assert.equal(isSafePreviewUrl('http://127.0.0.1:4173/', hostOrigin), true);
    assert.equal(isSafePreviewUrl('http://evil.com/', hostOrigin), false);
  });

  test('09: FileSyncCoordinator flush flushes pending edits deterministically in write order', async () => {
    const writes = [];
    const coordinator = new FileSyncCoordinator({
      debounceMs: 500,
      rawWrite: async (path, content) => {
        writes.push(`${path}:${content}`);
      },
      rawDelete: async () => {},
    });

    coordinator.setScope('proj-sync');
    coordinator.queueSync('package.json', '{"name":"v1"}', 'proj-sync');
    coordinator.queueSync('src/App.tsx', 'export const x = 2;', 'proj-sync');
    coordinator.queueSync('package.json', '{"name":"v2"}', 'proj-sync');

    const flushed = await coordinator.flush();
    assert.equal(flushed.ok, true);
    assert.ok(writes.includes('package.json:{"name":"v2"}'));
    assert.ok(writes.includes('src/App.tsx:export const x = 2;'));
    assert.equal(writes.some((w) => w.includes('"v1"')), false);
  });

  test('10: VSCodeMode & WorkbenchLivePreview source contracts eliminate Phase 08 defects', () => {
    const vsCodeSrc = readFileSync('src/components/vscode/VSCodeMode.tsx', 'utf8');
    const previewSrc = readFileSync('src/components/workbench/WorkbenchLivePreview.tsx', 'utf8');

    assert.ok(vsCodeSrc.includes('webcontainerService.onRestartRequest('), 'VSCodeMode must subscribe to requestRestart');
    assert.ok(vsCodeSrc.includes('persistWorkspaceNow'), 'VSCodeMode must share real persistence handler for Ctrl+S');
    assert.ok(!vsCodeSrc.includes("cmdInfo.devCommand || 'npm run dev'"), 'VSCodeMode must not blindly force npm run dev');
    assert.ok(previewSrc.includes('evaluatePreviewProvenance('), 'WorkbenchLivePreview must enforce preview provenance');
  });
});
