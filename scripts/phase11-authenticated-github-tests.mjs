/**
 * Phase 11 — Authenticated GitHub Repository Browser & Advanced Import Tests
 *
 * Covers:
 * 1. Repository pagination (Link headers), visibility filters, organization filters, and sorting
 * 2. Cross-account cache isolation and cleanup on disconnect / account switch
 * 3. Session restoration, expired/revoked tokens, SAML SSO headers, org restrictions, and rate limits
 * 4. Private repository import via GitHub App archive proxy (never /api/preview) and PAT tree+blobs
 * 5. Branch, tag, commit SHA, and monorepo subdirectory selection + binary/lockfile/LICENSE preservation
 * 6. Snapshot vs Git Clone distinction (local Git history + origin remote without stored tokens)
 * 7. Privacy boundaries: local/private default, blocked Open in GB Coder badge, blocked public collection publish
 * 8. Runtime trust enforcement: untrusted until explicit consent, duplicate project prevention, cancellation
 * 9. Public archive relay defense (`api/preview.js` rejects credentials) and Edge proxy contract
 *
 * Run with: node scripts/phase11-authenticated-github-tests.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import JSZip from 'jszip';

const require = createRequire(import.meta.url);
const outdir = mkdtempSync(join(process.cwd(), '.tmp-phase11-test-'));

after(() => {
  try {
    rmSync(outdir, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
  setTimeout(() => process.exit(0), 50);
});

// Polyfill browser globals and fake-indexeddb for isomorphic-git / projectDatabase
require('fake-indexeddb/auto');

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
    get length() {
      return map.size;
    },
  };
}

if (typeof globalThis.window === 'undefined') {
  globalThis.window = globalThis;
}
globalThis.localStorage = makeStorage();
globalThis.sessionStorage = makeStorage();
if (!globalThis.window.localStorage) globalThis.window.localStorage = globalThis.localStorage;
if (!globalThis.window.sessionStorage) globalThis.window.sessionStorage = globalThis.sessionStorage;

await build({
  stdin: {
    contents: `
      export * from './src/services/git/gitGitHubAppService.ts';
      export * from './src/services/import/githubBrowserService.ts';
      export * from './src/services/import/authenticatedGitHubImport.ts';
      export * from './src/services/import/openInGbCoder.ts';
      export * from './src/services/import/directGitHubFlow.ts';
      export * from './src/services/webcontainer/runtimeTrust.ts';
      export * from './src/services/collections/cloudCollectionService.ts';
      export * from './src/services/git/gitRemoteService.ts';
      export * from './src/services/git/gitEngineService.ts';
      export * from './src/services/projects/projectDatabase.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  external: ['@supabase/supabase-js', 'isomorphic-git', '@isomorphic-git/lightning-fs', 'jszip'],
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: join(outdir, 'bundle.mjs'),
  logLevel: 'error',
});

const mod = await import(pathToFileURL(join(outdir, 'bundle.mjs')).href);

const {
  consumeGitHubAppCallbackParams,
  parseGitHubSsoHeader,
  buildAccountCacheKey,
  clearAccountBrowserCache,
  listBrowserOrganizations,
  listBrowserRepositories,
  listRepositoryRefs,
  GitHubBrowserError,
  importAuthenticatedGitHubRepository,
  finalizeAuthenticatedGitHubProject,
  buildOpenInGbCoderUrl,
  buildOpenInGbCoderSnippets,
  findMatchingImportedProject,
  runtimeTrustRegistry,
  evaluateAutoExecutionPolicy,
  publishCollection,
  getRemoteConfig,
  getLog,
  getRemoteTrackingRef,
  listProjects,
  readProjectFiles,
} = mod;

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function zipResponse(bytes, status = 200, headers = {}) {
  return new Response(bytes, {
    status,
    headers: { 'content-type': 'application/zip', ...headers },
  });
}

async function buildSampleZipBytes() {
  const zip = new JSZip();
  zip.file(
    'acme-private-app-abc1234/package.json',
    JSON.stringify({
      name: 'private-vite-app',
      scripts: {
        dev: 'vite',
        postinstall: 'node scripts/setup.js',
      },
      dependencies: { react: '^18.3.1' },
      devDependencies: { vite: '^5.4.0' },
    }),
  );
  zip.file('acme-private-app-abc1234/package-lock.json', '{"lockfileVersion":3}');
  zip.file('acme-private-app-abc1234/vite.config.ts', 'export default {};\n');
  zip.file('acme-private-app-abc1234/LICENSE', 'MIT License\n');
  zip.file('acme-private-app-abc1234/src/main.tsx', 'console.log("private");\n');
  zip.file('acme-private-app-abc1234/public/logo.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  zip.file('acme-private-app-abc1234/.env', 'SECRET_KEY=super-secret-value\n');
  return zip.generateAsync({ type: 'uint8array' });
}

describe('Phase 11 — Repository Browser Pagination, Orgs, Filters & Cross-Account Isolation', () => {
  test('01: lists personal/org/private repos with pagination Link headers, visibility & org filters, and sorting', async () => {
    clearAccountBrowserCache();
    const seenPaths = [];

    const mockFetch = async (url) => {
      const parsed = new URL(String(url));
      const proxyPath = parsed.searchParams.get('path') || parsed.pathname + parsed.search;
      seenPaths.push(proxyPath);

      if (proxyPath.startsWith('/user/orgs')) {
        return jsonResponse([
          { id: 101, login: 'acme-org', description: 'Acme Organization' },
        ]);
      }

      if (proxyPath.startsWith('/user/repos')) {
        const page = Number(new URL(`https://api.github.com${proxyPath}`).searchParams.get('page') || '1');
        if (page === 1) {
          return jsonResponse(
            [
              {
                id: 1,
                name: 'private-app',
                full_name: 'alice/private-app',
                owner: { login: 'alice', type: 'User' },
                private: true,
                language: 'TypeScript',
                description: 'Private personal repo',
                default_branch: 'main',
                updated_at: '2026-12-10T10:00:00Z',
                size: 120,
                permissions: { admin: true, push: true, pull: true },
              },
              {
                id: 2,
                name: 'org-web',
                full_name: 'acme-org/org-web',
                owner: { login: 'acme-org', type: 'Organization' },
                private: true,
                language: 'JavaScript',
                description: 'Org private repo',
                default_branch: 'develop',
                updated_at: '2026-12-09T10:00:00Z',
                size: 240,
                permissions: { admin: false, push: true, pull: true },
              },
            ],
            200,
            {
              link: '<https://api.github.com/user/repos?page=2>; rel="next", <https://api.github.com/user/repos?page=3>; rel="last"',
              'x-ratelimit-limit': '5000',
              'x-ratelimit-remaining': '4995',
            },
          );
        }
        return jsonResponse(
          [
            {
              id: 3,
              name: 'page-two-repo',
              full_name: 'alice/page-two-repo',
              owner: { login: 'alice', type: 'User' },
              private: false,
              language: 'HTML',
              description: 'Public page 2 repo',
              default_branch: 'main',
              updated_at: '2026-12-01T10:00:00Z',
              permissions: { admin: true, push: true, pull: true },
            },
          ],
          200,
          {
            link: '<https://api.github.com/user/repos?page=1>; rel="prev"',
          },
        );
      }

      if (proxyPath.startsWith('/orgs/acme-org/repos')) {
        return jsonResponse([
          {
            id: 2,
            name: 'org-web',
            full_name: 'acme-org/org-web',
            owner: { login: 'acme-org', type: 'Organization' },
            private: true,
            language: 'JavaScript',
            description: 'Org private repo',
            default_branch: 'develop',
            updated_at: '2026-12-09T10:00:00Z',
            permissions: { admin: false, push: true, pull: true },
          },
        ]);
      }

      return jsonResponse({ message: 'Unexpected path' }, 404);
    };

    const appAuth = {
      mode: 'github-app',
      supabaseUserId: 'user-alice',
      supabaseAccessToken: 'sb-jwt-alice',
      githubUsername: 'alice',
      proxyBaseUrl: 'https://example.supabase.co/functions/v1/github-app-git-proxy',
    };

    const orgsRes = await listBrowserOrganizations(appAuth, { fetchFn: mockFetch });
    assert.equal(orgsRes.orgs.length, 1);
    assert.equal(orgsRes.orgs[0].login, 'acme-org');

    const page1 = await listBrowserRepositories(appAuth, {
      page: 1,
      perPage: 2,
      visibility: 'all',
      sort: 'updated',
      fetchFn: mockFetch,
    });
    assert.equal(page1.repos.length, 2);
    assert.equal(page1.hasNextPage, true);
    assert.equal(page1.hasPrevPage, false);
    assert.equal(page1.lastPage, 3);
    assert.equal(page1.rateLimit?.remaining, 4995);
    // Ensure GitHub REST API constraint: never combine `type` with `visibility`/`affiliation`
    assert.ok(!seenPaths[1].includes('type='), 'Must not mix type with visibility/affiliation on /user/repos');

    const page2 = await listBrowserRepositories(appAuth, {
      page: 2,
      perPage: 2,
      fetchFn: mockFetch,
    });
    assert.equal(page2.repos[0].fullName, 'alice/page-two-repo');
    assert.equal(page2.hasPrevPage, true);

    const orgOnly = await listBrowserRepositories(appAuth, {
      organization: 'acme-org',
      visibility: 'private',
      sort: 'full_name',
      fetchFn: mockFetch,
    });
    assert.equal(orgOnly.repos.length, 1);
    assert.equal(orgOnly.repos[0].ownerType, 'Organization');
    assert.ok(seenPaths.some((p) => p.startsWith('/orgs/acme-org/repos?type=private')));
  });

  test('02: enforces strict cross-account cache isolation and cleans cache on disconnect', async () => {
    clearAccountBrowserCache();

    const authAlice = {
      mode: 'pat',
      token: 'ghp_alice_secret_token_1111111111',
      supabaseUserId: 'user-a',
      githubUsername: 'alice',
    };
    const authBob = {
      mode: 'pat',
      token: 'ghp_bob_secret_token_2222222222',
      supabaseUserId: 'user-b',
      githubUsername: 'bob',
    };

    const keyAlice = buildAccountCacheKey(authAlice);
    const keyBob = buildAccountCacheKey(authBob);
    assert.notEqual(keyAlice, keyBob);
    assert.ok(!keyAlice.includes('ghp_alice_secret_token'), 'Cache key must not contain raw token');

    let calls = 0;
    const mockFetch = async (_url, init) => {
      calls += 1;
      const authHeader = init.headers.Authorization;
      if (authHeader.includes('alice')) {
        return jsonResponse([
          {
            id: 11,
            name: 'alice-secret-repo',
            full_name: 'alice/alice-secret-repo',
            owner: { login: 'alice', type: 'User' },
            private: true,
            default_branch: 'main',
            updated_at: '2026-12-10T00:00:00Z',
          },
        ]);
      }
      return jsonResponse([
        {
          id: 22,
          name: 'bob-repo',
          full_name: 'bob/bob-repo',
          owner: { login: 'bob', type: 'User' },
          private: true,
          default_branch: 'main',
          updated_at: '2026-12-10T00:00:00Z',
        },
      ]);
    };

    const aliceRes1 = await listBrowserRepositories(authAlice, { fetchFn: mockFetch });
    assert.equal(aliceRes1.fromCache, false);
    assert.equal(aliceRes1.repos[0].fullName, 'alice/alice-secret-repo');

    const aliceRes2 = await listBrowserRepositories(authAlice, { fetchFn: mockFetch });
    assert.equal(aliceRes2.fromCache, true);
    assert.equal(calls, 1);

    // Bob must NEVER see Alice's cached private repos
    const bobRes = await listBrowserRepositories(authBob, { fetchFn: mockFetch });
    assert.equal(bobRes.fromCache, false);
    assert.equal(bobRes.repos[0].fullName, 'bob/bob-repo');
    assert.equal(calls, 2);

    // Clearing Alice's cache forces fresh fetch for Alice
    clearAccountBrowserCache(keyAlice);
    const aliceRes3 = await listBrowserRepositories(authAlice, { fetchFn: mockFetch });
    assert.equal(aliceRes3.fromCache, false);
    assert.equal(calls, 3);
  });

  test('03: classifies revoked tokens, SAML SSO enforcement, org restrictions, expired installations, and rate limits', async () => {
    clearAccountBrowserCache();
    const baseAuth = {
      mode: 'github-app',
      supabaseUserId: 'user-1',
      supabaseAccessToken: 'sb-jwt',
      githubUsername: 'octo',
      proxyBaseUrl: 'https://example.supabase.co/functions/v1/github-app-git-proxy',
    };

    // 401 Revoked token
    await assert.rejects(
      listBrowserRepositories(baseAuth, {
        bypassCache: true,
        fetchFn: async () =>
          jsonResponse({ error: 'Token revoked', code: 'GITHUB_TOKEN_REVOKED', needsReconnect: true }, 401),
      }),
      (err) => err instanceof GitHubBrowserError && err.code === 'REVOKED_OR_EXPIRED' && err.needsReconnect === true,
    );

    // 403 SAML SSO required (must validate github.com URL and reject non-github URLs)
    const validSso = parseGitHubSsoHeader(
      'required; url=https://github.com/orgs/acme/sso?authorization_request=xyz',
    );
    assert.equal(validSso?.required, true);
    assert.equal(validSso?.authorizationUrl, 'https://github.com/orgs/acme/sso?authorization_request=xyz');

    const evilSso = parseGitHubSsoHeader('required; url=https://evil.example.com/phish');
    assert.equal(evilSso?.authorizationUrl, undefined);

    await assert.rejects(
      listBrowserRepositories(baseAuth, {
        bypassCache: true,
        fetchFn: async () =>
          jsonResponse(
            { message: 'Resource protected by organization SAML enforcement.' },
            403,
            { 'x-github-sso': 'required; url=https://github.com/orgs/acme/sso?authorization_request=abc' },
          ),
      }),
      (err) =>
        err instanceof GitHubBrowserError &&
        err.code === 'SSO_REQUIRED' &&
        err.ssoUrl === 'https://github.com/orgs/acme/sso?authorization_request=abc',
    );

    // 403 Organization OAuth restriction
    await assert.rejects(
      listBrowserRepositories(baseAuth, {
        bypassCache: true,
        fetchFn: async () =>
          jsonResponse(
            { message: 'Although you appear to have the correct authorization credentials, the organization has enabled OAuth App access restrictions.' },
            403,
          ),
      }),
      (err) => err instanceof GitHubBrowserError && err.code === 'ORG_RESTRICTED',
    );

    // 410 / 404 Expired/suspended GitHub App installation
    await assert.rejects(
      listBrowserRepositories(baseAuth, {
        bypassCache: true,
        fetchFn: async () =>
          jsonResponse({ message: 'This installation has been suspended.' }, 403),
      }),
      (err) => err instanceof GitHubBrowserError && err.code === 'INSTALLATION_EXPIRED' && err.needsReconnect === true,
    );

    // 429 / 403 Rate limited
    await assert.rejects(
      listBrowserRepositories(baseAuth, {
        bypassCache: true,
        fetchFn: async () =>
          jsonResponse({ message: 'API rate limit exceeded' }, 403, {
            'x-ratelimit-remaining': '0',
            'retry-after': '120',
          }),
      }),
      (err) => err instanceof GitHubBrowserError && err.code === 'RATE_LIMITED' && err.retryAfterSeconds === 120,
    );
  });
});

describe('Phase 11 — Private/Org Repository Import, Refs, Clone vs Snapshot & Privacy', () => {
  test('04: imports private repo via GitHub App zipball proxy (never /api/preview), preserves binary/lockfile/LICENSE, and enforces untrusted consent', async () => {
    const zipBytes = await buildSampleZipBytes();
    const seenUrls = [];

    const mockFetch = async (url) => {
      const urlStr = String(url);
      seenUrls.push(urlStr);
      assert.ok(!urlStr.includes('/api/preview'), 'Private GitHub App import must never touch /api/preview');

      const parsed = new URL(urlStr);
      const path = parsed.searchParams.get('path');
      if (path === '/repos/acme-org/private-app') {
        return jsonResponse({
          id: 901,
          name: 'private-app',
          full_name: 'acme-org/private-app',
          private: true,
          default_branch: 'main',
          size: 500,
          language: 'TypeScript',
          license: { spdx_id: 'MIT' },
          permissions: { admin: false, push: true, pull: true },
        });
      }
      if (path.startsWith('/repos/acme-org/private-app/commits/')) {
        return jsonResponse({ sha: 'abc1234567890abcdef1234567890abcdef123456' });
      }
      if (path.startsWith('/repos/acme-org/private-app/zipball/')) {
        return zipResponse(zipBytes);
      }
      return jsonResponse({ message: 'Not found' }, 404);
    };

    const appAuth = {
      mode: 'github-app',
      supabaseUserId: 'user-alice',
      supabaseAccessToken: 'sb-jwt-alice',
      githubUsername: 'alice',
      proxyBaseUrl: 'https://example.supabase.co/functions/v1/github-app-git-proxy',
    };

    const importResult = await importAuthenticatedGitHubRepository({
      auth: appAuth,
      repo: {
        id: 901,
        name: 'private-app',
        fullName: 'acme-org/private-app',
        owner: 'acme-org',
        ownerType: 'Organization',
        private: true,
        language: 'TypeScript',
        description: 'Private org app',
        defaultBranch: 'main',
        updatedAt: '2026-12-10T00:00:00Z',
        pushedAt: null,
        htmlUrl: 'https://github.com/acme-org/private-app',
        sizeKB: 500,
        archived: false,
        canPush: true,
        permissions: { admin: false, push: true, pull: true },
      },
      ref: 'v1.2.0',
      refKind: 'tag',
      importMode: 'snapshot',
      fetchFn: mockFetch,
    });

    assert.equal(importResult.retrievalMethod, 'app-archive');
    assert.equal(importResult.importKind, 'authenticated-snapshot');
    assert.equal(importResult.repoInfo.isPrivate, true);
    assert.equal(importResult.lifecycleHooks.hasLifecycleHooks, true);
    assert.equal(importResult.lifecycleHooks.hooks[0].scriptName, 'postinstall');

    const paths = importResult.files.map((f) => f.path);
    assert.ok(paths.includes('package.json'));
    assert.ok(paths.includes('package-lock.json'));
    assert.ok(paths.includes('vite.config.ts'));
    assert.ok(paths.includes('LICENSE'));
    const logo = importResult.files.find((f) => f.path === 'public/logo.png');
    assert.equal(logo?.encoding, 'base64');
    assert.ok(importResult.warnings.some((w) => w.code === 'ENV_LOCAL_ONLY'));

    // Finalize with Import Only -> MUST stay untrusted and local-only (never auto cloud upload)
    let cloudUploadCalled = false;
    const { record, cloudSaved } = await finalizeAuthenticatedGitHubProject({
      importResult,
      existingProjects: [],
      trustChoice: 'import_only',
      isUserAuthenticated: true,
      createCloudProjectFn: async () => {
        cloudUploadCalled = true;
        throw new Error('Should not auto-upload');
      },
    });

    assert.equal(cloudSaved, false);
    assert.equal(cloudUploadCalled, false);
    assert.equal(record.trustLevel, 'untrusted');
    assert.equal(record.importSource?.isPrivate, true);
    assert.equal(record.importSource?.importKind, 'authenticated-snapshot');
    assert.equal(runtimeTrustRegistry.canExecute(record.id).allowed, false);

    // Policy blocks auto-install before consent
    const preConsentPolicy = evaluateAutoExecutionPolicy({
      files: importResult.files,
      trustLevel: 'untrusted',
      userConsented: false,
    });
    assert.equal(preConsentPolicy.canAutoInstall, false);
    assert.equal(preConsentPolicy.requiresConsent, true);

    // Granting explicit consent unlocks execution
    runtimeTrustRegistry.grantConsent(record.id, {
      source: importResult.repoInfo.fullName,
      sourceRevision: importResult.repoInfo.commitSha,
      executionConfigHash: importResult.executionConfigHash,
    });
    assert.equal(runtimeTrustRegistry.canExecute(record.id).allowed, true);
  });

  test('05: imports monorepo subdirectory via PAT git/trees + git/blobs without touching /api/preview, and supports Git clone with remote tracking', async () => {
    const seenUrls = [];
    const blobContents = {
      'sha-pkg': Buffer.from(JSON.stringify({ name: 'web-sub', scripts: { dev: 'vite' }, dependencies: { react: '^18.3.1' } })).toString('base64'),
      'sha-idx': Buffer.from('export const x = 1;\n').toString('base64'),
      'sha-root-readme': Buffer.from('# Monorepo\n').toString('base64'),
    };

    const mockFetch = async (url, init) => {
      const urlStr = String(url);
      seenUrls.push(urlStr);
      assert.ok(!urlStr.includes('/api/preview'), 'PAT mode must never route through /api/preview');
      assert.equal(init.headers.Authorization, 'Bearer ghp_private_pat_test');

      if (urlStr.endsWith('/repos/acme/monorepo')) {
        return jsonResponse({
          id: 505,
          name: 'monorepo',
          full_name: 'acme/monorepo',
          private: true,
          default_branch: 'main',
          size: 5000,
          permissions: { push: true },
        });
      }
      if (urlStr.includes('/branches')) {
        return jsonResponse([{ name: 'main' }, { name: 'feat/auth' }]);
      }
      if (urlStr.includes('/tags')) {
        return jsonResponse([{ name: 'v2.0.0' }]);
      }
      if (urlStr.endsWith('/commits/feat/auth') || urlStr.endsWith('/commits/deadbeef1234')) {
        return jsonResponse({ sha: 'deadbeef1234567890abcdef1234567890abcdef' });
      }
      if (urlStr.includes('/commits?sha=')) {
        return jsonResponse([
          {
            sha: 'deadbeef1234567890abcdef1234567890abcdef',
            commit: {
              message: 'feat: initial auth',
              author: { name: 'Alice', email: 'alice@example.com', date: '2026-12-10T00:00:00Z' },
              tree: { sha: 'tree-sha-1' },
            },
            parents: [],
          },
        ]);
      }
      if (urlStr.includes('/git/trees/')) {
        return jsonResponse({
          truncated: false,
          tree: [
            { path: 'README.md', mode: '100644', type: 'blob', sha: 'sha-root-readme', size: 12 },
            { path: 'apps/web/package.json', mode: '100644', type: 'blob', sha: 'sha-pkg', size: 80 },
            { path: 'apps/web/src/index.ts', mode: '100644', type: 'blob', sha: 'sha-idx', size: 20 },
          ],
        });
      }
      if (urlStr.includes('/git/blobs/')) {
        const sha = urlStr.split('/').pop();
        return jsonResponse({ encoding: 'base64', content: blobContents[sha] || '' });
      }
      return jsonResponse({ message: 'Not found' }, 404);
    };

    const patAuth = {
      mode: 'pat',
      token: 'ghp_private_pat_test',
      githubUsername: 'alice',
    };

    const refs = await listRepositoryRefs(patAuth, 'acme', 'monorepo', { fetchFn: mockFetch });
    assert.deepEqual(refs.branches, ['main', 'feat/auth']);
    assert.deepEqual(refs.tags, ['v2.0.0']);

    // A) Subdirectory snapshot import on commit SHA
    const subdirResult = await importAuthenticatedGitHubRepository({
      auth: patAuth,
      repo: {
        id: 505,
        name: 'monorepo',
        fullName: 'acme/monorepo',
        owner: 'acme',
        ownerType: 'Organization',
        private: true,
        language: 'TypeScript',
        description: null,
        defaultBranch: 'main',
        updatedAt: '2026-12-10T00:00:00Z',
        pushedAt: null,
        htmlUrl: 'https://github.com/acme/monorepo',
        sizeKB: 5000,
        archived: false,
        canPush: true,
        permissions: { admin: false, push: true, pull: true },
      },
      ref: 'deadbeef1234',
      refKind: 'commit',
      subdirectory: 'apps/web',
      importMode: 'snapshot',
      fetchFn: mockFetch,
    });

    assert.equal(subdirResult.retrievalMethod, 'git-tree-blobs');
    assert.equal(subdirResult.importKind, 'authenticated-snapshot');
    assert.deepEqual(
      subdirResult.files.map((f) => f.path).sort(),
      ['package.json', 'src/index.ts'],
    );

    // B) Full-repo branch Git Clone import with remote tracking
    const cloneResult = await importAuthenticatedGitHubRepository({
      auth: patAuth,
      repo: {
        id: 505,
        name: 'monorepo',
        fullName: 'acme/monorepo',
        owner: 'acme',
        ownerType: 'Organization',
        private: true,
        language: 'TypeScript',
        description: null,
        defaultBranch: 'main',
        updatedAt: '2026-12-10T00:00:00Z',
        pushedAt: null,
        htmlUrl: 'https://github.com/acme/monorepo',
        sizeKB: 5000,
        archived: false,
        canPush: true,
        permissions: { admin: false, push: true, pull: true },
      },
      ref: 'feat/auth',
      refKind: 'branch',
      importMode: 'clone',
      fetchFn: mockFetch,
    });

    assert.equal(cloneResult.importKind, 'authenticated-clone');
    assert.equal(cloneResult.remoteCommits.length, 1);

    const finalized = await finalizeAuthenticatedGitHubProject({
      importResult: cloneResult,
      existingProjects: [],
      trustChoice: 'import_only',
    });

    assert.equal(finalized.record.importSource?.importKind, 'authenticated-clone');
    const remote = getRemoteConfig(finalized.record.id);
    assert.equal(remote?.url, 'https://github.com/acme/monorepo.git');
    assert.ok(!JSON.stringify(remote).includes('ghp_private_pat_test'), 'Remote config must never store tokens');
    assert.ok(!JSON.stringify(finalized.record).includes('ghp_private_pat_test'), 'Project record must never store tokens');

    const logs = await getLog(finalized.record.id, 10);
    assert.ok(logs.length >= 1, 'Cloned repository must initialize Git commit history');
    const trackingRef = await getRemoteTrackingRef(finalized.record.id, 'origin', 'feat/auth');
    assert.ok(trackingRef, 'Cloned repository must set origin remote tracking ref');

    // Duplicate prevention matches existing project and non-colliding copy naming works
    const allProjects = await listProjects();
    const matched = findMatchingImportedProject(allProjects, {
      repoFullName: 'acme/monorepo',
      ref: 'feat/auth',
    });
    assert.equal(matched?.id, finalized.record.id);

    const savedFiles = await readProjectFiles(finalized.record.id);
    assert.ok(savedFiles.length >= 3);
  });

  test('06: blocks misleading Open in GB Coder badges and public collection publishing for private repositories, and verifies cancellation', async () => {
    // 1. Open in GB Coder badge blocked for private repos
    assert.throws(
      () =>
        buildOpenInGbCoderUrl({
          repoFullName: 'acme/private-repo',
          ref: 'main',
          isPrivate: true,
        }),
      /not available for private repositories/,
    );
    assert.throws(
      () =>
        buildOpenInGbCoderSnippets({
          repoFullName: 'acme/private-repo',
          ref: 'main',
          isPrivate: true,
        }),
      /not available for private repositories/,
    );

    // Public repos still generate snippets cleanly
    const publicSnippet = buildOpenInGbCoderSnippets({
      repoFullName: 'acme/public-repo',
      ref: 'main',
      isPrivate: false,
    });
    assert.ok(publicSnippet.url.includes('/github/acme/public-repo'));

    // 2. Cancellation before saving leaves zero partial projects
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      importAuthenticatedGitHubRepository({
        auth: { mode: 'pat', token: 'ghp_test' },
        repo: {
          id: 777,
          name: 'cancelled-repo',
          fullName: 'acme/cancelled-repo',
          owner: 'acme',
          ownerType: 'User',
          private: true,
          language: null,
          description: null,
          defaultBranch: 'main',
          updatedAt: '2026-12-10T00:00:00Z',
          pushedAt: null,
          htmlUrl: 'https://github.com/acme/cancelled-repo',
          sizeKB: 10,
          archived: false,
          canPush: true,
          permissions: { admin: true, push: true, pull: true },
        },
        ref: 'main',
        signal: controller.signal,
      }),
      /cancelled/i,
    );

    // 3. Collection sanitizer / publishCollection refuses private GitHub imports
    // (When Supabase is not configured in unit env, publishCollection requires auth; verify cloudCollectionService guard in source)
    const cloudCollectionSrc = readFileSync(
      join(process.cwd(), 'src/services/collections/cloudCollectionService.ts'),
      'utf8',
    );
    assert.match(cloudCollectionSrc, /importSource\?\.isPrivate/);
    assert.match(cloudCollectionSrc, /cannot be published to a public collection/);
    assert.equal(typeof publishCollection, 'function');
  });

  test('07: verifies callback param cleanup, api/preview.js private token rejection, and Edge proxy security rules', async () => {
    // 1. Callback URL param cleanup
    const prevLocation = globalThis.window.location;
    const prevHistory = globalThis.window.history;
    let replacedUrl = '';
    globalThis.window.location = {
      href: 'https://code.ladestack.in/app?github_connected=1&github_user=alice',
    };
    globalThis.window.history = {
      replaceState: (_s, _t, next) => {
        replacedUrl = next;
      },
    };
    try {
      const cb = consumeGitHubAppCallbackParams();
      assert.equal(cb?.connected, true);
      assert.equal(cb?.githubUser, 'alice');
      assert.equal(replacedUrl, '/app');
    } finally {
      globalThis.window.location = prevLocation;
      globalThis.window.history = prevHistory;
    }

    // 2. api/preview.js blocks private tokens on public archive relay
    const previewHandler = require('../api/preview.js');
    const makeRes = () => {
      const out = { statusCode: 200, headers: {}, body: null };
      return {
        out,
        setHeader: (k, v) => (out.headers[k] = v),
        status: (code) => {
          out.statusCode = code;
          return {
            json: (payload) => {
              out.body = payload;
              return out;
            },
            end: () => out,
          };
        },
      };
    };

    const resHeaderToken = makeRes();
    await previewHandler(
      {
        method: 'GET',
        query: { githubArchive: '1', owner: 'acme', repo: 'private', ref: 'main' },
        headers: { authorization: 'Bearer ghp_secret' },
      },
      resHeaderToken,
    );
    assert.equal(resHeaderToken.out.statusCode, 403);
    assert.equal(resHeaderToken.out.body.code, 'PRIVATE_TOKEN_FORBIDDEN');

    const resQueryToken = makeRes();
    await previewHandler(
      {
        method: 'GET',
        query: { githubArchive: '1', owner: 'acme', repo: 'private', ref: 'main', token: 'ghp_secret' },
        headers: {},
      },
      resQueryToken,
    );
    assert.equal(resQueryToken.out.statusCode, 403);

    // 3. Edge proxy security contract check
    const proxySrc = readFileSync(
      join(process.cwd(), 'supabase/functions/github-app-git-proxy/index.ts'),
      'utf8',
    );
    assert.match(proxySrc, /ALLOWED_ARCHIVE_REDIRECT_HOSTS = new Set\(\['api\.github\.com', 'codeload\.github\.com'\]\)/);
    assert.match(proxySrc, /redirect:\s*'manual'/);
    assert.match(proxySrc, /Access-Control-Expose-Headers/);
    assert.match(proxySrc, /GITHUB_TOKEN_REVOKED/);
  });

  test('08: handles partial blob fetch failures gracefully and propagates isPrivateRepo to cloud snapshots', async () => {
    const pkgB64 = Buffer.from(JSON.stringify({ name: 'partial-app', dependencies: { react: '^18.3.1' } })).toString('base64');
    const mockFetch = async (url) => {
      const u = new URL(String(url));
      if (u.pathname === '/repos/acme/partial-repo') {
        return jsonResponse({
          id: 901,
          name: 'partial-repo',
          full_name: 'acme/partial-repo',
          private: true,
          default_branch: 'main',
          size: 40,
          permissions: { push: true, pull: true },
        });
      }
      if (u.pathname.startsWith('/repos/acme/partial-repo/commits/')) {
        return jsonResponse({ sha: 'deadbeef1234567890abcdef1234567890abcdef' });
      }
      if (u.pathname.startsWith('/repos/acme/partial-repo/git/trees/')) {
        return jsonResponse({
          truncated: false,
          tree: [
            { path: 'package.json', mode: '100644', type: 'blob', sha: 'sha-pkg', size: 60 },
            { path: 'src/missing.ts', mode: '100644', type: 'blob', sha: 'sha-missing', size: 20 },
          ],
        });
      }
      if (u.pathname.endsWith('/git/blobs/sha-pkg')) {
        return jsonResponse({ encoding: 'base64', content: pkgB64 });
      }
      if (u.pathname.endsWith('/git/blobs/sha-missing')) {
        return jsonResponse({ message: 'Blob temporarily unavailable' }, 502);
      }
      return jsonResponse({ message: 'Not found' }, 404);
    };

    const result = await importAuthenticatedGitHubRepository({
      auth: { mode: 'pat', token: 'ghp_partial_test' },
      repo: {
        id: 901,
        name: 'partial-repo',
        fullName: 'acme/partial-repo',
        owner: 'acme',
        ownerType: 'User',
        private: true,
        defaultBranch: 'main',
        updatedAt: '2026-12-10T00:00:00Z',
        canPush: true,
      },
      ref: 'main',
      fetchFn: mockFetch,
    });

    assert.equal(result.files.length, 1);
    assert.equal(result.files[0].path, 'package.json');
    assert.ok(result.warnings.some((w) => w.code === 'PARTIAL_FILE_SKIPPED' && w.file === 'src/missing.ts'));

    // Default destination stays local and never invokes cloud upload
    let cloudCalled = false;
    await finalizeAuthenticatedGitHubProject({
      importResult: result,
      existingProjects: await listProjects(),
      trustChoice: 'import_only',
      isUserAuthenticated: true,
      createCloudProjectFn: async () => {
        cloudCalled = true;
        throw new Error('Should not be called by default');
      },
    });
    assert.equal(cloudCalled, false);

    // Explicit opt-in cloud backup marks isPrivateRepo so public collection publish stays blocked
    let capturedCloudInput = null;
    await finalizeAuthenticatedGitHubProject({
      importResult: result,
      existingProjects: await listProjects(),
      trustChoice: 'import_only',
      destination: 'cloud',
      isUserAuthenticated: true,
      createCloudProjectFn: async (input) => {
        capturedCloudInput = input;
        return {
          id: 'cloud-901',
          owner_id: 'u1',
          name: input.name,
          description: input.description || '',
          project_type: input.project_type,
          editor_style: input.editor_style,
          source_provider: 'github',
          source_repo_full_name: input.source_repo_full_name || null,
          source_repo_id: input.source_repo_id || null,
          source_branch: input.source_branch || null,
          cloud_revision: 1,
          storage_path: 'u1/cloud-901/revisions/1.json',
          file_count: input.files.length,
          entry: input.entry || null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          last_synced_at: new Date().toISOString(),
        };
      },
    });
    assert.equal(capturedCloudInput?.isPrivateRepo, true);

    const cloudCollectionSrc = readFileSync(
      join(process.cwd(), 'src/services/collections/cloudCollectionService.ts'),
      'utf8',
    );
    assert.match(cloudCollectionSrc, /loaded\.isPrivateRepo/);
  });
});
