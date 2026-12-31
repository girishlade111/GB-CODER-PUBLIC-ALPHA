import assert from 'node:assert/strict';
import { build } from 'esbuild';

const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
};
globalThis.window = {
  localStorage, setTimeout, clearTimeout, crypto: globalThis.crypto,
  addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
};
const bundle = await build({
  stdin: {
    contents: `
      export { webcontainerService } from './src/services/webcontainer/webcontainerService.ts';
      export { dependencySyncCoordinator } from './src/services/runtime/dependencySyncCoordinator.ts';
    `,
    resolveDir: process.cwd(), loader: 'ts',
  },
  bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'error',
  external: ['@lmnr-ai/lmnr'],
});
const { webcontainerService: service, dependencySyncCoordinator: coordinator } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`);

const projectId = 'f013-process-owner';
const files = [{ path: 'package.json', content: '{"dependencies":{"clsx":"2.1.1"}}' }];
service.activeProjectId = projectId;
service.instance = { fs: { readdir: async () => ['react'] } };
service.recordInstallComplete('old-unverified-fingerprint');
assert.equal(await service.isDependenciesInstalled(), false, 'A populated directory/cache is not graph evidence');
console.log('PASS cached fingerprint and unrelated installed modules remain unverified');

coordinator.setContext({ projectId, files });
coordinator.observeManifestBaseline({ projectId, files });
coordinator.notifyTerminalInput(projectId, 'interactive', 'npm install\r');
let spawned = 0;
service.spawnAgentProcess = async () => { spawned++; return { exitPromise: Promise.resolve(0) }; };
const events = [];
const unsubscribe = service.subscribePackageProcesses((event) => events.push(event));
await assert.rejects(service.runCommand('npm', ['install'], undefined, { projectId }), /still owns/);
assert.equal(spawned, 0);
assert.equal(events.length, 0);
assert.equal(coordinator.isScopeLocked(projectId, 'node', ''), false);
console.log('PASS structured install cannot bypass interactive ownership; rejected path releases scope lock');

coordinator.notifyTerminalSessionClosed(projectId, 'interactive');
assert.deepEqual(await service.runCommand('npm', ['install'], undefined, { projectId }), { exitCode: 0 });
assert.equal(spawned, 1);
assert.deepEqual(events.map((event) => event.phase), ['start', 'complete']);
assert.equal(events[0].operationId, events[1].operationId);
assert.equal(events[1].exitCode, 0);
console.log('PASS explicit shell close allows one structured operation with correlated real exit');

service.spawnAgentProcess = async () => { throw new Error('spawn unavailable'); };
await assert.rejects(service.runCommand('npm', ['install'], undefined, { projectId }), /spawn unavailable/);
assert.equal(events.at(-1).exitCode, -1);
assert.equal(coordinator.isScopeLocked(projectId, 'node', ''), false);
unsubscribe();
coordinator.clearProject(projectId);
console.log('PASS spawn failure publishes failure and releases ownership lock');
