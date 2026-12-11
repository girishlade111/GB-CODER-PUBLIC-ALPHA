/**
 * Phase 10 — Direct GitHub URLs, Duplicate Prevention, Trust Enforcement & Badges Tests
 *
 * Run with: node scripts/phase10-direct-github-routes-tests.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import JSZip from 'jszip';

const outdir = mkdtempSync(join(tmpdir(), 'gb-phase10-test-'));

after(() => {
  try {
    rmSync(outdir, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
});

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => void map.clear(),
    key: (i) => Array.from(map.keys())[i] ?? null,
    get length() {
      return map.size;
    },
  };
}

globalThis.window = globalThis.window || {
  localStorage: makeStorage(),
  sessionStorage: makeStorage(),
  location: { pathname: '/', search: '', origin: 'https://code.ladestack.in' },
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
};
globalThis.localStorage = globalThis.window.localStorage;
globalThis.sessionStorage = globalThis.window.sessionStorage;

async function bundleAndLoad(entryRelativePath, outfileName) {
  const outfile = join(outdir, outfileName);
  await build({
    entryPoints: [entryRelativePath],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href);
}

const appRoutes = await bundleAndLoad('src/utils/appRoutes.ts', 'appRoutes.mjs');
const openInGbCoder = await bundleAndLoad('src/services/import/openInGbCoder.ts', 'openInGbCoder.mjs');
const directFlow = await bundleAndLoad('src/services/import/directGitHubFlow.ts', 'directGitHubFlow.mjs');
const runtimeTrust = await bundleAndLoad('src/services/webcontainer/runtimeTrust.ts', 'runtimeTrust.mjs');
const terminalAdapter = await bundleAndLoad('src/services/ai/tools/terminalAdapter.ts', 'terminalAdapter.mjs');
const publicImport = await bundleAndLoad('src/services/import/publicGitHubImport.ts', 'publicGitHubImport.mjs');
const webcontainerMod = await bundleAndLoad('src/services/webcontainer/webcontainerService.ts', 'webcontainerService.mjs');
const devServerMod = await bundleAndLoad('src/services/webcontainer/devServerManager.ts', 'devServerManager.mjs');

describe('Phase 10: Direct GitHub Route Parsing', () => {
  test('parses /github/owner/repo and strips .git suffix', () => {
    const basic = appRoutes.parseAppRoute('/github/mdn/beginner-html-site-styled', '');
    assert.equal(basic.kind, 'github-import');
    assert.equal(basic.target.owner, 'mdn');
    assert.equal(basic.target.repo, 'beginner-html-site-styled');
    assert.equal(basic.target.repoFullName, 'mdn/beginner-html-site-styled');
    assert.equal(basic.target.sourceUrl, 'https://github.com/mdn/beginner-html-site-styled');

    const withGit = appRoutes.parseAppRoute('/github/octocat/hello-world.git', '');
    assert.equal(withGit.kind, 'github-import');
    assert.equal(withGit.target.repo, 'hello-world');
    assert.equal(withGit.target.repoFullName, 'octocat/hello-world');
  });

  test('parses /tree/branch including encoded slash branches and subdirectories', () => {
    const branchRoute = appRoutes.parseAppRoute('/github/owner/repo/tree/main', '');
    assert.equal(branchRoute.kind, 'github-import');
    assert.equal(branchRoute.target.sourceUrl, 'https://github.com/owner/repo/tree/main');

    const slashEncoded = appRoutes.parseAppRoute(
      '/github/owner/repo/tree/feat%2Fauth/examples/demo',
      '',
    );
    assert.equal(slashEncoded.kind, 'github-import');
    assert.equal(slashEncoded.target.ref, 'feat/auth');
    assert.equal(slashEncoded.target.subdirectory, 'examples/demo');
    assert.equal(slashEncoded.target.sourceUrl, 'https://github.com/owner/repo');

    const slashUnencoded = appRoutes.parseAppRoute(
      '/github/owner/repo/tree/feat/auth/examples/demo',
      '',
    );
    assert.equal(slashUnencoded.kind, 'github-import');
    assert.equal(
      slashUnencoded.target.sourceUrl,
      'https://github.com/owner/repo/tree/feat/auth/examples/demo',
    );
  });

  test('parses ?ref=branch|tag|commitSHA and &path=subdir query parameters', () => {
    const refTag = appRoutes.parseAppRoute('/github/owner/repo', '?ref=v2.4.0');
    assert.equal(refTag.kind, 'github-import');
    assert.equal(refTag.target.ref, 'v2.4.0');

    const sha = appRoutes.parseAppRoute(
      '/github/owner/repo',
      '?ref=0123456789abcdef0123456789abcdef01234567&path=examples%2Fdemo',
    );
    assert.equal(sha.kind, 'github-import');
    assert.equal(sha.target.ref, '0123456789abcdef0123456789abcdef01234567');
    assert.equal(sha.target.subdirectory, 'examples/demo');
  });

  test('ignores untrusted query parameters that try to request consent or autorun', () => {
    const route = appRoutes.parseAppRoute(
      '/github/owner/repo',
      '?ref=main&trust=1&userConsented=true&autorun=1',
    );
    assert.equal(route.kind, 'github-import');
    assert.equal(Object.hasOwn(route.target, 'trust'), false);
    assert.equal(Object.hasOwn(route.target, 'userConsented'), false);
    assert.equal(Object.hasOwn(route.target, 'autorun'), false);
  });

  test('rejects missing segments, traversal, unsupported subpaths, and bad encoding', () => {
    const badInputs = [
      ['/github', ''],
      ['/github/only-owner', ''],
      ['/github/../evil/repo', ''],
      ['/github/owner/repo/blob/main/index.html', ''],
      ['/github/owner/repo', '?path=../../secret'],
      ['/github/owner/repo/tree/../evil', ''],
      ['/github/%E0%A4%A/repo', ''],
    ];
    for (const [p, s] of badInputs) {
      const parsed = appRoutes.parseAppRoute(p, s);
      assert.equal(parsed.kind, 'github-invalid', `Expected ${p}${s} to be invalid`);
    }
  });
});

describe('Phase 10: Duplicate Prevention, Single-Flight & Cancellation', () => {
  test('findMatchingImportedProject reuses existing copy for matching repo/ref/subdir without cross-ref collisions', () => {
    const projects = [
      {
        id: 'proj-1',
        name: 'demo-main',
        editorStyle: 'vscode',
        projectType: 'react',
        entry: 'index.html',
        createdAt: 100,
        lastOpenedAt: 200,
        importSource: {
          provider: 'github-public',
          importKind: 'public-snapshot',
          repoFullName: 'Owner/Repo',
          ref: 'main',
          commitSha: 'aaaa1111',
          subdirectory: 'examples/demo',
          importedAt: 200,
        },
      },
      {
        id: 'proj-2',
        name: 'demo-root',
        editorStyle: 'vscode',
        projectType: 'react',
        entry: 'index.html',
        createdAt: 100,
        lastOpenedAt: 300,
        importSource: {
          provider: 'github-public',
          importKind: 'public-snapshot',
          repoFullName: 'Owner/Repo',
          ref: 'dev',
          commitSha: 'bbbb2222',
          importedAt: 300,
        },
      },
    ];

    const exact = directFlow.findMatchingImportedProject(projects, {
      repoFullName: 'owner/repo',
      ref: 'main',
      subdirectory: '/examples/demo/',
    });
    assert.equal(exact?.id, 'proj-1');

    const bySha = directFlow.findMatchingImportedProject(projects, {
      repoFullName: 'owner/repo',
      commitSha: 'bbbb2222',
    });
    assert.equal(bySha?.id, 'proj-2');

    const wrongSubdir = directFlow.findMatchingImportedProject(projects, {
      repoFullName: 'owner/repo',
      ref: 'main',
      subdirectory: 'other/dir',
    });
    assert.equal(wrongSubdir, null);
  });

  test('SingleFlightDirectImportController deduplicates StrictMode remounts and cancels on real unmount', async () => {
    const ctrl = new directFlow.SingleFlightDirectImportController();
    let invocations = 0;
    let abortedObserved = false;

    const task = (signal) =>
      new Promise((resolve, reject) => {
        invocations += 1;
        signal.addEventListener('abort', () => {
          abortedObserved = true;
          reject(new Error('aborted'));
        });
        setTimeout(() => resolve({ ok: true, count: invocations }), 35);
      });

    // StrictMode mount 1 -> unmount 1 -> synchronous mount 2 on same key
    const first = ctrl.run('owner/repo::main::', task);
    first.release();
    const second = ctrl.run('owner/repo::main::', task);

    const [res1, res2] = await Promise.all([first.promise, second.promise]);
    assert.equal(invocations, 1);
    assert.equal(abortedObserved, false);
    assert.deepEqual(res1, res2);
    second.release();

    // Real unmount/navigation cancellation
    let cancelledAborted = false;
    const third = ctrl.run('owner/repo::other::', (signal) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => {
          cancelledAborted = true;
          reject(new Error('ABORTED'));
        });
      }),
    );
    third.release();
    await assert.rejects(third.promise, /ABORTED/);
    assert.equal(cancelledAborted, true);
  });

  test('tracks interrupted direct-import session markers and non-colliding copy names', () => {
    const key = directFlow.buildDirectImportRequestKey({
      repoFullName: 'octo/app',
      ref: 'main',
      subdirectory: 'packages/web',
    });
    directFlow.markDirectImportInFlight(key, 'octo/app');
    const interrupted = directFlow.readInterruptedDirectImport(key);
    assert.equal(interrupted?.repoFullName, 'octo/app');
    directFlow.clearDirectImportInFlight(key);
    assert.equal(directFlow.readInterruptedDirectImport(key), null);

    const copyName = directFlow.buildNonCollidingImportName('my-app', [{ name: 'my-app' }]);
    assert.equal(copyName, 'my-app (2)');
  });
});

describe('Phase 10: Execution Trust Enforcement & Decompression Bounds', () => {
  test('blocks AI terminal adapter, WebContainer installs/spawns/terminals, and dev server before consent', async () => {
    const projId = 'phase10-untrusted-proj';
    runtimeTrust.runtimeTrustRegistry.setTrust(projId, 'untrusted', {
      source: 'untrusted/repo',
      sourceRevision: 'deadbeef',
      userConsented: false,
    });

    assert.equal(runtimeTrust.runtimeTrustRegistry.canExecute(projId).allowed, false);

    // Sync trust across reload simulation
    const reloaded = runtimeTrust.runtimeTrustRegistry.syncProjectTrust({
      projectId: projId,
      recordTrustLevel: 'untrusted',
      source: 'untrusted/repo',
      sourceRevision: 'deadbeef',
      files: [{ path: 'package.json', content: '{"scripts":{"postinstall":"echo pwn"}}', language: 'json' }],
    });
    assert.equal(reloaded.userConsented, false);

    // AI TerminalAdapter must block before spawning
    const aiCmd = await terminalAdapter.TerminalAdapter.executeCommand({
      projectId: projId,
      command: 'npm install',
    });
    assert.equal(aiCmd.success, false);
    assert.equal(aiCmd.errorCode, 'PERMISSION_DENIED');

    // WebContainerManager & DevServerManager must block attached untrusted project
    webcontainerMod.webcontainerService.attachProject(projId);
    const installRes = await webcontainerMod.webcontainerService.installDependencies();
    assert.equal(installRes.ok, false);
    await assert.rejects(
      webcontainerMod.webcontainerService.spawnAgentProcess('npm', ['run', 'dev']),
      /Execution blocked/,
    );
    await assert.rejects(
      webcontainerMod.webcontainerService.createTerminalSession({ projectId: projId }),
      /Execution blocked/,
    );
    const devStart = await devServerMod.devServerManager.start('npm run dev', undefined, projId);
    assert.equal(devStart, false);

    // After explicit consent, execution is permitted
    runtimeTrust.runtimeTrustRegistry.grantConsent(projId, {
      source: 'untrusted/repo',
      sourceRevision: 'deadbeef',
    });
    assert.equal(runtimeTrust.runtimeTrustRegistry.canExecute(projId).allowed, true);
    webcontainerMod.webcontainerService.detachProject();
  });

  test('rejects archive exceeding extracted-size limit before inflation', async () => {
    const zip = new JSZip();
    // Create 30 entries each ~1.8 MB = ~54 MB uncompressed > 50 MB limit
    const chunk = Buffer.alloc(1_850_000, 'a');
    for (let i = 0; i < 30; i += 1) {
      zip.file(`repo-main/file-${i}.txt`, chunk);
    }
    const archiveBytes = new Uint8Array(await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }));
    await assert.rejects(
      publicImport.extractGitHubZipArchive(archiveBytes, { stripTopLevelFolder: true }),
      (err) => err?.code === 'ARCHIVE_BOMB',
    );
  });
});

describe('Phase 10: Open in GB Coder Links & SVG README Badges', () => {
  test('generates latest-ref and pinned-commit URLs, Markdown, and HTML badges', () => {
    const latest = openInGbCoder.buildOpenInGbCoderSnippets({
      repoFullName: 'mdn/beginner-html-site-styled',
      ref: 'feat/demo',
      commitSha: '0123456789abcdef',
      subdirectory: 'examples/app',
      mode: 'latest',
    });
    assert.equal(
      latest.url,
      'https://code.ladestack.in/github/mdn/beginner-html-site-styled?ref=feat%2Fdemo&path=examples%2Fapp',
    );
    assert.equal(latest.badgeUrl, 'https://code.ladestack.in/badges/open-in-gbcoder.svg');
    assert.match(latest.markdownBadge, /^\[\!\[Open in GB Coder\]\(https:\/\/code\.ladestack\.in\/badges\/open-in-gbcoder\.svg\)\]\(https:\/\/code\.ladestack\.in\/github\/mdn\/beginner-html-site-styled\?ref=feat%2Fdemo&path=examples%2Fapp\)$/);
    assert.match(latest.htmlBadge, /<a href="https:\/\/code\.ladestack\.in\/github\/mdn\/beginner-html-site-styled\?ref=feat%2Fdemo&amp;path=examples%2Fapp"/);

    const pinned = openInGbCoder.buildOpenInGbCoderSnippets({
      repoFullName: 'mdn/beginner-html-site-styled',
      ref: 'main',
      commitSha: '9988776655443322',
      mode: 'pinned',
      origin: 'https://custom.gbcoder.example',
    });
    assert.equal(
      pinned.url,
      'https://custom.gbcoder.example/github/mdn/beginner-html-site-styled?ref=9988776655443322',
    );
    assert.equal(pinned.badgeUrl, 'https://custom.gbcoder.example/badges/open-in-gbcoder.svg');
  });

  test('renders lightweight branded SVG badge without emoji or script tags', () => {
    const svgPath = join(process.cwd(), 'public', 'badges', 'open-in-gbcoder.svg');
    assert.equal(existsSync(svgPath), true);
    const svg = readFileSync(svgPath, 'utf8');
    assert.match(svg, /^<svg\b/);
    assert.match(svg, /Open in/);
    assert.match(svg, /GB Coder/);
    assert.equal(/<script/i.test(svg), false);
    assert.ok(svg.length < 2048);
  });
});
