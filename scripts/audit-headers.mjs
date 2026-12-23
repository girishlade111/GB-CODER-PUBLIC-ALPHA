#!/usr/bin/env node
/**
 * Audit Security Headers — Phase 1 Acceptance Test
 *
 * Verifies that Cross-Origin-Opener-Policy: same-origin and
 * Cross-Origin-Embedder-Policy: require-corp headers are configured
 * and served correctly for WebContainer runtime execution.
 */

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { readFileSync } from 'node:fs';

const TEST_PORT = 4189;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

let serverProcess;

const fetchHeaders = (path) =>
  new Promise((resolve, reject) => {
    http
      .get(`${BASE_URL}${path}`, (res) => {
        res.resume();
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
        });
      })
      .on('error', reject);
  });

before(async () => {
  serverProcess = spawn('node', ['scripts/preview-combined.mjs', `--port=${TEST_PORT}`], {
    stdio: 'pipe',
  });

  let attempts = 0;
  while (attempts < 30) {
    try {
      await fetchHeaders('/');
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
      attempts++;
    }
  }
  throw new Error('Preview server failed to start within 6 seconds');
});

after(() => {
  if (serverProcess) {
    serverProcess.kill();
  }
});

describe('COOP / COEP Security Header Invariants (Section 21)', () => {
  test('01. vercel.json defines COOP: same-origin rule', () => {
    const raw = readFileSync('vercel.json', 'utf8');
    const config = JSON.parse(raw);
    const rules = config.headers ?? [];
    const hasCoop = rules.some((r) =>
      (r.headers ?? []).some((h) => h.key === 'Cross-Origin-Opener-Policy' && h.value === 'same-origin'),
    );
    assert.ok(hasCoop, 'Missing Cross-Origin-Opener-Policy: same-origin in vercel.json');
  });

  test('02. vercel.json defines COEP: require-corp rule', () => {
    const raw = readFileSync('vercel.json', 'utf8');
    const config = JSON.parse(raw);
    const rules = config.headers ?? [];
    const hasCoep = rules.some((r) =>
      (r.headers ?? []).some((h) => h.key === 'Cross-Origin-Embedder-Policy' && h.value === 'require-corp'),
    );
    assert.ok(hasCoep, 'Missing Cross-Origin-Embedder-Policy: require-corp in vercel.json');
  });

  test('03. Served response on /app delivers COOP: same-origin', async () => {
    const res = await fetchHeaders('/app');
    assert.equal(res.headers['cross-origin-opener-policy'], 'same-origin');
  });

  test('04. Served response on /app delivers COEP: require-corp', async () => {
    const res = await fetchHeaders('/app');
    assert.equal(res.headers['cross-origin-embedder-policy'], 'require-corp');
  });

  test('05. Served response on /app/ide delivers COOP & COEP', async () => {
    const res = await fetchHeaders('/app/ide');
    assert.equal(res.headers['cross-origin-opener-policy'], 'same-origin');
    assert.equal(res.headers['cross-origin-embedder-policy'], 'require-corp');
  });

  test('06. Served response on legacy /ide delivers COOP & COEP', async () => {
    const res = await fetchHeaders('/ide');
    assert.equal(res.headers['cross-origin-opener-policy'], 'same-origin');
    assert.equal(res.headers['cross-origin-embedder-policy'], 'require-corp');
  });

  test('07. Served response on /preview-popout delivers COOP & COEP', async () => {
    const res = await fetchHeaders('/preview-popout');
    assert.equal(res.headers['cross-origin-opener-policy'], 'same-origin');
    assert.equal(res.headers['cross-origin-embedder-policy'], 'require-corp');
  });

  test('08. vercel.json defines baseline CSP and nosniff for /(.*) and /api/(.*)', () => {
    const config = JSON.parse(readFileSync('vercel.json', 'utf8'));
    const rules = config.headers ?? [];
    const rootRule = rules.find((r) => r.source === '/(.*)');
    const apiRule = rules.find((r) => r.source === '/api/(.*)');
    assert.ok(rootRule, 'Missing /(.*) baseline header rule in vercel.json');
    assert.ok(apiRule, 'Missing /api/(.*) header rule in vercel.json');
    assert.ok(
      rootRule.headers.some((h) => h.key === 'X-Content-Type-Options' && h.value === 'nosniff'),
      'Missing nosniff on /(.*)',
    );
    assert.ok(
      rootRule.headers.some((h) => h.key === 'Content-Security-Policy' && !h.value.includes('unsafe-eval')),
      'Marketing /(.*) CSP must exist without unsafe-eval',
    );
    assert.ok(
      !rootRule.headers.some((h) => h.key === 'Cross-Origin-Embedder-Policy'),
      'Marketing /(.*) must not force COEP',
    );
    assert.ok(
      apiRule.headers.some((h) => h.key === 'X-Content-Type-Options' && h.value === 'nosniff'),
      'Missing nosniff on /api/(.*)',
    );
    assert.ok(
      apiRule.headers.some((h) => h.key === 'Content-Security-Policy' && h.value.includes("default-src 'none'")),
      'API /api/(.*) CSP must default-src none',
    );
  });

  test('09. Served response on / delivers CSP and nosniff without COEP', async () => {
    const res = await fetchHeaders('/');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.ok(res.headers['content-security-policy'], 'Missing CSP on /');
    assert.ok(!res.headers['content-security-policy'].includes('unsafe-eval'));
    assert.equal(res.headers['cross-origin-embedder-policy'], undefined);
  });

  test('10. Served response on /api/health delivers strict CSP and nosniff', async () => {
    const res = await fetchHeaders('/api/health');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.match(res.headers['content-security-policy'] || '', /default-src 'none'/);
  });

  test('11. IDE routes allow only exact verified runtime ESM origins in script-src (no wildcards)', async () => {
    const required = ['https://cdn.jsdelivr.net', 'https://esm.sh', 'https://webr.r-wasm.org'];
    for (const route of ['/app', '/app/', '/app/ide', '/ide', '/github/octocat/hello-world', '/preview-popout']) {
      const res = await fetchHeaders(route);
      const csp = res.headers['content-security-policy'] || '';
      const scriptMatch = csp.match(/script-src ([^;]+)/);
      assert.ok(scriptMatch, `${route} missing script-src directive`);
      const tokens = scriptMatch[1].trim().split(/\s+/);
      for (const origin of required) {
        assert.ok(tokens.includes(origin), `${route} script-src missing required runtime origin ${origin}`);
      }
      assert.ok(!tokens.includes('https://unpkg.com'), `${route} script-src must not unnecessarily allow unpkg.com (fetched as verified blob)`);
      assert.ok(!tokens.includes('*'), `${route} script-src must never include wildcard *`);
      assert.ok(!tokens.some((t) => t.startsWith('https://*.')), `${route} script-src must not include wildcard subdomain`);
    }
  });

  test('12. Marketing / and /api/* CSP never allow runtime CDN origins or unsafe-eval', async () => {
    const forbidden = ['https://cdn.jsdelivr.net', 'https://esm.sh', 'https://webr.r-wasm.org', 'https://unpkg.com', "'unsafe-eval'"];
    for (const route of ['/', '/api/health']) {
      const res = await fetchHeaders(route);
      const csp = res.headers['content-security-policy'] || '';
      for (const bad of forbidden) {
        assert.ok(!csp.includes(bad), `${route} CSP must not include ${bad}`);
      }
    }
  });

  test('13. All external runtime ESM import() origins in manifests are permitted by vercel.json IDE script-src', () => {
    const config = JSON.parse(readFileSync('vercel.json', 'utf8'));
    const ideRule = config.headers.find((r) => r.source === '/app/(.*)');
    assert.ok(ideRule, 'Missing /app/(.*) header rule');
    const csp = ideRule.headers.find((h) => h.key === 'Content-Security-Policy')?.value || '';
    const scriptTokens = new Set((csp.match(/script-src ([^;]+)/)?.[1] || '').trim().split(/\s+/));

    // Check every manifest ESM URL constant actually passed to dynamic import()
    const manifests = [
      'src/services/database/manifest.ts',
      'src/services/compiler/manifest.ts',
      'src/services/nativeRuntime/mr10Manifest.ts',
    ];
    for (const file of manifests) {
      const src = readFileSync(file, 'utf8');
      for (const line of src.split(/\r?\n/)) {
        if (!/(?:ESM_URL|ESM_FALLBACK_URLS|PROXY_URL|SQL_URL|webr\.mjs)/.test(line)) continue;
        const urls = line.match(/https:\/\/[a-zA-Z0-9.\-]+/g) || [];
        for (const origin of urls) {
          assert.ok(scriptTokens.has(origin), `${file} ESM origin ${origin} blocked by /app/(.*) script-src!`);
        }
      }
    }
  });

  test('14. Local preview server headers match vercel.json IDE CSP verbatim', async () => {
    const config = JSON.parse(readFileSync('vercel.json', 'utf8'));
    const ideCsp = config.headers.find((r) => r.source === '/app/(.*)').headers.find((h) => h.key === 'Content-Security-Policy').value;
    const mktCsp = config.headers.find((r) => r.source === '/(.*)').headers.find((h) => h.key === 'Content-Security-Policy').value;
    const apiCsp = config.headers.find((r) => r.source === '/api/(.*)').headers.find((h) => h.key === 'Content-Security-Policy').value;

    assert.equal((await fetchHeaders('/app/ide')).headers['content-security-policy'], ideCsp);
    assert.equal((await fetchHeaders('/')).headers['content-security-policy'], mktCsp);
    assert.equal((await fetchHeaders('/api/health')).headers['content-security-policy'], apiCsp);
  });
});
