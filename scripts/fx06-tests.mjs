/**
 * FX-06 Targeted Unit & Live Integration Tests (zero secret printing):
 *  1. sanitizeReturnPath() strict internal /app route boundary checks.
 *  2. api/vision-to-code.js validation + default live model check.
 *  3. Optional live BYOK POST /api/vision-to-code check when GEMINI_API_KEY is present.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const require = createRequire(import.meta.url);
const ROOT = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-fx06-tests-'));

async function bundleAndImport(entryRelPath, outName) {
  const outfile = path.join(tmpDir, outName);
  await esbuild.build({
    entryPoints: [path.join(ROOT, entryRelPath)],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    sourcemap: false,
    logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href);
}

function makeMockRes() {
  const res = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(data) { this.body = data; return this; },
    end(s) { this.body = s; return this; },
  };
  return res;
}

const ONE_PX_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed++;
    console.error(`FAIL: ${name}`);
    console.error(err);
  }
}

try {
  const authMod = await bundleAndImport('src/services/auth/authService.ts', 'authService.mjs');
  const visionMod = await bundleAndImport('src/services/ai/visionToCodeService.ts', 'visionToCodeService.mjs');
  const visionHandler = require(path.join(ROOT, 'api/vision-to-code.js'));

  await test('sanitizeReturnPath: permits authorized /app routes only and blocks all bypasses', () => {
    const allowed = [
      ['/app', '/app'],
      ['/app/', '/app/'],
      ['/app/projects', '/app/projects'],
      ['/app/projects/demo-123', '/app/projects/demo-123'],
      ['/app/ide?tab=editor#main', '/app/ide?tab=editor#main'],
      ['/app/github', '/app/github'],
      ['/app/settings', '/app/settings'],
      ['/app/collections/pub', '/app/collections/pub'],
      ['/app/templates', '/app/templates'],
      ['/app/preview/abc', '/app/preview/abc'],
    ];
    for (const [input, expected] of allowed) {
      assert.equal(authMod.sanitizeReturnPath(input), expected, `Expected allowed: ${input}`);
    }

    const blocked = [
      null,
      undefined,
      '',
      '/apple.com',
      '/app-evil',
      '/app.evil.com',
      '//evil.com/app',
      'https://evil.com/app',
      'javascript:alert(1)',
      '/app/../admin',
      '/app/%2e%2e/admin',
      '/app/projects/..\\secret',
      '/app/auth/callback',
      '/app/auth/callback?code=123',
      '/app/unauthorized-route',
      '/app/projects\r\nSet-Cookie: x=1',
      '/app/projects\0evil',
    ];
    for (const input of blocked) {
      assert.equal(authMod.sanitizeReturnPath(input), '/app', `Expected blocked: ${String(input)}`);
    }
  });

  await test('Vision-to-Code models aligned to live Gemini API (no retired 1.5 default)', () => {
    assert.equal(visionMod.VISION_MODELS[0].id, 'gemini-3-flash-preview');
    assert.equal(visionMod.VISION_MODELS[1].id, 'gemini-3.1-pro-preview');
  });

  await test('api/vision-to-code.js: validates image, MIME, and BYOK key (400/401)', async () => {
    const res1 = makeMockRes();
    await visionHandler(
      { method: 'POST', headers: {}, socket: { remoteAddress: '127.0.0.1' }, body: {} },
      res1,
    );
    assert.equal(res1.statusCode, 400);

    const res2 = makeMockRes();
    await visionHandler(
      {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '127.0.0.1' },
        body: { imageBase64: ONE_PX_PNG_B64, mimeType: 'image/svg+xml', framework: 'html-tailwind' },
      },
      res2,
    );
    assert.equal(res2.statusCode, 400);

    const res3 = makeMockRes();
    await visionHandler(
      {
        method: 'POST',
        headers: {},
        socket: { remoteAddress: '127.0.0.1' },
        body: { imageBase64: ONE_PX_PNG_B64, mimeType: 'image/png', framework: 'html-tailwind', apiKey: '' },
      },
      res3,
    );
    assert.equal(res3.statusCode, 401);
  });

  const liveKey = (process.env.GEMINI_API_KEY || '').trim();
  if (liveKey) {
    await test('api/vision-to-code.js: live authorized BYOK Gemini 3 Flash call succeeds', async () => {
      const res = makeMockRes();
      await visionHandler(
        {
          method: 'POST',
          headers: {},
          socket: { remoteAddress: '127.0.0.1' },
          body: {
            imageBase64: ONE_PX_PNG_B64,
            mimeType: 'image/png',
            framework: 'html-tailwind',
            model: 'gemini-3-flash-preview',
            userPrompt: 'Return a minimal single div with text OK.',
            apiKey: liveKey,
          },
        },
        res,
      );
      assert.equal(res.statusCode, 200, `Expected 200, got ${res.statusCode}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.model, 'gemini-3-flash-preview');
      assert.ok(typeof res.body.code === 'string' && res.body.code.length > 0);
    });
  } else {
    console.log('BLOCKED: Live api/vision-to-code.js test skipped (GEMINI_API_KEY not set in env).');
  }

  console.log(`\nFX-06 Unit/Live Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  await esbuild.stop();
  // @google/generative-ai keeps a ref'd 90s request timeout handle alive after
  // generateContent resolves in Node. Exit explicitly once cleanup finishes.
  process.exit(failed > 0 ? 1 : 0);
}
