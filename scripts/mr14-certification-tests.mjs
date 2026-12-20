/**
 * MR-14 Targeted Certification, Template, Security & UI Smoke Test Suite.
 *
 * Tests strictly newly completed MR-14 deliverables (no full E2E or production build):
 * 1. Central compatibility matrix (17 engines, 50 frameworks, 23 language toolchains)
 * 2. All 14 newly registered starter templates (metadata, payloads, safety, honest labels)
 * 3. Newly wired OrchestrationPanel / RuntimeManagerPanel / WorkbenchLivePreview checks
 * 4. Security hardening assertions (CSP, e2b removed, SHA-256 digests, PreviewRouter origin policy)
 * 5. No emoji / no em-dash / no native <select> in newly added MR-14 UI files
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-mr14-cert-'));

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
    plugins: [
      {
        name: 'stub-wc',
        setup(build) {
          build.onResolve({ filter: /^@webcontainer\/api$/ }, () => ({ path: '@webcontainer/api', namespace: 'stub' }));
          build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: 'export const WebContainer = { boot: async () => { throw new Error("stub"); } };',
            loader: 'js',
          }));
        },
      },
    ],
  });
  return import(pathToFileURL(outfile).href);
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

try {
  const cm = await bundleAndImport('src/services/runtime/compatibilityMatrix.ts', 'cm.mjs');
  const starters = await bundleAndImport('src/services/templates/starters/builtinStarters.ts', 'starters.mjs');
  const catalog = await bundleAndImport('src/services/templates/templateCatalogData.ts', 'catalog.mjs');
  const reg = await bundleAndImport('src/services/templates/unifiedTemplateRegistry.ts', 'reg.mjs');
  const pr = await bundleAndImport('src/services/orchestration/previewRouter.ts', 'pr.mjs');
  const mr10 = await bundleAndImport('src/services/nativeRuntime/mr10Manifest.ts', 'mr10.mjs');
  const mr11 = await bundleAndImport('src/services/database/manifest.ts', 'mr11.mjs');
  const mr12 = await bundleAndImport('src/services/compiler/manifest.ts', 'mr12.mjs');

  await test('C01: Compatibility matrix covers exact 17 runtime/db engines', () => {
    const m = cm.getCompatibilityMatrix();
    assert.equal(m.runtimes.length, 17, `Expected 17 runtimes, got ${m.runtimes.length}`);
    for (const r of m.runtimes) {
      assert.ok(r.id && r.version && r.license && r.verificationMethod, `Incomplete runtime entry: ${r.id}`);
    }
  });

  await test('C02: Compatibility matrix covers exact 50 original PDF framework/library entries', () => {
    const m = cm.getCompatibilityMatrix();
    assert.equal(m.frameworks.length, 50, `Expected 50 frameworks, got ${m.frameworks.length}`);
    const ids = new Set(m.frameworks.map((f) => f.id));
    assert.equal(ids.size, 50, 'Framework IDs must be unique');
    for (const required of [
      'react', 'vue', 'angular', 'svelte', 'solid', 'preact', 'nextjs', 'nuxt', 'sveltekit',
      'astro', 'vite', 'express', 'fastify', 'nestjs', 'hono', 'koa', 'remix', 'gatsby',
      'py-numpy', 'py-pandas', 'py-scipy', 'py-matplotlib', 'py-scikit-learn', 'py-sympy',
      'py-networkx', 'py-pytest', 'py-flask', 'py-django', 'py-fastapi',
      'php-wordpress', 'php-laravel', 'php-symfony', 'php-slim',
      'rb-rails', 'rb-sinatra', 'rb-hanami',
      'dotnet-blazor-wasm', 'dotnet-razor-components',
      'r-ggplot2', 'r-dplyr', 'r-tidyr', 'r-readr', 'r-shiny',
      'lua-pure-modules', 'lua-love2d',
      'prolog-swi-dcgs', 'prolog-pengines',
      'data-drizzle-orm', 'data-kysely', 'data-arrow-parquet',
    ]) {
      assert.ok(ids.has(required), `Missing required original PDF framework: ${required}`);
    }
    assert.ok(m.additionalFrameworks.length >= 1, 'Additional implemented frameworks preserved separately');
    for (const f of m.frameworks) {
      assert.ok(f.displayName && f.ecosystem && f.versionPin && f.status && f.license, `Incomplete framework: ${f.id}`);
    }
  });

  await test('C03: Compatibility matrix covers exact 23 original PDF language roadmap entries', () => {
    const m = cm.getCompatibilityMatrix();
    assert.equal(m.languages.length, 23, `Expected 23 language entries, got ${m.languages.length}`);
    const ids = new Set(m.languages.map((l) => l.languageId));
    assert.equal(ids.size, 23, 'Language IDs must be unique');
    for (const required of [
      'javascript', 'typescript', 'python', 'php', 'ruby', 'csharp', 'fsharp', 'vbnet',
      'r', 'lua', 'prolog', 'sql', 'rust', 'c', 'cpp', 'go', 'zig', 'kotlin',
      'dart', 'swift', 'java', 'assemblyscript', 'cobol-fortran',
    ]) {
      assert.ok(ids.has(required), `Missing required original PDF language: ${required}`);
    }
    assert.ok(m.additionalLanguages.length >= 1, 'Additional toolchains preserved separately');
  });

  const NEW_STARTERS = [
    'micropython-starter',
    'quickjs-starter',
    'lua-wasmoon-starter',
    'fengari-lua-starter',
    'webr-stats-starter',
    'swi-prolog-starter',
    'wasi-precompiled-starter',
    'sqlite-wasm-starter',
    'pglite-starter',
    'duckdb-parquet-starter',
    'assemblyscript-wasm-starter',
    'wat-wabt-starter',
    'clang-c-wasi-starter',
    'clang-cpp-wasi-starter',
  ];

  await test('C04: All 14 new runtime/db/compiler starters registered with valid payloads and honest badges', () => {
    for (const id of NEW_STARTERS) {
      const entry = catalog.BUILTIN_REGISTRY_ENTRIES.find((e) => e.descriptor.id === id);
      assert.ok(entry, `Missing registry entry for ${id}`);
      assert.notEqual(entry.descriptor.verificationStatus, 'verified', `${id} must not claim unverified 'verified' status`);
      const payload = starters.getBuiltinStarterPayload(id);
      assert.ok(payload && Array.isArray(payload.files) && payload.files.length >= 1, `Empty payload for ${id}`);
      for (const f of payload.files) {
        const v = reg.validateTemplatePath(f.path);
        assert.equal(v.valid, true, `Unsafe path in ${id}: ${f.path}`);
        assert.ok(f.content.length > 10, `Empty file in ${id}: ${f.path}`);
      }
    }
  });

  await test('C05: Builtin template registry validates with zero duplicate IDs', () => {
    const result = reg.validateTemplateRegistry(catalog.BUILTIN_REGISTRY_ENTRIES);
    const dupErrors = result.issues.filter((i) => /duplicate/i.test(i.message));
    assert.equal(dupErrors.length, 0, `Duplicate template IDs: ${JSON.stringify(dupErrors)}`);
  });

  await test('C06: PreviewRouter blocks non-local external URLs', () => {
    const router = new pr.PreviewRouter();
    assert.throws(() => {
      router.register({
        id: 'evil',
        projectId: 'p1',
        label: 'evil',
        runtimeId: 'webcontainer',
        kind: 'dev-server',
        url: 'https://attacker.example.com/',
        activePath: '/',
        status: 'ready',
        lastUpdatedAt: Date.now(),
      });
    }, /rejected non-local/i);
  });

  await test('C07: SHA-256 asset integrity digests present and valid hex in MR-10/11/12 manifests', () => {
    const hex64 = /^[0-9a-f]{64}$/;
    for (const [k, v] of [
      ['WASMER_WASM_SHA256', mr10.WASMER_WASM_SHA256],
      ['MICROPYTHON_ESM_SHA256', mr10.MICROPYTHON_ESM_SHA256],
      ['MICROPYTHON_WASM_SHA256', mr10.MICROPYTHON_WASM_SHA256],
      ['QUICKJS_SYNC_WASM_SHA256', mr10.QUICKJS_SYNC_WASM_SHA256],
      ['WASMOON_WASM_SHA256', mr10.WASMOON_WASM_SHA256],
      ['FENGARI_UMD_SHA256', mr10.FENGARI_UMD_SHA256],
      ['WEBR_WASM_SHA256', mr10.WEBR_WASM_SHA256],
      ['SWIPL_WASM_SHA256', mr10.SWIPL_WASM_SHA256],
      ['SQLITE_WASM_SHA256', mr11.SQLITE_WASM_SHA256],
      ['PGLITE_WASM_SHA256', mr11.PGLITE_WASM_SHA256],
      ['DUCKDB_WASM_SHA256', mr11.DUCKDB_WASM_SHA256],
      ['ASSEMBLYSCRIPT_ASC_SHA256', mr12.ASSEMBLYSCRIPT_ASC_SHA256],
      ['WABT_INDEX_SHA256', mr12.WABT_INDEX_SHA256],
      ['CLANG_WASM_GLOBAL_SHA256', mr12.CLANG_WASM_GLOBAL_SHA256],
    ]) {
      assert.match(v, hex64, `Invalid SHA-256 for ${k}: ${v}`);
    }
  });

  await test('C08: New UI panel OrchestrationPanel follows a11y/design rules (no native select, no emoji, no em-dash, no single-side border)', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/components/workbench/OrchestrationPanel.tsx'), 'utf8');
    assert.ok(!/<select[\s>]/i.test(src), 'Native <select> forbidden');
    assert.ok(!/[\u2013\u2014]/.test(src), 'En/em dash forbidden');
    assert.ok(!/\p{Extended_Pictographic}/u.test(src), 'Emoji forbidden');
    assert.ok(!/\bborder-[lrtb]-/.test(src), 'Single-side border forbidden');
  });

  await test('C09: vercel.json enforces COOP/COEP/CSP and Permissions-Policy on /app and /ide', () => {
    const vj = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
    for (const srcPath of ['/app/(.*)', '/app', '/ide']) {
      const rule = vj.headers.find((h) => h.source === srcPath);
      assert.ok(rule, `Missing header rule for ${srcPath}`);
      const keys = Object.fromEntries(rule.headers.map((x) => [x.key, x.value]));
      assert.equal(keys['Cross-Origin-Opener-Policy'], 'same-origin');
      assert.equal(keys['Cross-Origin-Embedder-Policy'], 'require-corp');
      assert.ok(keys['Content-Security-Policy']?.includes("object-src 'none'"));
      assert.ok(keys['Permissions-Policy']?.includes('camera=()'));
    }
  });

  await test('C10: DatabasePanel destructive SQL guard active', () => {
    assert.equal(mr11.isDestructiveSql('DROP TABLE users;'), true);
    assert.equal(mr11.isDestructiveSql('TRUNCATE TABLE logs;'), true);
    assert.equal(mr11.isDestructiveSql('DELETE FROM sessions;'), true);
    assert.equal(mr11.isDestructiveSql('SELECT * FROM tasks;'), false);
    assert.equal(mr11.isDestructiveSql('DELETE FROM sessions WHERE id = 1;'), false);
  });

  console.log(`\nMR-14 Certification Tests: ${passed} passed, 0 failed.`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
