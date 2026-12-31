/**
 * Final-build, real-runtime FEATURE-013 acceptance. No evidence files.
 * --case=exact-clsx,terminal-dedup,invalid-race,ai-patch,python-pyodide,monorepo
 * Each selected case must PASS; BLOCKED and missing evidence are nonzero.
 */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';

const PORT = Number(process.env.PORT || 4262);
const URL = `http://127.0.0.1:${PORT}`;
const CASES = ['exact-clsx', 'terminal-dedup', 'invalid-race', 'ai-patch', 'python-pyodide', 'monorepo'];
const selected = process.argv.find((a) => a.startsWith('--case='))?.slice(7).split(',') || CASES;
assert.ok(selected.length && selected.every((name) => CASES.includes(name)), 'Unknown/empty case selection');
const json = (value) => JSON.stringify(value, null, 2);
const main = `import React from 'react';\nlet n=0;\nconst b=document.createElement('button');b.id='ctr';b.textContent='READY:0';b.onclick=()=>b.textContent='READY:'+ ++n;document.querySelector('#app').replaceChildren(b);console.log(React.version);\n`;
const manifest = (deps = {}, scripts = {}) => ({
  name: 'f013-disposable', private: true, version: '1.0.0', type: 'module',
  scripts: { dev: 'vite --host --port 5173', ...scripts },
  dependencies: { react: '18.3.1', ...deps }, devDependencies: { vite: '5.4.11' },
});
const viteFiles = (deps = {}) => [
  { path: 'package.json', content: json(manifest(deps)), language: 'json' },
  { path: 'index.html', content: '<div id="app"></div><script type="module" src="/src/main.js"></script>', language: 'html' },
  { path: 'src/main.js', content: main, language: 'javascript' },
];
class Blocked extends Error {}

