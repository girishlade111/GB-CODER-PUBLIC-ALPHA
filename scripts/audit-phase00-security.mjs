import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import vm from 'node:vm';

const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const moduleFromTs = (text) => import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(text)).toString('base64')}`);
const storage = () => {
  const map = new Map();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
};

test('both GitHub functions reject invalid keys and preserve compatible ciphertext', async () => {
  const modules = [];
  for (const name of ['github-app-auth', 'github-app-git-proxy']) {
    const text = source(`supabase/functions/${name}/index.ts`);
    assert.match(text, /Deno\.env\.get\('GITHUB_APP_ENCRYPTION_KEY'\) \?\? ''/);
    assert.match(text, /parseEncryptionKey\(env\.githubAppEncryptionKey\);\s*\} catch \{[\s\S]{0,250}status: 503/);
    const helpers = ['parseEncryptionKey', 'encryptToken', 'decryptToken'].map((symbol) => {
      const pattern = new RegExp(`^(?:export )?((?:async )?function ${symbol}\\([^\\n]*\\n[\\s\\S]*?^\\})`, 'm');
      const match = pattern.exec(text);
      assert.ok(match, symbol);
      return `export ${match[1]}`;
    }).join('\n');
    modules.push(await moduleFromTs(helpers));
  }
  const [auth, proxy] = modules;
  for (const mod of modules) {
    for (const key of ['', 'short test sample', 'a'.repeat(33), 'é'.repeat(32)]) {
      assert.throws(() => mod.parseEncryptionKey(key), /invalid github app encryption configuration/i);
    }
    assert.equal(mod.parseEncryptionKey('é'.repeat(16)).byteLength, 32);
    assert.equal(mod.parseEncryptionKey(Buffer.alloc(32, 17).toString('base64')).byteLength, 32);
  }
  const key = '1a'.repeat(32);
  const encrypted = await auth.encryptToken('synthetic token fixture', key);
  assert.equal(await proxy.decryptToken(encrypted, key), 'synthetic token fixture');
  await assert.rejects(proxy.decryptToken(encrypted, '2b'.repeat(32)));
});

test('opaque preview policies and detached reload are present in source', () => {
  for (const file of [
    'components/PreviewSharePage.tsx',
    'components/preview/LivePreviewPopoutPage.tsx',
    'components/vscode/NativeRuntimePreview.tsx',
  ]) {
    const text = source(`src/${file}`);
    assert.match(text, /sandbox="allow-scripts/);
    assert.doesNotMatch(text, /sandbox="[^"]*allow-same-origin/);
  }
  const workbenchText = source('src/components/workbench/WorkbenchLivePreview.tsx');
  assert.match(workbenchText, /sandbox="allow-scripts"/);
  assert.match(source('src/components/preview/LivePreviewPopoutPage.tsx'), /key=\{srcDocRevision\}/);
});

test('console parser accepts a benign current-shape message and ignores invalid inputs', async () => {
  const { CONSOLE_BRIDGE_CHANNEL, parseBridgeMessage } = await moduleFromTs(source('src/services/consoleBridge.ts'));
  const frame = {};
  const data = { channel: CONSOLE_BRIDGE_CHANNEL, kind: 'console', runId: 'fixture-run', level: 'info', origin: 'console', args: [{ kind: 'string', value: 'fixture ready' }], stack: [], timestamp: 1, seq: 0, groupDepth: 0 };
  const event = { data, source: frame, origin: 'null' };
  assert.equal(parseBridgeMessage(event, frame), data);
  assert.equal(parseBridgeMessage(event, null), null);
  assert.equal(parseBridgeMessage({ ...event, source: {} }, frame), null);
  assert.equal(parseBridgeMessage({ ...event, origin: 'https://preview.example' }, frame), null);
  assert.equal(parseBridgeMessage({ ...event, data: { ...data, args: [] , runId: '' } }, frame), null);
  assert.equal(parseBridgeMessage({ ...event, data: { ...data, args: [{ kind: 'string', value: 'x'.repeat(10001) }] } }, frame), null);
  assert.match(source('src/services/consoleBridge.ts'), /runId/);
});

test('legacy settings move to tab memory and custom session bindings rehydrate', async () => {
  const localStorage = storage();
  const sessionStorage = storage();
  globalThis.window = { localStorage, sessionStorage };
  const keyPath = 'src/services/ai/keyManager.ts';
  const text = source(keyPath).replace(
    /^import \{ AiProviderId(?:, isMockProviderAllowed)? \}.*$/m,
    'const isMockProviderAllowed = () => false;',
  );
  const { keyManager, migrateLegacyAiSettings, LEGACY_AI_SETTINGS_KEY } = await moduleFromTs(text);
  localStorage.setItem(LEGACY_AI_SETTINGS_KEY, '{');
  assert.doesNotThrow(migrateLegacyAiSettings);
  keyManager.setApiKey('inception', 'newer-fixture');
  localStorage.setItem(LEGACY_AI_SETTINGS_KEY, JSON.stringify({ aiProvider: 'atria', atriaApiKey: 'atria-fixture', inceptionApiKey: 'old-fixture', editorFontSize: 12 }));
  migrateLegacyAiSettings();
  migrateLegacyAiSettings();
  assert.equal(keyManager.getApiKey('atria'), 'atria-fixture');
  assert.equal(keyManager.getApiKey('inception'), 'newer-fixture');
  assert.deepEqual(JSON.parse(localStorage.getItem(LEGACY_AI_SETTINGS_KEY)), { aiProvider: 'atria', editorFontSize: 12 });
  assert.equal(sessionStorage.getItem('gbcoder_ai_key_session_atria'), null);
  sessionStorage.setItem('gbcoder_ai_key_session_custom-fixture', 'custom-fixture-key');
  sessionStorage.setItem('gbcoder_ai_key_session_custom-fixture_origins', JSON.stringify(['https://provider.example']));
  assert.equal(keyManager.getApiKey('custom-fixture'), 'custom-fixture-key');
  assert.equal(keyManager.isOriginAuthorized('custom-fixture', 'https://provider.example/v1'), true);
  assert.equal(keyManager.isOriginAuthorized('custom-fixture', 'https://other.example/v1'), false);
  keyManager.clearApiKey('custom-fixture');
  assert.equal(keyManager.getApiKey('custom-fixture'), '');
  delete globalThis.window;
});

test('approval is required for edits and terminal actions but not low-risk reads', async () => {
  const text = source('src/services/ai/tools/permissionController.ts').replace(/^import .* from '.\/types';\r?$/m, '');
  const { PermissionController } = await moduleFromTs(text);
  assert.equal(PermissionController.requiresApproval('read', 'low'), false);
  assert.equal(PermissionController.requiresApproval('read', 'high'), true);
  assert.equal(PermissionController.requiresApproval('edit', 'low'), true);
  assert.equal(PermissionController.requiresApproval('terminal', 'low'), true);
});

test('external library tags escape query delimiters and require HTTPS', async () => {
  const { generateExternalLibraryTags, validateNewExternalLibrary } = await moduleFromTs(
    source('src/services/externalLibraryValidation.ts'),
  );
  const ok = validateNewExternalLibrary({ name: 'fixture', type: 'js', url: 'https://cdn.example/library.js?a=1&b=2' }, []);
  assert.equal(ok.ok, true);
  const insecure = validateNewExternalLibrary({ name: 'insecure transport', type: 'css', url: 'http://cdn.example/style.css' }, []);
  assert.equal(insecure.ok, false);
  const tags = generateExternalLibraryTags([
    ok.library,
    { id: 'bad', name: 'insecure transport', type: 'css', url: 'http://cdn.example/style.css' },
  ]);
  const html = `${tags.headHtml}\n${tags.bodyHtml}`;
  assert.match(html, /library\.js\?a=1&amp;b=2/);
  assert.doesNotMatch(html, /style\.css/);
});

test('storage shim installs in-memory storage only when real storage throws', async () => {
  const { PREVIEW_STORAGE_SHIM_SCRIPT } = await moduleFromTs(source('src/services/consoleBridge.ts'));
  const inner = PREVIEW_STORAGE_SHIM_SCRIPT.replace(/^<script>\n/, '').replace(/\n<\/script>$/, '');

  // Opaque-origin behaviour: reading window.localStorage throws.
  const opaqueWindow = {};
  Object.defineProperty(opaqueWindow, 'localStorage', { get() { throw new Error('SecurityError'); }, configurable: true });
  Object.defineProperty(opaqueWindow, 'sessionStorage', { get() { throw new Error('SecurityError'); }, configurable: true });
  vm.runInNewContext(inner, { window: opaqueWindow });
  opaqueWindow.localStorage.setItem('k', 'v');
  assert.equal(opaqueWindow.localStorage.getItem('k'), 'v');
  assert.equal(opaqueWindow.localStorage.key(0), 'k');
  assert.equal(opaqueWindow.localStorage.length, 1);
  opaqueWindow.localStorage.removeItem('k');
  assert.equal(opaqueWindow.localStorage.getItem('k'), null);
  assert.equal(opaqueWindow.sessionStorage.getItem('k'), null);

  // Working storage is left untouched (same object identity).
  const realStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  const normalWindow = { localStorage: realStorage, sessionStorage: realStorage };
  vm.runInNewContext(inner, { window: normalWindow });
  assert.equal(normalWindow.localStorage, realStorage);

  for (const file of ['components/PreviewSharePage.tsx', 'components/preview/LivePreviewPopoutPage.tsx', 'services/webcontainer/staticServerAdapter.ts']) {
    assert.match(source(`src/${file}`), /PREVIEW_STORAGE_SHIM_SCRIPT/);
  }
  assert.doesNotMatch(source('src/components/TemplateSelectorModal.tsx'), /allow-same-origin/);
});

test('output redacts active fixture keys and sensitive headers while preserving normal text', async () => {
  const text = source('src/services/logging/outputLogService.ts').replace(
    /^import .* from '..\/ai\/keyManager';\r?$/m,
    "const keyManager = { getAllActiveKeys: () => ['synthetic-active-key'] };",
  );
  const { outputLogService } = await moduleFromTs(text);
  outputLogService.appendLog('runtime', 'info', 'ordinary log with synthetic-active-key and x-api-key: fixture-header-value');
  const message = outputLogService.getLogs().at(-1).message;
  assert.match(message, /^ordinary log/);
  assert.doesNotMatch(message, /synthetic-active-key|fixture-header-value/);
});
