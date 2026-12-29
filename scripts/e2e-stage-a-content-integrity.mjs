/**
 * GB CODER: Stage A (BUG-005) — Content Integrity & Live Vite Preview E2E Suite
 *
 * Uses a realistic disposable React + TypeScript + Vite fixture matching the webos
 * structure (root index.html, docs/index.html, public/icon.svg, public/manifest.json,
 * src/main.tsx, src/App.tsx, src/index.css, src/shell/DesktopShell.tsx, src/apps/ClockApp.tsx,
 * src/core/theme.ts, package.json with vite --port=3000 --host=0.0.0.0) PLUS a legitimate
 * default starter HTML project.
 *
 * Verifies:
 * 1. Cold-load project route + early visibilitychange/pagehide flush does NOT overwrite
 *    root index.html with DEFAULT_STARTER_HTML in IndexedDB.
 * 2. SHA-256 content hashes match across IndexedDB persisted files and actual WebContainer VFS.
 * 3. Real Vite dev server serves the intended root index.html (NOT docs/index.html and NOT starter).
 * 4. Rendered preview shows the Windows-style desktop shell, styles, interactive Start Menu,
 *    and contains ZERO GB Coder welcome starter text.
 * 5. Nested component edit (src/shell/DesktopShell.tsx) via Monaco + Ctrl+S updates live preview via HMR.
 * 6. Reloading IDE preserves the authoritative project content.
 * 7. Switching between a legitimate default starter project and the framework project in both
 *    directions causes zero cross-contamination.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = parseInt(process.env.PORT || '4210', 10);
const BASE_URL = `http://127.0.0.1:${PORT}`;

function sha256(str) {
  return crypto.createHash('sha256').update(String(str), 'utf8').digest('hex');
}

function healthOk() {
  return new Promise((resolve) => {
    const req = http.get(`${BASE_URL}/api/health`, (r) => {
      r.resume();
      resolve(r.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(2000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function startServer() {
  if (await healthOk()) return null;
  const child = spawn('node', ['scripts/preview-combined.mjs', `--port=${PORT}`], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await healthOk()) return child;
    await new Promise((r) => setTimeout(r, 300));
  }
  try {
    child.kill('SIGTERM');
  } catch {}
  throw new Error(`Preview server failed to start on ${BASE_URL}`);
}

async function dismissRecoveryIfPresent(page) {
  const recoveryModal = page.locator('div.fixed.inset-0.z-50:has-text("Session Recovered")').first();
  if (await recoveryModal.isVisible({ timeout: 2000 }).catch(() => false)) {
    const discard = recoveryModal.locator('button:has-text("Discard"), button:has-text("Keep")').first();
    if (await discard.isVisible().catch(() => false)) await discard.click();
    await recoveryModal.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }
}

function buildRealisticFrameworkFiles() {
  const rootIndexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Fixture WebOS Desktop</title>
    <link rel="icon" type="image/svg+xml" href="/icon.svg" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`;

  const docsIndexHtml = `<!doctype html>
<html><head><title>DOCS-MUST-NOT-SERVE</title></head><body><h1>DOCS_NESTED_PAGE</h1></body></html>
`;

  const packageJson = JSON.stringify(
    {
      name: 'fixture-webos',
      private: true,
      version: '0.0.0',
      type: 'module',
      scripts: {
        dev: 'vite --port=3000 --host=0.0.0.0',
        build: 'vite build',
      },
      dependencies: {
        react: '^18.3.1',
        'react-dom': '^18.3.1',
      },
      devDependencies: {
        '@vitejs/plugin-react': '^4.3.4',
        vite: '^5.4.11',
      },
    },
    null,
    2
  );

  const viteConfig = `import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { host: '0.0.0.0', port: 3000, strictPort: true },
});
`;

  const mainTsx = `import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
`;

  const appTsx = `import React from 'react';
import { DesktopShell } from './shell/DesktopShell';

export default function App() {
  return <DesktopShell />;
}
`;

  const indexCss = `* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: system-ui, sans-serif; background: rgb(15, 23, 42); color: #f8fafc; height: 100vh; overflow: hidden; }
.desktop { display: flex; flex-direction: column; height: 100vh; background: linear-gradient(135deg, #0f172a, #1e3a8a); }
.desktop-area { flex: 1; padding: 24px; }
.window { max-width: 420px; border-radius: 8px; background: rgba(15, 23, 42, 0.9); border: 1px solid #38bdf8; padding: 16px; }
.taskbar { height: 42px; background: #020617; border-top: 1px solid #334155; display: flex; align-items: center; padding: 0 12px; gap: 10px; }
.start-btn { background: #2563eb; color: white; border: none; padding: 6px 12px; border-radius: 4px; cursor: pointer; font-weight: 600; }
.start-menu { position: fixed; left: 12px; bottom: 48px; background: #0f172a; border: 1px solid #475569; border-radius: 8px; padding: 12px; min-width: 220px; }
`;

  const shellTsx = `import React, { useState } from 'react';
import { ClockApp } from '../apps/ClockApp';
import { OS_BRAND } from '../core/theme';

export function DesktopShell() {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <div className="desktop" data-testid="webos-desktop">
      <div className="desktop-area">
        <div className="window">
          <img src="/icon.svg" alt="WebOS icon" width="24" height="24" />
          <h1 id="webos-title">{OS_BRAND} Desktop Shell</h1>
          <ClockApp />
        </div>
      </div>
      {menuOpen && (
        <div className="start-menu" id="webos-start-menu">
          <strong>Start Menu Open</strong>
          <div>Pinned Apps: Terminal, Files, Settings</div>
        </div>
      )}
      <div className="taskbar">
        <button id="webos-start-btn" className="start-btn" onClick={() => setMenuOpen((v) => !v)}>
          Start
        </button>
        <span id="webos-taskbar-status">{menuOpen ? 'Menu Active' : 'Desktop Ready'}</span>
      </div>
    </div>
  );
}
`;

  const clockTsx = `import React from 'react';
export function ClockApp() {
  return <p id="webos-clock">Fixture System Clock Ready</p>;
}
`;

  const themeTs = `export const OS_BRAND = 'FixtureOS';\n`;
  const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="5" fill="#2563eb"/></svg>`;
  const manifestJson = JSON.stringify({ name: 'FixtureOS', short_name: 'FixtureOS' });

  return [
    { path: 'package.json', content: packageJson },
    { path: 'vite.config.ts', content: viteConfig },
    { path: 'index.html', content: rootIndexHtml },
    { path: 'docs/index.html', content: docsIndexHtml },
    { path: 'docs/assets/readme.txt', content: 'docs asset' },
    { path: 'public/icon.svg', content: iconSvg },
    { path: 'public/manifest.json', content: manifestJson },
    { path: 'src/main.tsx', content: mainTsx },
    { path: 'src/App.tsx', content: appTsx },
    { path: 'src/index.css', content: indexCss },
    { path: 'src/shell/DesktopShell.tsx', content: shellTsx },
    { path: 'src/apps/ClockApp.tsx', content: clockTsx },
    { path: 'src/core/theme.ts', content: themeTs },
  ];
}

async function seedProject(page, { id, name, projectType, entry, files }) {
  await page.evaluate(
    ({ id, name, projectType, entry, files }) =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('projects')) db.createObjectStore('projects', { keyPath: 'id' });
          if (!db.objectStoreNames.contains('projectFiles')) {
            db.createObjectStore('projectFiles', { keyPath: ['projectId', 'path'] }).createIndex('projectId', 'projectId');
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(['projects', 'projectFiles'], 'readwrite');
          const now = Date.now();
          tx.objectStore('projects').put({
            id,
            name,
            projectType,
            entry,
            fileCount: files.length,
            createdAt: now,
            lastOpenedAt: now,
            updatedAt: now,
            editorStyle: 'vscode',
          });
          for (const f of files) {
            tx.objectStore('projectFiles').put({ projectId: id, path: f.path, content: f.content, lastModified: now });
          }
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      }),
    { id, name, projectType, entry, files }
  );
}

async function readIdbFile(page, projectId, filePath) {
  return page.evaluate(
    ({ id, p }) =>
      new Promise((resolve) => {
        const req = indexedDB.open('gb-coder-projects-db', 1);
        req.onsuccess = () => {
          const tx = req.result.transaction(['projectFiles'], 'readonly');
          const getReq = tx.objectStore('projectFiles').get([id, p]);
          getReq.onsuccess = () => resolve(getReq.result?.content ?? null);
          getReq.onerror = () => resolve(null);
        };
        req.onerror = () => resolve(null);
      }),
    { id: projectId, p: filePath }
  );
}

async function main() {
  console.log('\n============================================================');
  console.log('  GB CODER: STAGE A — CONTENT INTEGRITY & LIVE VITE E2E');
  console.log(`  Target: ${BASE_URL}`);
  console.log('============================================================\n');

  let server = null;
  let browser = null;

  try {
    server = await startServer();
    browser = await chromium.launch({
      headless: true,
      args: ['--enable-features=SharedArrayBuffer', '--no-sandbox'],
    });

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => {
      try {
        window.localStorage.setItem('gbcoder_onboarded', 'true');
      } catch {}
    });

    const page = await context.newPage();
    const frameworkId = `stagea-fw-${Date.now().toString(36)}`;
    const starterId = `stagea-plain-${Date.now().toString(36)}`;
    const fwFiles = buildRealisticFrameworkFiles();
    const origIndexHash = sha256(fwFiles.find((f) => f.path === 'index.html').content);
    const origMainHash = sha256(fwFiles.find((f) => f.path === 'src/main.tsx').content);
    const origShellHash = sha256(fwFiles.find((f) => f.path === 'src/shell/DesktopShell.tsx').content);
    const origDocsHash = sha256(fwFiles.find((f) => f.path === 'docs/index.html').content);

    const starterFiles = [
      {
        path: 'index.html',
        content: '<!doctype html><html><body><h1>Welcome to GB Coder</h1><p>Legitimate Plain Starter</p></body></html>',
      },
      { path: 'styles.css', content: 'body { color: #222; }' },
      { path: 'script.js', content: 'console.log("plain starter");' },
    ];

    // Seed both projects in IndexedDB (isolated context)
    await page.goto(`${BASE_URL}/app/`, { waitUntil: 'domcontentloaded' });
    await seedProject(page, {
      id: frameworkId,
      name: 'fixture-webos',
      projectType: 'react',
      entry: 'src/main.tsx',
      files: fwFiles,
    });
    await seedProject(page, {
      id: starterId,
      name: 'plain-starter',
      projectType: 'plain',
      files: starterFiles,
    });

    // 1. Open framework project route AND fire early visibilitychange/pagehide during hydration race window
    await page.goto(`${BASE_URL}/app/projects/${frameworkId}/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.evaluate(() => {
      try {
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('pagehide'));
      } catch {}
    });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissRecoveryIfPresent(page);

    // Verify IndexedDB root index.html was NOT overwritten by default starter!
    const idbIndexAfterOpen = await readIdbFile(page, frameworkId, 'index.html');
    assert.equal(sha256(idbIndexAfterOpen), origIndexHash, 'IndexedDB root index.html hash MUST remain intact after cold-open flush race');
    console.log(`  PASS: IndexedDB root index.html intact after early flush race (sha256=${origIndexHash.slice(0, 12)})`);

    // 2. Start real WebContainer + Vite dev server on port 3000
    await page.locator('[data-testid="loader-start-server-btn"]').click();
    await page.waitForFunction(() => Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__), { timeout: 90000 });
    await page.waitForSelector('[data-testid="preview-iframe"]', { timeout: 180000 });

    // 3. Verify actual WebContainer VFS hashes match persisted hashes
    const vfsContents = await page.evaluate(async () => {
      const wc = window.__GBCODER_WEBCONTAINER_INSTANCE__;
      return {
        indexHtml: await wc.fs.readFile('index.html', 'utf-8'),
        mainTsx: await wc.fs.readFile('src/main.tsx', 'utf-8'),
        shellTsx: await wc.fs.readFile('src/shell/DesktopShell.tsx', 'utf-8'),
        docsHtml: await wc.fs.readFile('docs/index.html', 'utf-8'),
        pkgJson: await wc.fs.readFile('package.json', 'utf-8'),
      };
    });
    assert.equal(sha256(vfsContents.indexHtml), origIndexHash, 'WebContainer index.html hash mismatch');
    assert.equal(sha256(vfsContents.mainTsx), origMainHash, 'WebContainer src/main.tsx hash mismatch');
    assert.equal(sha256(vfsContents.shellTsx), origShellHash, 'WebContainer src/shell/DesktopShell.tsx hash mismatch');
    assert.equal(sha256(vfsContents.docsHtml), origDocsHash, 'WebContainer docs/index.html hash mismatch');
    assert.equal(vfsContents.indexHtml.includes('Welcome to GB Coder'), false);
    console.log('  PASS: WebContainer VFS SHA-256 hashes match persisted files exactly (index.html, main.tsx, DesktopShell.tsx, docs/index.html)');

    // 4. Verify real rendered iframe DOM: desktop shell, styles, icon asset, interactive Start Menu, NO starter text
    const iframeEl = await page.waitForSelector('[data-testid="preview-iframe"]', { timeout: 15000 });
    const iframeSrc = await iframeEl.getAttribute('src');
    const frame = await iframeEl.contentFrame();
    assert.ok(frame, 'Expected preview iframe contentFrame');
    await frame.waitForSelector('#webos-title', { timeout: 25000 });
    const rendered = await frame.evaluate(() => {
      const bodyText = document.body.innerText || '';
      const bg = getComputedStyle(document.body).backgroundColor;
      return {
        title: document.getElementById('webos-title')?.textContent?.trim(),
        clock: document.getElementById('webos-clock')?.textContent?.trim(),
        hasWelcomeStarter: bodyText.includes('Welcome to GB Coder') || bodyText.includes('Instant Preview') || bodyText.includes('Start Building'),
        hasDocsPage: bodyText.includes('DOCS_NESTED_PAGE'),
        bg,
        iconLoaded: Boolean(document.querySelector('img[alt="WebOS icon"]')),
      };
    });
    const offlineToast = page.locator('[data-testid="pwa-offline-ready"]');
    if (await offlineToast.isVisible({ timeout: 500 }).catch(() => false)) {
      await offlineToast.locator('button').first().click().catch(() => {});
    }
    await frame.locator('#webos-start-btn').click({ force: true });
    await frame.waitForSelector('#webos-start-menu', { timeout: 5000 });
    const menuTextAfterClick = await frame.locator('#webos-start-menu').textContent();
    assert.equal(rendered.title, 'FixtureOS Desktop Shell');
    assert.equal(rendered.clock, 'Fixture System Clock Ready');
    assert.equal(rendered.hasWelcomeStarter, false, 'Default starter content MUST NOT appear in framework preview');
    assert.equal(rendered.hasDocsPage, false, 'docs/index.html MUST NOT be served instead of root index.html');
    assert.equal(rendered.bg, 'rgb(15, 23, 42)', 'CSS from src/index.css must be applied');
    assert.equal(rendered.iconLoaded, true);
    assert.ok(menuTextAfterClick?.includes('Start Menu Open'), 'Interactive Start Menu must open on click');
    console.log(`  PASS: Real Vite preview rendered WebOS shell (src=${iframeSrc}, bg=${rendered.bg}, StartMenu=interactive, starter=ABSENT)`);

    // 5. Edit nested src/shell/DesktopShell.tsx via Monaco -> Ctrl+S -> verify live Vite HMR
    await page.locator('[data-testid="activity-bar-explorer"]').click();
    const srcFolder = page.locator('[data-testid="tree-folder"][data-path="src"]').first();
    if (await srcFolder.isVisible({ timeout: 2000 }).catch(() => false)) {
      const shellFileCheck = page.locator('[data-testid="tree-file"][data-path="src/shell/DesktopShell.tsx"]').first();
      if (!(await shellFileCheck.isVisible({ timeout: 1000 }).catch(() => false))) {
        await srcFolder.click();
      }
    }
    const shellFolder = page.locator('[data-testid="tree-folder"][data-path="src/shell"]').first();
    if (await shellFolder.isVisible({ timeout: 2000 }).catch(() => false)) {
      const shellFileCheck = page.locator('[data-testid="tree-file"][data-path="src/shell/DesktopShell.tsx"]').first();
      if (!(await shellFileCheck.isVisible({ timeout: 1000 }).catch(() => false))) {
        await shellFolder.click();
      }
    }
    await page.locator('[data-testid="tree-file"][data-path="src/shell/DesktopShell.tsx"]').first().click();
    await page.waitForSelector('.monaco-editor', { timeout: 10000 });
    await page.waitForTimeout(400);
    const updatedShell = fwFiles.find((f) => f.path === 'src/shell/DesktopShell.tsx').content.replace(
      'Desktop Shell',
      'Desktop Shell HMR-OK'
    );
    await page.locator('.monaco-editor .view-lines').first().click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText(updatedShell);
    await page.keyboard.press('Control+s');

    let hmrTitle = '';
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      hmrTitle = await frame.evaluate(() => document.getElementById('webos-title')?.textContent?.trim() ?? '').catch(() => '');
      if (hmrTitle.includes('HMR-OK')) break;
      await new Promise((r) => setTimeout(r, 400));
    }
    assert.ok(hmrTitle.includes('HMR-OK'), `Expected HMR updated title, got "${hmrTitle}"`);
    console.log(`  PASS: Nested component edit HMR verified ("${hmrTitle}")`);

    // 6. Reload IDE and verify framework project stays intact (no starter overwrite)
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissRecoveryIfPresent(page);
    const idbIndexAfterReload = await readIdbFile(page, frameworkId, 'index.html');
    assert.equal(sha256(idbIndexAfterReload), origIndexHash, 'Root index.html must stay identical after IDE reload');
    console.log('  PASS: Reload preserved framework project root index.html hash identically');

    // 7. Switch to legitimate plain starter project and back to framework project without cross-contamination
    await page.goto(`${BASE_URL}/app/projects/${starterId}/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissRecoveryIfPresent(page);
    const plainIndex = await readIdbFile(page, starterId, 'index.html');
    assert.ok(plainIndex.includes('Legitimate Plain Starter'), 'Legitimate plain starter must remain preserved');

    await page.goto(`${BASE_URL}/app/projects/${frameworkId}/ide`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="vscode-mode"]', { timeout: 30000 });
    await dismissRecoveryIfPresent(page);
    const fwIndexAfterSwitch = await readIdbFile(page, frameworkId, 'index.html');
    assert.equal(sha256(fwIndexAfterSwitch), origIndexHash, 'Switching plain <-> framework must NOT contaminate framework index.html');
    console.log('  PASS: Bidirectional switch (framework -> plain starter -> framework) caused zero contamination');

    console.log('\n============================================================');
    console.log('  ALL STAGE A CONTENT INTEGRITY CHECKS PASSED');
    console.log('============================================================\n');
  } finally {
    if (browser) await browser.close();
    if (server) server.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error('\nSTAGE A CONTENT INTEGRITY E2E FAILED:', err);
  process.exit(1);
});