// This Playwright version tests Promise truthiness in waitForFunction. Await the
// evaluated value in Node so filesystem/IndexedDB predicates cannot pass early.
async function waitFor(page, predicate, arg = null, { timeout = 30000 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await page.evaluate(predicate, arg)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Evidence predicate timed out after ${timeout}ms: ${predicate.toString().slice(0, 180)}`);
}

async function seed(page, id, files, entry = 'src/main.js') {
  await page.evaluate(({ id, files, entry }) => new Promise((resolve, reject) => {
    const req = indexedDB.open('gb-coder-projects-db', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('projectFiles')) {
        db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] }).createIndex('projectId', 'projectId');
      }
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
      tx.objectStore('projects').put({ id, name: id, projectType: 'vite', entry, trustLevel: 'trusted',
        editorStyle: 'vscode', createdAt: Date.now(), updatedAt: Date.now(), lastOpenedAt: Date.now(), fileCount: files.length });
      for (const file of files) tx.objectStore('projectFiles').put({ ...file, projectId: id, updatedAt: Date.now() });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), { id, files, entry });
}

async function runtimeRead(page, path) {
  return page.evaluate(async (path) => {
    const wc = window.__GBCODER_WEBCONTAINER_SERVICE__?.getInstance();
    if (!wc) throw new Error('WebContainer missing');
    try { return await wc.fs.readFile(path, 'utf-8'); }
    catch (error) { if (/ENOENT/.test(String(error))) return null; throw error; }
  }, path);
}
async function runtimeJson(page, path) {
  const text = await runtimeRead(page, path);
  assert.notEqual(text, null, `Missing required runtime file: ${path}`);
  return JSON.parse(text);
}
async function packages(page) {
  if (!await page.getByTestId('dependencies-panel-sync-card').isVisible()) {
    await page.getByTestId('activity-bar-packages').click();
  }
  await page.getByTestId('dependencies-panel-sync-card').waitFor();
}
async function state(page, target, expected) {
  await packages(page);
  await waitFor(page, ({ target, expected }) =>
    new RegExp(expected).test(document.querySelector(`[data-testid="dep-sync-state-${target}"]`)?.textContent || ''),
  { target, expected }, { timeout: 90000 });
}
async function edit(page, pid, path, content, checkRuntime = true) {
  if (!await page.getByTestId('vscode-file-tree').isVisible()) await page.getByTestId('activity-bar-explorer').click();
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i++) {
    const folderPath = parts.slice(0, i).join('/');
    const child = page.locator(`[data-testid="tree-file"][data-path="${path}"]`);
    if (!await child.isVisible()) {
      const folder = page.locator(`[data-testid="tree-folder"][data-path="${folderPath}"]`);
      if (await folder.isVisible()) await folder.click();
    }
  }
  await page.locator(`[data-testid="tree-file"][data-path="${path}"]`).click();
  await waitFor(page, ({ pid, path }) => {
    const model = window.currentEditor?.getModel();
    return model && decodeURIComponent(model.uri.path) === `/__gb_projects__/${pid}/${path}`;
  }, { pid, path }, { timeout: 15000 });
  const uri = await page.evaluate(({ pid, path, content }) => {
    const editor = window.currentEditor;
    const model = editor?.getModel();
    if (!model || decodeURIComponent(model.uri.path) !== `/__gb_projects__/${pid}/${path}`) throw new Error('Wrong active Monaco model URI/project');
    editor.focus();
    model.setValue(content);
    return model.uri.toString();
  }, { pid, path, content });
  console.log(`  editor=${uri}, project=${pid}`);
  await page.keyboard.press('Control+S');
  await waitFor(page, async ({ pid, path, content }) => {
    const value = await new Promise((resolve, reject) => {
      const req = indexedDB.open('gb-coder-projects-db', 1);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const get = db.transaction('projectFiles').objectStore('projectFiles').get([pid, path]);
        get.onsuccess = () => { db.close(); resolve(get.result?.content); };
        get.onerror = () => reject(get.error);
      };
    });
    return value === content;
  }, { pid, path, content }, { timeout: 20000 });
  if (checkRuntime) await waitFor(page, async ({ path, content, pid }) => {
    const service = window.__GBCODER_WEBCONTAINER_SERVICE__;
    if (service?.getActiveProjectId() !== pid) throw new Error('Wrong active runtime project');
    try { return await service.getInstance().fs.readFile(path, 'utf-8') === content; } catch { return false; }
  }, { path, content, pid }, { timeout: 20000 });
}
async function installed(page, name, version, root = '') {
  const path = `${root ? root + '/' : ''}node_modules/${name}/package.json`;
  await waitFor(page, async ({ path, version, root, name }) => {
    try {
      if (window.__F013?.installs.some((run) => !run.done)) return false;
      const fs = window.__GBCODER_WEBCONTAINER_SERVICE__.getInstance().fs;
      const pkg = JSON.parse(await fs.readFile(path, 'utf-8'));
      const lock = JSON.parse(await fs.readFile(`${root ? root + '/' : ''}package-lock.json`, 'utf-8'));
      return pkg.version === version && lock.packages[`node_modules/${name}`]?.version === version;
    }
    catch { return false; }
  }, { path, version, root, name }, { timeout: 90000 });
  const pkg = await runtimeJson(page, path);
  const lock = await runtimeJson(page, `${root ? root + '/' : ''}package-lock.json`);
  assert.equal(pkg.version, version);
  assert.equal(lock.packages[`node_modules/${name}`].version, version, 'Installed/locked version mismatch');
  console.log(`  installed ${path}=${pkg.version}, lock=${lock.packages[`node_modules/${name}`].version}`);
}
async function interactive(page) {
  await waitFor(page, () => window.__GBCODER_WEBCONTAINER_SERVICE__?.getState().serverUrl, null, { timeout: 60000 });
  const previewFrame = page.locator('iframe').filter({ visible: true });
  if (!page.frames().some((f) => f.url().includes('webcontainer-api.io'))) {
    const preview = page.locator('[data-testid="activity-bar-preview"], [data-testid="secondary-bar-preview"]').first();
    if (await preview.isVisible()) await preview.click();
  }
  await previewFrame.first().waitFor({ timeout: 30000 });
  const deadline = Date.now() + 30000;
  while (!page.frames().some((f) => f.url().includes('webcontainer-api.io')) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const frame = page.frames().find((f) => f.url().includes('webcontainer-api.io'));
  assert.ok(frame, 'Missing live preview frame');
  const button = frame.locator('#ctr');
  await button.waitFor({ timeout: 30000 });
  await button.click();
  await button.evaluate((button) => {
    if (!/READY:[1-9]|CLSX:active:[1-9]|AI:active:[1-9]/.test(button.textContent)) throw new Error(`App did not respond: ${button.textContent}`);
  });
  assert.equal(await page.evaluate(() => window.__F013.instance === window.__GBCODER_WEBCONTAINER_SERVICE__.getInstance()), true, 'Container was replaced');
}
async function instrument(page) {
  await page.evaluate(() => {
    const service = window.__GBCODER_WEBCONTAINER_SERVICE__;
    window.__F013 = { instance: service.getInstance(), installs: [], commands: [], hold: false, held: false, release: null };
    const original = service.installDependencies.bind(service);
    service.installDependencies = async (options) => {
      const record = { cwd: options.cwd || '/', done: false, exitCode: null };
      window.__F013.installs.push(record);
      const result = await original(options);
      record.exitCode = result.exitCode;
      if (window.__F013.hold) {
        window.__F013.hold = false;
        window.__F013.held = true;
        await new Promise((resolve) => { window.__F013.release = resolve; });
      }
      record.done = true;
      return result;
    };
  });
}
async function terminal(page, command) {
  if (!await page.getByTestId('terminal-unified-panel').isVisible()) {
    await page.getByRole('button', { name: 'Toggle Terminal', exact: true }).click();
  }
  await page.getByTestId('terminal-unified-panel').waitFor({ state: 'visible' });
  const textarea = page.locator('.xterm-helper-textarea').first();
  await textarea.waitFor({ state: 'attached', timeout: 20000 });
  await textarea.focus();
  await page.keyboard.type(command);
  await page.evaluate((command) => window.__F013.commands.push(command), command);
  await page.keyboard.press('Enter');
}
async function count(page) { return page.evaluate(() => window.__F013.installs.length); }
async function quiescent(page, expected) {
  // A bounded observation window is necessary to prove absence of a delayed duplicate.
  await waitFor(page, ({ expected, start }) => {
    if (window.__F013.installs.length !== expected) throw new Error('Duplicate automatic installation');
    return Date.now() - start >= 3500;
  }, { expected, start: Date.now() }, { timeout: 6000 });
}
async function openFixture(page, files = viteFiles({ clsx: '2.1.0' }), entry, targets = []) {
  const pid = `f013-final-${Date.now()}`;
  await page.goto(`${URL}/app`, { waitUntil: 'domcontentloaded' });
  await seed(page, pid, files, entry);
  await page.goto(`${URL}/app/projects/${pid}`, { waitUntil: 'domcontentloaded' });
  if (targets.length) {
    await page.getByTestId('activity-bar-runtimes').click();
    await page.getByTestId(`runtime-plan-stage-${targets[0]}`).waitFor({ timeout: 30000 });
    const trust = page.getByTestId(`runtime-plan-target-${targets[0]}`).getByRole('button', { name: 'Review & Approve Trust' });
    if (await trust.isVisible()) {
      await trust.click();
      await page.reload({ waitUntil: 'domcontentloaded' });
      if (!await page.getByTestId(`runtime-plan-stage-${targets[0]}`).isVisible()) {
        await page.getByTestId('activity-bar-runtimes').click();
      }
      await waitFor(page, (target) => {
        const text = document.querySelector(`[data-testid="runtime-plan-stage-${target}"]`)?.textContent;
        return Boolean(text && !/Awaiting Trust/i.test(text));
      },
      targets[0], { timeout: 30000 });
    }
    for (const target of targets) {
      await page.getByTestId(`runtime-plan-stage-${target}`).waitFor({ timeout: 30000 });
      const start = page.getByTestId(`runtime-plan-start-${target}`);
      if (await start.isVisible()) await start.click();
      await waitFor(page, (target) => /Ready|Running/i.test(
        document.querySelector(`[data-testid="runtime-plan-stage-${target}"]`)?.textContent || ''),
      target, { timeout: 120000 });
    }
    const preview = page.getByTestId(`runtime-plan-port-${targets[0]}`);
    if (await preview.isVisible()) await preview.click();
  }
  try {
    await waitFor(page, () => window.__GBCODER_WEBCONTAINER_SERVICE__?.getState().serverUrl, null, { timeout: 120000 });
  } catch {
    const diagnostics = await page.evaluate(() => ({
      runtime: window.__GBCODER_WEBCONTAINER_SERVICE__?.getState(),
      text: document.body.innerText.slice(-1800),
    }));
    throw new Blocked(`Runtime startup unavailable: ${JSON.stringify(diagnostics)}`);
  }
  await instrument(page);
  return pid;
}

async function exact(page) {
  const pid = await openFixture(page);
  await installed(page, 'clsx', '2.1.0');
  const clsxMain = `import clsx from 'clsx';import React from 'react';let n=0;const b=document.createElement('button');b.id='ctr';const render=()=>b.textContent='CLSX:'+clsx(n>0&&'active')+':'+n;b.onclick=()=>{n++;render()};document.querySelector('#app').replaceChildren(b);render();console.log(React.version);`;
  await edit(page, pid, 'src/main.js', clsxMain);
  await interactive(page);
  await edit(page, pid, 'package.json', json(manifest({ clsx: '2.1.1' })));
  await installed(page, 'clsx', '2.1.1');
  await state(page, 'wc:root', 'Up To Date');
  await edit(page, pid, 'src/main.js', main);
  await edit(page, pid, 'package.json', json(manifest()));
  await waitFor(page, async () => {
    try {
      const fs = window.__GBCODER_WEBCONTAINER_SERVICE__.getInstance().fs;
      const lock = JSON.parse(await fs.readFile('package-lock.json', 'utf-8'));
      return !lock.packages[''].dependencies.clsx && !lock.packages['node_modules/clsx'];
    } catch { return false; }
  }, null, { timeout: 90000 });
  assert.equal(await runtimeRead(page, 'node_modules/clsx/package.json'), null, 'Removed nontransitive package still installed');
  await installed(page, 'react', '18.3.1');
  await installed(page, 'vite', '5.4.11');
  await state(page, 'wc:root', 'Up To Date');
  await interactive(page);
  assert.equal(await count(page), 2, 'Update and removal require exactly two reconciliations');
  await quiescent(page, 2);
  return 'clsx 2.1.0 -> 2.1.1 -> absent; lock agrees; React/Vite usable; 2 installs; same container';
}

async function terminalCase(page) {
  const pid = await openFixture(page);
  await terminal(page, 'npm install --no-audit --no-fund tinycolor2@1.6.0');
  await installed(page, 'tinycolor2', '1.6.0');
  assert.match((await runtimeJson(page, 'package.json')).dependencies.tinycolor2, /1\.6\.0/);
  await state(page, 'wc:root', 'Up To Date');
  await quiescent(page, 0);
  await terminal(page, 'npm install --no-audit --no-fund f013-nonexistent-pkg-99999999');
  await state(page, 'wc:root', 'Failed');
  await installed(page, 'react', '18.3.1');
  // An authorized disposable lifecycle fixture holds a real npm process until Ctrl+C.
  const pkg = await runtimeJson(page, 'package.json');
  pkg.scripts.postinstall = `node -e "require('fs').writeFileSync('.f013-cancel-running','yes');setTimeout(()=>{},60000)"`;
  await edit(page, pid, 'package.json', json(pkg));
  await terminal(page, 'npm install --foreground-scripts --no-audit --no-fund');
  await waitFor(page, async () => {
    try { return await window.__GBCODER_WEBCONTAINER_SERVICE__.getInstance().fs.readFile('.f013-cancel-running', 'utf-8') === 'yes'; }
    catch { return false; }
  }, null, { timeout: 60000 });
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.press('Control+C');
  await state(page, 'wc:root', 'Cancelled');
  assert.equal(await count(page), 0);
  return '1 terminal add; 0 automatic duplicates; real 404 Failed; live npm lifecycle cancelled with populated node_modules';
}

async function race(page) {
  const pid = await openFixture(page);
  await page.evaluate(() => { window.__F013.hold = true; });
  await edit(page, pid, 'package.json', json(manifest({ clsx: '2.1.1' })));
  await waitFor(page, () => window.__F013.held, null, { timeout: 90000 });
  assert.equal(await page.evaluate(() => window.__F013.installs[0].exitCode), 0);
  const invalid = '{"dependencies": {';
  await edit(page, pid, 'package.json', invalid);
  await state(page, 'wc:root', 'Failed');
  await page.evaluate(() => window.__F013.release());
  await waitFor(page, () => window.__F013.installs[0].done);
  await state(page, 'wc:root', 'Failed');
  assert.equal(await runtimeRead(page, 'package.json'), invalid);
  await edit(page, pid, 'package.json', json(manifest({ clsx: '2.1.1' })));
  await installed(page, 'clsx', '2.1.1');
  await state(page, 'wc:root', 'Up To Date');
  return `Held real exit 0, committed invalid JSON remains Failed, recovered; installs=${await count(page)}`;
}

async function configureProvider(context) {
  await context.addInitScript(() => {
    if (window !== window.top) return;
    const id = 'custom-f013-local', model = 'f013-local', baseUrl = 'https://feature013-test.invalid/v1';
    localStorage.setItem('gbcoder_onboarded', 'true');
    localStorage.setItem('gbcoder_custom_providers_v1', JSON.stringify([{ id, name: 'F013 local', baseUrl, models: [{ id: model, name: model }], createdAt: Date.now() }]));
    localStorage.setItem('gb-assist-active-provider', id);
    sessionStorage.setItem(`gbcoder_ai_key_session_${id}`, 'sk-local-fixture-only');
    sessionStorage.setItem(`gbcoder_ai_key_session_${id}_origins`, JSON.stringify(['https://feature013-test.invalid']));
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.url || input.href;
      if (!url.startsWith(baseUrl)) return original(input, init);
      if (url.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: model }] }));
      if (!window.__F013_PROPOSAL) throw new Error('Missing controlled proposal');
      const chunk = { id: 'f013', object: 'chat.completion.chunk', model,
        choices: [{ index: 0, delta: { role: 'assistant', content: window.__F013_PROPOSAL }, finish_reason: null }] };
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
    };
  });
}
async function aiCase(page) {
  const pid = await openFixture(page);
  const source = `import clsx from 'clsx';let n=0;const b=document.createElement('button');b.id='ctr';const draw=()=>b.textContent='AI:'+clsx(n>0&&'active')+':'+n;b.onclick=()=>{n++;draw()};document.querySelector('#app').replaceChildren(b);draw();`;
  const pkg = json(manifest({ clsx: '2.1.1' }));
  await page.evaluate(({ pkg, source }) => {
    window.__F013_PROPOSAL = `<proposed_edit path="package.json" action="modify">\n${pkg}\n</proposed_edit>\n<proposed_edit path="src/main.js" action="modify">\n${source}\n</proposed_edit>`;
  }, { pkg, source });
  const propose = async () => {
    if (!await page.getByTestId('code-assist-panel').isVisible()) await page.getByTestId('activity-bar-code-assist').click();
    await page.getByTestId('ai-mode-selector-pill').click();
    await page.getByTestId('mode-option-Code').click();
    await page.locator('[data-testid="code-assist-panel"] textarea').first().fill('Propose the dependency and source batch for this disposable fixture.');
    await page.getByTestId('send-ai-prompt-btn').click();
    await page.getByTestId('apply-all-proposals-btn').last().waitFor({ timeout: 20000 });
  };
  await propose();
  const reject = page.getByRole('button', { name: 'Reject', exact: true });
  assert.equal(await reject.count(), 2);
  await reject.first().click();
  await reject.first().click();
  await quiescent(page, 0);
  assert.equal((await runtimeJson(page, 'package.json')).dependencies.clsx, '2.1.0');
  // Keep the existing panel open on the second prompt.
  await page.locator('[data-testid="code-assist-panel"] textarea').first().fill('Propose the same batch again for approval.');
  await page.getByTestId('send-ai-prompt-btn').click();
  await page.getByTestId('apply-all-proposals-btn').last().click({ timeout: 20000 });
  await installed(page, 'clsx', '2.1.1');
  assert.equal((await runtimeRead(page, 'src/main.js')).trim(), source);
  await state(page, 'wc:root', 'Up To Date');
  await interactive(page);
  assert.equal(await count(page), 1);
  await quiescent(page, 1);
  return `production proposal rejected (0 installs), approved (1 install), rendered clsx usage; project=${pid}`;
}

async function pythonCase(page) {
  const files = [...viteFiles(), { path: 'backend/main.py', content: 'print("ready")', language: 'python' },
    { path: 'backend/requirements.txt', content: '', language: 'plaintext' }];
  const pid = await openFixture(page, files);
  await page.getByTestId('activity-bar-runtimes').click();
  const startPython = page.getByTestId('runtime-plan-start-native:python:backend');
  if (await startPython.isVisible()) await startPython.click();
  try {
    await waitFor(page, (pid) => window.__GBCODER_NATIVE_RUNTIME__?.getTargetSnapshot(pid, 'native:python:backend')?.workerActive,
      pid, { timeout: 120000 });
  } catch { throw new Blocked('Live Pyodide worker did not initialize (CDN/runtime readiness)'); }
  const run = (code) => page.evaluate(({ pid, code }) => window.__GBCODER_NATIVE_RUNTIME__.executeTarget(pid, 'native:python:backend', { mode: 'cell', code }), { pid, code });
  const loaded = await page.evaluate((pid) => window.__GBCODER_NATIVE_RUNTIME__.listPythonPackagesForTarget(pid, 'native:python:backend'), pid);
  const name = ['packaging', 'networkx', 'sympy'].find((name) => !loaded.includes(name));
  assert.ok(name, 'No unloaded supported catalog package available');
  assert.equal((await run('f013_keep = 137')).ok, true);
  await edit(page, pid, 'backend/requirements.txt', `${name}\n`);
  await waitFor(page, async ({ pid, name }) =>
    (await window.__GBCODER_NATIVE_RUNTIME__.listPythonPackagesForTarget(pid, 'native:python:backend')).includes(name),
  { pid, name }, { timeout: 120000 });
  const expression = name === 'packaging' ? 'from packaging.version import Version\nprint(Version("2.1.1") > Version("2.1.0"))'
    : name === 'networkx' ? 'import networkx as nx\nprint(nx.shortest_path_length(nx.path_graph(4),0,3))'
    : 'import sympy\nprint(sympy.factorint(12))';
  const result = await run(`${expression}\nprint("KEPT", f013_keep)`);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.match(result.stdout, /KEPT 137/);
  assert.match(result.stdout, name === 'packaging' ? /True/ : name === 'networkx' ? /3/ : /2: 2/);
  await interactive(page);
  await edit(page, pid, 'backend/requirements.txt', '');
  await state(page, 'native:python:backend', 'Awaiting Approval');
  const kept = await run('print(f013_keep)');
  assert.equal(kept.ok, true);
  assert.match(kept.stdout, /137/);
  await interactive(page);
  return `${name} loaded/imported, package code executed; variable 137 preserved; removal awaits confirmation; Node interactive`;
}

async function monorepoCase(page) {
  const files = [
    ...viteFiles({ clsx: '2.1.0' }).map((f) => ({ ...f, path: `frontend/${f.path}` })),
    { path: 'backend/package.json', language: 'json', content: json({ name: 'backend', private: true, scripts: { dev: 'node server.cjs' }, dependencies: { tinycolor2: '1.6.0' } }) },
    { path: 'backend/server.cjs', language: 'javascript', content: `require('http').createServer((q,s)=>s.end('BACKEND')).listen(3001);` },
  ];
  const pid = await openFixture(page, files, 'frontend/src/main.js', ['wc:frontend', 'wc:backend']);
  await installed(page, 'clsx', '2.1.0', 'frontend');
  await installed(page, 'tinycolor2', '1.6.0', 'backend');
  const backendLock = await runtimeRead(page, 'backend/package-lock.json');
  if (!await page.getByTestId('runtime-plan-stop-wc:backend').isVisible()) await page.getByTestId('activity-bar-runtimes').click();
  await page.getByTestId('runtime-plan-stop-wc:backend').click();
  await edit(page, pid, 'frontend/package.json', json(manifest({ clsx: '2.1.1' })));
  await installed(page, 'clsx', '2.1.1', 'frontend');
  await state(page, 'wc:frontend', 'Up To Date');
  assert.equal(await runtimeRead(page, 'backend/package-lock.json'), backendLock);
  assert.equal(await runtimeRead(page, 'backend/node_modules/clsx/package.json'), null);
  assert.equal(await count(page), 1);
  assert.equal(await page.evaluate(() => window.__F013.installs[0].cwd), '/frontend');
  await page.getByTestId('activity-bar-runtimes').click();
  assert.match(await page.getByTestId('runtime-plan-stage-wc:backend').innerText(), /Stopped|Idle/i);
  await page.getByTestId('runtime-plan-diag-wc:frontend').click();
  console.log('  frontend after backend stop:', await page.getByTestId('runtime-plan-diag-body-wc:frontend').innerText());
  if (await page.getByTestId('runtime-plan-port-wc:frontend').isVisible()) {
    await page.getByTestId('runtime-plan-port-wc:frontend').click();
  } else {
    await page.getByTestId('activity-bar-preview').click();
  }
  await interactive(page);
  return 'frontend-only installation/root/lock; backend unchanged and explicitly stopped; 1 install';
}

const implementations = { 'exact-clsx': exact, 'terminal-dedup': terminalCase, 'invalid-race': race,
  'ai-patch': aiCase, 'python-pyodide': pythonCase, monorepo: monorepoCase };
const results = [];
let server, browser;
try {
  const build = await readFile('dist/app/index.html');
  const buildHash = createHash('sha256').update(build).digest('hex');
  console.log(`Build HEAD=${execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()}, dist/app/index.html SHA256=${buildHash}`);
  for (const [, asset] of build.toString().matchAll(/(?:src|href)="(\/app\/assets\/[^"]+\.js)"/g)) {
    console.log(`  asset ${asset}: ${createHash('sha256').update(await readFile(`dist${asset}`)).digest('hex')}`);
  }
  server = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${PORT}`], { stdio: 'ignore' });
  for (let attempts = 0; ; attempts++) {
    try { if ((await fetch(`${URL}/api/health`)).ok) break; } catch { /* Wait for our server. */ }
    if (attempts >= 100) throw new Error('Preview server failed to start');
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  for (const name of CASES) {
    if (!selected.includes(name)) { console.log(`[SKIPPED] ${name}: not selected`); continue; }
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => {
      if (window !== window.top) return;
      localStorage.setItem('gbcoder_onboarded', 'true');
      localStorage.setItem('gb-coder-runtime-execution-settings-v1', JSON.stringify({
        schemaVersion: 1, startupMode: 'automatic', autoInstallDependencies: true,
        autoStartDevServer: true, maxConcurrentRuntimes: 3, lowResourceMode: 'off',
        dependencySyncDelayMs: 500, projectOverrides: {}, updatedAt: Date.now(),
      }));
    });
    if (name === 'ai-patch') await configureProvider(context);
    const page = await context.newPage();
    page.on('pageerror', (error) => console.log(`  PAGEERROR ${error.message}`));
    const networkFailures = [];
    page.on('requestfailed', (request) => networkFailures.push(`${request.url().split('?')[0]} ${request.failure()?.errorText}`));
    try {
      const response = await page.goto(`${URL}/app`, { waitUntil: 'domcontentloaded' });
      assert.equal(await page.evaluate(() => crossOriginIsolated), true, 'COOP/COEP missing');
      assert.ok(response?.ok(), 'Final production build not served');
      assert.equal(createHash('sha256').update(await response.body()).digest('hex'), buildHash, 'Served build differs from final local build');
      const detail = await implementations[name](page);
      results.push({ name, status: 'PASS', detail });
    } catch (error) {
      results.push({ name, status: error instanceof Blocked ? 'BLOCKED' : 'FAIL', detail: error.stack || String(error) });
      console.log(`  failed requests: ${networkFailures.slice(-6).join('; ')}`);
      if (name === 'monorepo') {
        await packages(page).catch(() => {});
        console.log('  dependency panel:', (await page.getByTestId('dependencies-panel-sync-card').innerText().catch(() => 'unavailable')).slice(0, 4000));
      }
      console.log('  runtime diagnostics:', JSON.stringify(await page.evaluate(async () => {
        const service = window.__GBCODER_WEBCONTAINER_SERVICE__;
        const fs = service?.getInstance()?.fs;
        const files = {};
        for (const path of ['package.json', 'node_modules/clsx/package.json', 'frontend/package-lock.json',
          'backend/package-lock.json', 'backend/node_modules/tinycolor2/package.json']) {
          try { files[path] = (await fs.readFile(path, 'utf-8')).slice(0, 500); } catch { files[path] = null; }
        }
        return { installs: window.__F013?.installs, commands: window.__F013?.commands,
          state: service?.getState(), files, ui: document.body.innerText.slice(-3500) };
      }).catch(() => 'page unavailable')));
    } finally { await context.close(); await browser.close(); browser = null; }
    console.log(`[${results.at(-1).status}] ${name}: ${results.at(-1).detail}`);
  }
} catch (error) {
  results.push({ name: 'harness', status: 'FAIL', detail: error.stack || String(error) });
} finally {
  await browser?.close();
  server?.kill();
}
for (const name of selected) if (!results.some((r) => r.name === name)) results.push({ name, status: 'BLOCKED', detail: 'Required case did not execute' });
console.log('\nFinal acceptance:', JSON.stringify(results));
process.exitCode = results.length === selected.length && results.every((r) => r.status === 'PASS') ? 0 : 1;
