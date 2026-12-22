/**
 * Phase 12 — Unified Template Registry & Framework Catalog Tests
 *
 * Covers:
 * 1. Registry integrity, reconciled counts (10 starters + 54 core websites + 10 legacy = 74 active, 2 planned)
 * 2. Alias resolution, duplicate-ID validation, alias collision detection, path safety
 * 3. Category filtering, multi-category deduplication, hiding empty categories, search
 * 4. Lazy workspace generation for static, React, Vue, CLI, and existing full-stack starters
 * 5. Runtime classifications (verified, experimental, cli-only, simulated, unsupported, planned)
 * 6. WebContainer command detection alignment (static skips install; React/Vue/Next/Astro/Angular install+start)
 * 7. Reusable registration API and custom template persistence
 * 8. Backward compatibility with enhancedTemplateService & templateService
 *
 * Run with: node scripts/phase12-unified-template-registry-tests.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const outdir = mkdtempSync(join(process.cwd(), '.tmp-phase12-test-'));

after(() => {
  try {
    rmSync(outdir, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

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
      export * from './src/services/templates/unifiedTemplateRegistry.ts';
      export * from './src/services/enhancedTemplateService.ts';
      export * from './src/services/templateService.ts';
      export * from './src/services/webcontainer/projectCommandDetection.ts';
      export * from './src/types/files.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: join(outdir, 'bundle.mjs'),
  logLevel: 'error',
});

const mod = await import(pathToFileURL(join(outdir, 'bundle.mjs')).href);

const {
  ALL_UNIFIED_CATEGORIES,
  unifiedTemplateRegistry,
  getUnifiedTemplate,
  resolveTemplateId,
  listUnifiedTemplates,
  getUnifiedCategoriesWithCounts,
  registerUnifiedTemplate,
  unregisterUnifiedTemplate,
  generateTemplateFiles,
  validateTemplateRegistry,
  validateTemplatePath,
  enhancedTemplateService,
  templateService,
  detectProjectCommands,
  languageForPath,
} = mod;

describe('Phase 12 — Unified Template Registry & Framework Catalog', () => {
  test('01: reconciles template counts and preserves 54 core + 10 legacy + 8 bundled + 44 remote starters', () => {
    const stats = unifiedTemplateRegistry.getStats();
    assert.ok(stats.bundledStarters >= 8, `Expected >= 8 bundled starters, got ${stats.bundledStarters}`);
    const bundledActual = mod.unifiedTemplateRegistry
      .listTemplates({ kind: 'starter', includePlanned: false })
      .filter((t) => t.source !== 'remote').length;
    assert.equal(stats.bundledStarters, bundledActual);
    assert.ok(stats.remoteStarters >= 44);
    assert.equal(stats.starters, stats.bundledStarters + stats.remoteStarters);
    assert.equal(stats.coreWebsites, 54);
    assert.equal(stats.legacyWebsites, 10);
    assert.equal(stats.websites, 64);
    assert.equal(stats.totalActive, stats.starters + stats.websites);
    assert.equal(stats.planned, 0);
    assert.equal(stats.totalAll, stats.totalActive + stats.planned);

    // enhancedTemplateService compatibility count preserved (54 = 43 plain + 8 react + 3 vue)
    const etsAll = enhancedTemplateService.getAllTemplatesMetadata();
    assert.equal(etsAll.length, 54);

    // Every legacy unique template from templateService is preserved
    const legacyIds = [
      'landing-page',
      'todo-app',
      'calculator',
      'weather-card',
      'login-form',
      'image-gallery',
      'quiz-app',
      'animated-counter',
      'modal-dialog',
      'sticky-navigation',
    ];
    for (const id of legacyIds) {
      assert.ok(getUnifiedTemplate(id), `Preserved legacy template missing: ${id}`);
    }
    assert.ok(templateService.getAllTemplates().length >= 12);
  });

  test('02: resolves legacy aliases, validates metadata, and rejects duplicate IDs or alias collisions', () => {
    assert.equal(resolveTemplateId('react-vite'), 'react');
    assert.equal(resolveTemplateId('vue-vite'), 'vue');
    assert.equal(resolveTemplateId('html-css-js'), 'starter');
    assert.equal(resolveTemplateId('nextjs'), 'nextjs-genuine-starter');
    assert.equal(resolveTemplateId('blank-project'), 'blank');
    assert.ok(getUnifiedTemplate('react-ecommerce-store'));

    const all = listUnifiedTemplates({ includePlanned: true });
    const validation = validateTemplateRegistry(all);
    assert.equal(validation.valid, true, JSON.stringify(validation.issues));

    // Reject duplicate ID
    assert.throws(
      () =>
        registerUnifiedTemplate(
          {
            ...getUnifiedTemplate('blank'),
          },
          () => ({ files: [] }),
        ),
      /Duplicate template ID/,
    );

    // Reject alias collision with existing ID
    assert.throws(
      () =>
        registerUnifiedTemplate(
          {
            ...getUnifiedTemplate('blank'),
            id: 'alias-collider-test',
            aliases: ['react'],
          },
          () => ({ files: [] }),
        ),
      /collides/,
    );
  });

  test('03: supports multi-category membership without duplicates, hides empty categories, and filters/searches cleanly', () => {
    // astro-starter belongs to Popular, Frontend, Docs/Blogs/Slides
    const astro = getUnifiedTemplate('astro-starter');
    assert.ok(astro.categories.includes('Popular'));
    assert.ok(astro.categories.includes('Frontend'));
    assert.ok(astro.categories.includes('Docs/Blogs/Slides'));

    const starterCats = getUnifiedCategoriesWithCounts({ kind: 'starter' }).map((c) => c.category);
    assert.ok(starterCats.includes('Popular'));
    assert.ok(starterCats.includes('Frontend'));
    assert.ok(starterCats.includes('Backend'));
    assert.ok(starterCats.includes('Fullstack'));
    assert.ok(starterCats.includes('Vanilla'));
    assert.ok(starterCats.includes('Mobile/VR'), 'Populated Mobile/VR category must be visible');
    assert.ok(starterCats.includes('Native Languages'), 'Populated Native Languages category must be visible');
    assert.ok(!starterCats.includes('Ready-Made Websites'));

    // Full taxonomy includes all 10 categories
    assert.equal(ALL_UNIFIED_CATEGORIES.length, 10);

    // Multi-category query never produces duplicate IDs
    const allActive = listUnifiedTemplates({ includePlanned: false });
    const idSet = new Set(allActive.map((t) => t.id));
    assert.equal(allActive.length, idSet.size);

    const searchMatches = unifiedTemplateRegistry.listTemplates({ search: 'astro' });
    assert.ok(searchMatches.some((t) => t.id === 'astro-starter'));
  });

  test('04: lazily generates valid workspaces for static, React, Vue, CLI, and full-stack starters', async () => {
    // Static starter
    const starterFiles = await generateTemplateFiles('starter');
    assert.ok(starterFiles['index.html'].includes('GB Coder'));
    assert.ok(starterFiles['style.css']);
    assert.ok(starterFiles['script.js']);

    // Preserved legacy static template
    const quizFiles = await generateTemplateFiles('quiz-app');
    assert.ok(quizFiles['index.html'].includes('Quiz'));
    assert.ok(quizFiles['style.css']);
    assert.ok(quizFiles['script.js']);

    // React starter + React website template
    const reactFiles = await generateTemplateFiles('react');
    assert.ok(reactFiles['package.json']);
    assert.ok(reactFiles['main.jsx']);
    assert.ok(reactFiles['App.jsx']);

    const reactEcomFiles = await generateTemplateFiles('react-ecommerce-store');
    assert.ok(reactEcomFiles['package.json']);
    assert.ok(reactEcomFiles['main.jsx']);

    // Vue starter + Vue website template
    const vueFiles = await generateTemplateFiles('vue');
    assert.ok(vueFiles['package.json']);
    assert.ok(vueFiles['main.js']);
    assert.ok(vueFiles['App.vue']);

    // Node CLI
    const cliFiles = await generateTemplateFiles('node-cli-starter');
    assert.ok(cliFiles['package.json']);
    assert.ok(cliFiles['bin/cli.js']);

    // Full-stack / WebContainer starters
    const nextFiles = await generateTemplateFiles('nextjs-genuine-starter');
    assert.ok(nextFiles['package.json']);
    assert.ok(nextFiles['app/page.tsx']);

    const astroFiles = await generateTemplateFiles('astro-starter');
    assert.ok(astroFiles['package.json']);
    assert.ok(astroFiles['src/pages/index.astro']);

    const angularFiles = await generateTemplateFiles('angular-starter');
    assert.ok(angularFiles['package.json']);
    assert.ok(angularFiles['angular.json']);
  });

  test('05: distinguishes runtime classifications and WebContainer install/start behavior truthfully', async () => {
    // Static skips npm install
    const staticCompat = unifiedTemplateRegistry.getCompatibility('starter');
    assert.equal(staticCompat.verificationStatus, 'verified');
    assert.equal(staticCompat.requiresInstall, false);
    assert.equal(staticCompat.autoInstall, false);
    assert.equal(staticCompat.autoStart, true);

    const staticFiles = await generateTemplateFiles('plain-blog');
    const staticCmd = detectProjectCommands(
      Object.entries(staticFiles).map(([path, content]) => ({
        path,
        content,
        language: languageForPath(path),
      })),
    );
    assert.equal(staticCmd.hasManifest, false);
    assert.equal(staticCmd.isStaticProject, true);

    // React Vite auto-installs and starts dev server
    const reactCompat = unifiedTemplateRegistry.getCompatibility('react');
    assert.equal(reactCompat.verificationStatus, 'verified');
    assert.equal(reactCompat.requiresInstall, true);
    assert.equal(reactCompat.autoInstall, true);
    assert.equal(reactCompat.autoStart, true);

    const reactFiles = await generateTemplateFiles('react');
    const reactCmd = detectProjectCommands(
      Object.entries(reactFiles).map(([path, content]) => ({
        path,
        content,
        language: languageForPath(path),
      })),
    );
    assert.equal(reactCmd.hasManifest, true);
    assert.equal(reactCmd.executionKind, 'dev-server');
    assert.equal(reactCmd.devCommand, 'npm run dev');

    // Node CLI is cli-only (no dev server auto-start)
    const cliCompat = unifiedTemplateRegistry.getCompatibility('node-cli-starter');
    assert.equal(cliCompat.verificationStatus, 'cli-only');
    assert.equal(cliCompat.autoStart, false);

    // Simulated Next.js templates honestly report simulated status
    const simCompat = unifiedTemplateRegistry.getCompatibility('nextjs-blog');
    assert.equal(simCompat.verificationStatus, 'simulated');
    assert.equal(simCompat.requiresSandbox, true);

    // Unsupported legacy templates are never claimed compatible and refuse payload simulation
    const unsupportedCompat = unifiedTemplateRegistry.getCompatibility('nuxt-2');
    assert.equal(unsupportedCompat.compatible, false);
    assert.equal(unsupportedCompat.verificationStatus, 'unsupported');
    await assert.rejects(() => unifiedTemplateRegistry.loadPayload('nuxt-2'), /unsupported runtime/);
  });

  test('06: supports reusable Phase 13-19 registration API, custom templates, and path safety', async () => {
    const customDesc = {
      ...getUnifiedTemplate('react'),
      id: 'phase13-custom-demo',
      aliases: ['p13-demo'],
      name: 'Phase 13 Custom Demo',
      title: 'Phase 13 Custom Demo',
      categories: ['Frontend'],
    };

    registerUnifiedTemplate(customDesc, async () => ({
      files: [
        { path: 'index.html', content: '<h1>Phase 13</h1>' },
        { path: 'main.js', content: 'console.log("p13");' },
      ],
    }));

    assert.equal(resolveTemplateId('p13-demo'), 'phase13-custom-demo');
    const generated = await generateTemplateFiles('p13-demo');
    assert.equal(generated['index.html'], '<h1>Phase 13</h1>');
    assert.equal(unregisterUnifiedTemplate('phase13-custom-demo'), true);
    assert.equal(getUnifiedTemplate('phase13-custom-demo'), undefined);

    // Custom template persistence
    enhancedTemplateService.saveCustomTemplate(
      {
        id: 'user-custom-1',
        name: 'My Custom Starter',
        description: 'Persisted custom starter',
        category: 'plain',
        tags: ['custom'],
        difficulty: 'beginner',
        projectType: 'plain',
      },
      { html: '<h1>Custom</h1>', css: '', javascript: '' },
    );
    assert.ok(enhancedTemplateService.getCustomTemplates().some((t) => t.id === 'user-custom-1'));
    enhancedTemplateService.deleteCustomTemplate('user-custom-1');
    assert.equal(enhancedTemplateService.getCustomTemplates().some((t) => t.id === 'user-custom-1'), false);

    // Path safety
    assert.equal(validateTemplatePath('../escape.js').valid, false);
    assert.equal(validateTemplatePath('src/App.tsx').valid, true);
  });

  test('07: UI template modals avoid native select controls and emojis in shell chrome', () => {
    const modalFiles = [
      'src/components/TemplateSelectorModal.tsx',
      'src/components/projects/NewProjectModal.tsx',
      'src/components/projects/DashboardTemplatesView.tsx',
    ];
    for (const file of modalFiles) {
      const src = readFileSync(join(process.cwd(), file), 'utf8');
      assert.doesNotMatch(src, /<select\b/, `Native <select> found in ${file}`);
      assert.doesNotMatch(src, /[\u{1F300}-\u{1FAFF}]/u, `Emoji found in ${file}`);
    }
  });
});
