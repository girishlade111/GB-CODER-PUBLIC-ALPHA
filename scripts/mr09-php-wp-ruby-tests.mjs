/**
 * MR-09 Targeted Unit & Static Verification Suite:
 * Advanced PHP, WordPress & Ruby Ecosystem
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-mr09-tests-'));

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
        name: 'stub-webcontainer',
        setup(build) {
          build.onResolve({ filter: /^@webcontainer\/api$/ }, () => ({
            path: '@webcontainer/api',
            namespace: 'stub',
          }));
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
  const eco = await bundleAndImport('src/services/nativeRuntime/phpWordPressRubyEcosystem.ts', 'eco.mjs');
  const pd = await bundleAndImport('src/services/import/projectDetection.ts', 'pd.mjs');
  const rt = await bundleAndImport('src/services/runtime/index.ts', 'rt.mjs');
  const starters = await bundleAndImport('src/services/templates/starters/builtinStarters.ts', 'starters.mjs');
  const catalog = await bundleAndImport('src/services/templates/templateCatalogData.ts', 'catalog.mjs');

  await test('T01: Composer parser extracts PSR-4, warns on network installs, rejects incompatible PHP extensions', () => {
    const res = eco.parseComposerJson([
      {
        path: 'composer.json',
        language: 'json',
        content: JSON.stringify({
          name: 'demo/app',
          require: { php: '^8.3', 'slim/slim': '^4.0', 'ext-pcntl': '*', 'ext-redis': '*' },
          autoload: { 'psr-4': { 'App\\': 'src/' } },
        }),
      },
    ]);
    assert.equal(res.hasComposer, true);
    assert.equal(res.psr4['App\\'], 'src/');
    assert.equal(res.incompatibleExtensions.length, 2);
    assert.ok(res.warnings.some((w) => /Composer network/i.test(w)));
  });

  await test('T02: Gemfile parser rejects native C gems and marks pure-Ruby gems as CSP-blocked', () => {
    const gems = eco.parseGemfile([
      {
        path: 'Gemfile',
        language: 'ruby',
        content: "source 'https://rubygems.org'\ngem 'rails', '~> 7.2'\ngem 'nokogiri'\ngem 'pg'\ngem 'sinatra', '~> 4.0'\n",
      },
    ]);
    const byName = new Map(gems.map((g) => [g.name, g.status]));
    assert.equal(byName.get('rails'), 'incompatible-native');
    assert.equal(byName.get('nokogiri'), 'incompatible-native');
    assert.equal(byName.get('pg'), 'incompatible-native');
    assert.equal(byName.get('sinatra'), 'bundler-blocked-csp');
  });

  await test('T03: WordPress workspace inspector detects plugins/themes and rejects unsafe blueprint paths', () => {
    const inv = eco.inspectWordPressWorkspace([
      { path: 'wp-content/plugins/gb-demo/gb-demo.php', language: 'php', content: '<?php' },
      { path: 'wp-content/themes/gb-theme/style.css', language: 'css', content: '/* Theme */' },
      {
        path: 'blueprint.json',
        language: 'json',
        content: JSON.stringify({
          siteTitle: 'Demo',
          activatePlugin: '../escape.php',
          steps: [{ pluginZipFile: { resource: 'url', url: 'https://evil.example/p.zip' } }],
        }),
      },
    ]);
    assert.deepEqual(inv.plugins, ['gb-demo']);
    assert.deepEqual(inv.themes, ['gb-theme']);
    assert.equal(inv.blueprintPlugin, undefined);
    assert.ok(inv.warnings.some((w) => /unsafe activatePlugin/i.test(w)));
    assert.ok(inv.warnings.some((w) => /Remote blueprint URL/i.test(w)));
  });

  await test('T04: PHP and Ruby framework compatibility matrices are truthful about sockets & CSP', () => {
    const phpMap = new Map(eco.PHP_WEB_FRAMEWORK_MATRIX.map((m) => [m.framework, m]));
    assert.equal(phpMap.get('php-stdlib')?.status, 'supported');
    assert.equal(phpMap.get('wordpress')?.status, 'experimental');
    assert.equal(phpMap.get('slim')?.composerNetworkAllowed, false);
    assert.equal(phpMap.get('laravel')?.socketServerSupported, false);
    assert.equal(phpMap.get('symfony')?.socketServerSupported, false);

    const rbMap = new Map(eco.RUBY_WEB_FRAMEWORK_MATRIX.map((m) => [m.framework, m]));
    assert.equal(rbMap.get('rack-stdlib')?.status, 'supported');
    assert.equal(rbMap.get('sinatra')?.bundlerNetworkAllowed, false);
    assert.equal(rbMap.get('rails')?.status, 'unsupported');
    assert.equal(rbMap.get('hanami')?.status, 'unsupported');
  });

  await test('T05: PHP & Ruby diagnostics classify key error categories accurately', () => {
    assert.equal(eco.diagnosePhpOutput("Fatal error: Uncaught Error: Class 'App\\Foo' not found")?.category, 'autoload_error');
    assert.equal(eco.diagnosePhpOutput('Parse error: syntax error, unexpected end of file')?.category, 'syntax_error');
    assert.equal(eco.diagnosePhpOutput('PDOException: SQLSTATE[HY000] [2002] Connection refused')?.category, 'database_error');
    assert.equal(eco.diagnosePhpOutput('Call to undefined function proc_open()')?.category, 'unsupported_os_function');

    assert.equal(eco.diagnoseRubyOutput('LoadError: cannot load such file -- nokogiri')?.category, 'native_gem_unsupported');
    assert.equal(eco.diagnoseRubyOutput('LoadError: cannot load such file -- missing_lib')?.category, 'load_error');
    assert.equal(eco.diagnoseRubyOutput('NotImplementedError: fork() function is unimplemented')?.category, 'socket_or_process_unsupported');
    assert.equal(eco.diagnoseRubyOutput('SyntaxError: unexpected end')?.category, 'syntax_error');
  });

  await test('T06: projectDetection recognizes pure Ruby vs Rails/native-gem Ruby', () => {
    const pure = pd.detectFramework([{ path: 'main.rb', content: 'puts "hi"' }]);
    assert.equal(pure.primaryFramework, 'ruby');
    assert.equal(pure.runtimeSupport, 'experimental');

    const rails = pd.detectFramework([
      { path: 'Gemfile', content: "gem 'rails', '~> 7.2'\ngem 'pg'\n" },
      { path: 'app.rb', content: 'puts "rails"' },
    ]);
    assert.equal(rails.primaryFramework, 'ruby');
    assert.equal(rails.runtimeSupport, 'unsupported');
  });

  await test('T07: RuntimeRegistry registers ruby-wasm@2.10.1 with SHA-256 verification and lazy adapter', () => {
    const desc = rt.defaultRuntimeRegistry.get('ruby-wasm');
    assert.ok(desc);
    assert.equal(desc.version, '2.10.1');
    assert.equal(desc.supportLevel, 'experimental');
    assert.equal(desc.assetIntegrity.hashesVerified, true);
    assert.equal(desc.license.spdx, 'MIT AND (BSD-2-Clause OR Ruby) AND (MIT OR Apache-2.0)');
    assert.equal(rt.defaultRuntimeRegistry.hasAdapter('ruby-wasm'), true);
    assert.equal(eco.RUBY_STDLIB_WASM_SHA256.length, 64);
  });

  await test('T08: Ruby & PHP/WP adapters enforce strict pinned CDN prefixes and zero cloud fallback', () => {
    const rubySrc = fs.readFileSync(path.join(ROOT, 'src/services/nativeRuntime/adapters/rubyWorkerAdapter.ts'), 'utf8');
    assert.ok(rubySrc.includes('buildWorkerSecurityPreamble(RUBY_ALLOWED_PREFIXES)'));
    assert.ok(rubySrc.includes('RUBY_STDLIB_WASM_SHA256'));
    assert.ok(!rubySrc.includes('rubygems.org'));
    assert.ok(!rubySrc.includes('e2b.dev'));

    const phpSrc = fs.readFileSync(path.join(ROOT, 'src/services/nativeRuntime/adapters/phpWorkerAdapter.ts'), 'utf8');
    assert.ok(phpSrc.includes('WP_CORE_SHA256'));
    assert.ok(phpSrc.includes('WP_SQLITE_SHA256'));
    assert.ok(phpSrc.includes('wpExportSnapshot'));
    assert.ok(phpSrc.includes('wpImportSnapshot'));
  });

  await test('T09: New PHP, WordPress & Ruby builtin starters are lazy (autoStart: false) and registered', () => {
    for (const id of ['php-mvc-starter', 'wordpress-theme-plugin-starter', 'ruby-starter', 'ruby-rack-starter']) {
      const entry = catalog.BUILTIN_REGISTRY_ENTRIES.find((e) => e.descriptor.id === id);
      assert.ok(entry, `Missing catalog entry ${id}`);
      assert.equal(entry.descriptor.startupConfig.autoStart, false, `${id} must stay lazy`);
      assert.equal(entry.descriptor.startupConfig.autoInstall, false, `${id} must not auto-install`);
      const payload = starters.getBuiltinStarterPayload(id);
      assert.ok(payload?.files?.length >= 2, `Missing files for ${id}`);
    }
  });

  console.log(`\nALL ${passed}/${passed} MR-09 targeted tests passed.`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
