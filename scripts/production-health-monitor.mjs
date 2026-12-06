/**
 * GB Coder - Automated Production Reliability Health Monitor
 *
 * Executes non-destructive health checks against target deployment (default: https://code.ladestack.in):
 * 1. Target URL & Vercel Protection Bypass Security Validation
 * 2. HTTP Status & Security Header Verification (COOP, COEP, HTTPS)
 * 3. Marketing Route & Static Asset Availability
 * 4. Real WebContainer Chromium Runtime Verification:
 *    - Cross-Origin Isolation & SharedArrayBuffer
 *    - React + Vite Dev Server & Native HMR via Monaco
 *    - Vue + Vite Dev Server & Native HMR via Monaco
 *    - Multi-Project Switching & Workspace Isolation
 *    - Direct IndexedDB Storage Inspection (gb-coder-projects-db / projects & projectFiles)
 *    - Monaco Model Content Parity & Storage Warning Monitoring
 *    - Autosave Concurrency & Reload Persistence
 * 5. Privacy-Preserving Diagnostics & Redacted Failure Artifact Capture
 */

import { chromium } from 'playwright';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AuthenticationRequiredError,
  configurePlaywrightBypassRouting,
  redactReportObject,
  redactSecrets,
  safeFetchWithValidation,
  sanitizeTargetUrl,
  validateTargetUrl,
} from './helpers/monitor-security.mjs';

const RAW_TARGET_URL = (process.argv[2] || process.env.TARGET_URL || 'https://code.ladestack.in').trim();
const BYPASS_SECRET = (process.env.VERCEL_PROTECTION_BYPASS || '').trim();
const EXTRA_SECRETS = BYPASS_SECRET ? [BYPASS_SECRET] : [];
const SAFE_TARGET_URL = sanitizeTargetUrl(RAW_TARGET_URL, EXTRA_SECRETS);
const DIAGNOSTICS_DIR = path.resolve(process.cwd(), 'diagnostics');
const MAX_LOG_ENTRIES = 100;
const MAX_ERROR_ENTRIES = 50;

const report = {
  timestamp: new Date().toISOString(),
  targetUrl: SAFE_TARGET_URL,
  status: 'PENDING',
  authStatus: 'UNKNOWN',
  browserVersion: null,
  durationMs: 0,
  phases: {},
  consoleLogs: [],
  consoleErrors: [],
  failures: [],
};

function ensureDiagnosticsDir() {
  if (!fs.existsSync(DIAGNOSTICS_DIR)) {
    fs.mkdirSync(DIAGNOSTICS_DIR, { recursive: true });
  }
}

function recordPhase(name, status, details = {}) {
  report.phases[name] = redactReportObject(
    {
      status,
      timestamp: new Date().toISOString(),
      ...details,
    },
    EXTRA_SECRETS,
  );
  console.log(`[${status}] [${name}] ${redactSecrets(details.message || '', EXTRA_SECRETS)}`);
}

async function verifyHttpEndpoints(targetConfig) {
  console.log('\n--- Phase 1: HTTP Status, Isolation & Route Availability ---');

  const routesToCheck = [
    { path: '/', label: 'Homepage' },
    { path: '/features', label: 'Features' },
    { path: '/about', label: 'About' },
    { path: '/contact', label: 'Contact' },
    { path: '/docs', label: 'Documentation' },
    { path: '/blog', label: 'Blog' },
    { path: '/privacy-policy', label: 'Privacy Policy' },
    { path: '/terms-and-conditions', label: 'Terms and Conditions' },
  ];

  for (const route of routesToCheck) {
    const url = `${targetConfig.targetUrl}${route.path}`;
    const res = await safeFetchWithValidation(url, targetConfig);
    if (!res.ok) {
      throw new Error(`Route ${route.label} (${sanitizeTargetUrl(url, EXTRA_SECRETS)}) returned HTTP ${res.status}`);
    }
  }
  recordPhase('HTTP Marketing Routes', 'PASS', {
    message: `8/8 public marketing routes responded HTTP 200 (bypassAttached=${targetConfig.useBypass})`,
  });

  // 2. Application Route & Security Headers (/app/projects)
  const appUrl = `${targetConfig.targetUrl}/app/projects`;
  const appRes = await safeFetchWithValidation(appUrl, targetConfig);
  if (!appRes.ok) {
    throw new Error(`Application route ${sanitizeTargetUrl(appUrl, EXTRA_SECRETS)} returned HTTP ${appRes.status}`);
  }

  const coop = appRes.headers.get('cross-origin-opener-policy');
  const coep = appRes.headers.get('cross-origin-embedder-policy');

  assert.strictEqual(coop, 'same-origin', `Expected COOP "same-origin", received "${coop}"`);
  assert.strictEqual(coep, 'require-corp', `Expected COEP "require-corp", received "${coep}"`);

  recordPhase('Security Headers', 'PASS', {
    message: 'COOP: same-origin & COEP: require-corp verified on /app/projects',
    headers: { coop, coep },
  });
}

async function runChromiumWebContainerChecks(targetConfig) {
  console.log('\n--- Phase 2: Real WebContainer Chromium Automation ---');

  const browser = await chromium.launch({
    headless: true,
    args: ['--enable-features=SharedArrayBuffer', '--disable-dev-shm-usage'],
  });

  report.browserVersion = browser.version();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  });

  await context.addInitScript(() => {
    window.__GBCODER_MONITOR_STORAGE_WARNINGS__ = [];
    window.addEventListener('gb-coder:storage-warning', (event) => {
      window.__GBCODER_MONITOR_STORAGE_WARNINGS__.push(event?.detail || { reason: 'Unknown storage warning' });
    });
  });

  const page = await context.newPage();
  let blockedSecurityOrAuthError = null;

  await configurePlaywrightBypassRouting(page, targetConfig, (err) => {
    if (!blockedSecurityOrAuthError) {
      blockedSecurityOrAuthError = err;
    }
  });

  page.on('console', (msg) => {
    const rawText = msg.text();
    const text = redactSecrets(rawText, EXTRA_SECRETS);
    const type = msg.type();
    if (report.consoleLogs.length < MAX_LOG_ENTRIES) {
      report.consoleLogs.push({ type, text, time: new Date().toISOString() });
    }
    if (type === 'error' && report.consoleErrors.length < MAX_ERROR_ENTRIES) {
      report.consoleErrors.push({ text, location: msg.location() });
    }
    if (text.includes('[vite]') || text.includes('Contextify') || text.includes('GB Coder')) {
      console.log('  [browser console]', text);
    }
  });

  const assertNoStorageWarnings = async (stageLabel) => {
    const warnings = await page.evaluate(() => window.__GBCODER_MONITOR_STORAGE_WARNINGS__ || []);
    if (warnings.length > 0) {
      throw new Error(`Storage persistence warning during ${stageLabel}: ${JSON.stringify(warnings)}`);
    }
  };

  try {
    // 1. Dashboard & Browser Context Isolation
    console.log(`Navigating to ${SAFE_TARGET_URL}/app/projects...`);
    try {
      await page.goto(`${targetConfig.targetUrl}/app/projects`, { waitUntil: 'domcontentloaded', timeout: 35000 });
    } catch (navErr) {
      if (blockedSecurityOrAuthError) throw blockedSecurityOrAuthError;
      throw navErr;
    }
    if (blockedSecurityOrAuthError) throw blockedSecurityOrAuthError;

    await page.waitForSelector('[data-testid="project-dashboard"]', { timeout: 20000 });

    const isolation = await page.evaluate(() => ({
      isSecureContext: window.isSecureContext,
      crossOriginIsolated: window.crossOriginIsolated,
      hasSharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    }));

    assert.strictEqual(isolation.isSecureContext, true, 'Page must be in secure context');
    assert.strictEqual(isolation.crossOriginIsolated, true, 'Page must be cross-origin isolated');
    assert.strictEqual(isolation.hasSharedArrayBuffer, true, 'SharedArrayBuffer must be available');
    recordPhase('Browser Context Isolation', 'PASS', { isolation });

    // Helper: Wait for dev server readiness
    const waitForDevServer = async (label, timeoutMs = 360000) => {
      console.log(`Waiting for ${label} dev server readiness...`);
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (blockedSecurityOrAuthError) throw blockedSecurityOrAuthError;
        const state = await page.evaluate(() => {
          const svc = window.__GBCODER_WEBCONTAINER_SERVICE__ || window.webcontainerService;
          return {
            stage: svc?.getState().startupStage,
            serverUrl: svc?.getState().serverUrl,
          };
        });
        if (state.serverUrl) {
          console.log(`  [dev-server] ${label} ready at: ${state.serverUrl}`);
          return state.serverUrl;
        }
        await page.waitForTimeout(2000);
      }
      throw new Error(`Timeout waiting for ${label} dev server to become ready`);
    };

    // Helper: Inspect project metadata record in gb-coder-projects-db/projects
    const readIdbProjectRecord = async (projectId) => {
      return await page.evaluate((pid) => {
        return new Promise((resolve) => {
          const req = indexedDB.open('gb-coder-projects-db', 1);
          req.onerror = () => resolve({ error: req.error?.message || 'open failed' });
          req.onsuccess = () => {
            const db = req.result;
            try {
              if (!db.objectStoreNames.contains('projects')) {
                resolve({ error: 'projects store not found in gb-coder-projects-db' });
                return;
              }
              const tx = db.transaction(['projects'], 'readonly');
              const store = tx.objectStore('projects');
              const getReq = store.get(pid);
              getReq.onsuccess = () => resolve({ found: !!getReq.result, record: getReq.result || null });
              getReq.onerror = () => resolve({ error: getReq.error?.message || 'get failed' });
            } catch (e) {
              resolve({ error: e.message });
            }
          };
        });
      }, projectId);
    };

    // Helper: Inspect actual IndexedDB content for a file in gb-coder-projects-db/projectFiles
    const readIdbProjectFile = async (projectId, filePath) => {
      return await page.evaluate(
        ({ pid, fp }) => {
          return new Promise((resolve) => {
            const req = indexedDB.open('gb-coder-projects-db', 1);
            req.onerror = () => resolve({ error: req.error?.message });
            req.onsuccess = () => {
              const db = req.result;
              try {
                if (!db.objectStoreNames.contains('projectFiles')) {
                  resolve({ error: 'projectFiles store not found in gb-coder-projects-db' });
                  return;
                }
                const tx = db.transaction(['projectFiles'], 'readonly');
                const store = tx.objectStore('projectFiles');
                const getReq = store.get([pid, fp]);
                getReq.onsuccess = () => {
                  resolve({
                    found: !!getReq.result,
                    content: getReq.result ? getReq.result.content : null,
                    projectId: getReq.result ? getReq.result.projectId : null,
                    path: getReq.result ? getReq.result.path : null,
                  });
                };
                getReq.onerror = () => resolve({ error: getReq.error?.message });
              } catch (e) {
                resolve({ error: e.message });
              }
            };
          });
        },
        { pid: projectId, fp: filePath },
      );
    };

    // Helper: Ensure Explorer tree is open and open a file in Monaco
    const openFileInMonaco = async (filePath) => {
      const isTreeVisible = await page.isVisible('[data-testid="vscode-file-tree"]');
      if (!isTreeVisible) {
        const explorerBtn = await page.waitForSelector('[data-testid="activity-bar-explorer"]', { timeout: 10000 });
        await explorerBtn.click();
      }
      const fileNode = await page.waitForSelector(`[data-testid="tree-file"][data-path="${filePath}"]`, { timeout: 10000 });
      await fileNode.click();
      await page.waitForSelector('.monaco-editor', { timeout: 10000 });
    };

    // Helper: Read active Monaco model value for a file path
    const readMonacoModelContent = async (filePath) => {
      return await page.evaluate((fp) => {
        const monacoApi = window.monaco;
        if (!monacoApi?.editor?.getModels) return null;
        const models = monacoApi.editor.getModels();
        const match = models.find((model) => model?.uri?.path?.endsWith(fp) || model?.uri?.path?.includes(fp));
        return match ? match.getValue() : null;
      }, filePath);
    };

    // Helper: Bounded polling for verified IndexedDB autosave commit matching latest Monaco model
    const waitForVerifiedIdbAutosave = async (projectId, filePath, expectedSnippet, timeoutMs = 25000) => {
      console.log(`Verifying IndexedDB storage commit for ${filePath} in project ${projectId}...`);
      const deadline = Date.now() + timeoutMs;
      let lastIdbSummary = 'not-found';
      let lastMonacoSummary = 'not-found';
      while (Date.now() < deadline) {
        await assertNoStorageWarnings(`autosave polling for ${filePath}`);
        const record = await readIdbProjectFile(projectId, filePath);
        const latestMonaco = await readMonacoModelContent(filePath);
        lastIdbSummary = record?.found ? `len=${record.content?.length ?? 0}` : record?.error || 'not-found';
        lastMonacoSummary = typeof latestMonaco === 'string' ? `len=${latestMonaco.length}` : 'null';

        if (
          record &&
          record.found &&
          typeof record.content === 'string' &&
          record.content.includes(expectedSnippet) &&
          typeof latestMonaco === 'string' &&
          record.content.replace(/\r\n/g, '\n').trim() === latestMonaco.replace(/\r\n/g, '\n').trim()
        ) {
          console.log(`  [IndexedDB] Confirmed exact Monaco-to-IndexedDB parity for ${filePath} in store "projectFiles"`);
          return { ...record, monacoContent: latestMonaco };
        }
        await page.waitForTimeout(300);
      }
      throw new Error(
        `Timeout waiting for IndexedDB autosave commit of ${filePath} in project ${projectId} (idb=${lastIdbSummary}, monaco=${lastMonacoSummary})`,
      );
    };

    // 2. Test A: React + Vite Lifecycle
    console.log('\n--- Step 2A: React + Vite Lifecycle Check ---');
    const newBtn = await page.waitForSelector('[data-testid="dashboard-new-project"]', { timeout: 10000 });
    await newBtn.click();
    await page.waitForSelector('[data-testid="new-project-modal"]', { timeout: 10000 });

    const vscodeStyle = await page.waitForSelector('[data-testid="new-project-style-vscode"]', { timeout: 10000 });
    await vscodeStyle.click();

    const reactOpt = await page.waitForSelector('[data-testid="new-project-template-react"]', { timeout: 10000 });
    await reactOpt.click();

    const reactName = `Health React ${Date.now().toString().slice(-4)}`;
    const nameInput = await page.waitForSelector('[data-testid="new-project-name"]', { timeout: 5000 });
    await nameInput.fill(reactName);

    const createBtn = await page.waitForSelector('[data-testid="new-project-create"]', { timeout: 5000 });
    await createBtn.click();

    await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 35000, waitUntil: 'domcontentloaded' });
    const reactUrl = page.url();
    const reactProjectId = reactUrl.split('/projects/')[1].split('/ide')[0];
    assert.ok(reactProjectId, 'Valid project ID parsed from URL');

    const reactProjectMeta = await readIdbProjectRecord(reactProjectId);
    assert.strictEqual(reactProjectMeta.found, true, 'React project record must exist in IndexedDB projects store');
    assert.strictEqual(reactProjectMeta.record.id, reactProjectId, 'React IndexedDB project id must match URL');
    assert.strictEqual(reactProjectMeta.record.name, reactName, 'React IndexedDB project name must match input');
    assert.strictEqual(reactProjectMeta.record.projectType, 'react', 'React IndexedDB projectType must be react');

    const reactServerUrl = await waitForDevServer('React');

    const reactFrame = page.frameLocator('[data-testid="preview-iframe"]');
    await reactFrame.locator('#root h1').waitFor({ timeout: 35000 });
    const initialReactHeading = await reactFrame.locator('#root h1').textContent();
    assert.match(initialReactHeading, /Hello from React/i);

    // Monaco Keyboard Edit
    await openFileInMonaco('App.jsx');

    const monacoPane = await page.waitForSelector('.monaco-editor', { timeout: 10000 });
    await monacoPane.click();

    const uniqueReactHeading = `GB Coder Production Monitor React ${Date.now().toString().slice(-4)}`;
    const editedReactCode = `import { useState } from 'react';

export default function App() {
  return (
    <div className="card">
      <h1 data-testid="heading">${uniqueReactHeading}</h1>
      <p>Production reliability monitor verified.</p>
    </div>
  );
}
`;
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText(editedReactCode);

    // Verify Monaco buffer immediately contains edited code
    const reactMonacoContent = await readMonacoModelContent('App.jsx');
    assert.ok(reactMonacoContent && reactMonacoContent.includes(uniqueReactHeading), 'Monaco model must match React edit');

    // Wait for native Vite HMR in preview iframe
    await reactFrame.locator(`text=${uniqueReactHeading}`).waitFor({ timeout: 30000 });
    const hmrReactHeading = await reactFrame.locator('#root h1').textContent();
    assert.strictEqual(hmrReactHeading.trim(), uniqueReactHeading);

    // Hardened IndexedDB autosave inspection (exact content + Monaco parity)
    const idbReactRecord = await waitForVerifiedIdbAutosave(reactProjectId, 'App.jsx', uniqueReactHeading);
    assert.strictEqual(idbReactRecord.projectId, reactProjectId, 'Record projectId matches active project');
    assert.strictEqual(idbReactRecord.path, 'App.jsx', 'Record path matches edited file');
    const savedReactContent = idbReactRecord.content;

    recordPhase('React + Vite Lifecycle & HMR', 'PASS', {
      projectId: reactProjectId,
      projectName: reactName,
      serverUrl: reactServerUrl,
      initialHeading: initialReactHeading.trim(),
      updatedHeading: hmrReactHeading.trim(),
      monacoMatchesIdb: true,
      idbStorageVerified: true,
    });

    // 3. Test B: Vue + Vite Lifecycle
    console.log('\n--- Step 2B: Vue + Vite Lifecycle Check ---');
    await page.goto(`${targetConfig.targetUrl}/app/projects`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="project-dashboard"]', { timeout: 15000 });

    const newBtnVue = await page.waitForSelector('[data-testid="dashboard-new-project"]', { timeout: 10000 });
    await newBtnVue.click();
    await page.waitForSelector('[data-testid="new-project-modal"]', { timeout: 10000 });

    const vscodeStyleVue = await page.waitForSelector('[data-testid="new-project-style-vscode"]', { timeout: 10000 });
    await vscodeStyleVue.click();

    const vueOpt = await page.waitForSelector('[data-testid="new-project-template-vue"]', { timeout: 10000 });
    await vueOpt.click();

    const vueName = `Health Vue ${Date.now().toString().slice(-4)}`;
    const vueNameInput = await page.waitForSelector('[data-testid="new-project-name"]', { timeout: 5000 });
    await vueNameInput.fill(vueName);

    const createBtnVue = await page.waitForSelector('[data-testid="new-project-create"]', { timeout: 5000 });
    await createBtnVue.click();

    await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 35000, waitUntil: 'domcontentloaded' });
    const vueUrl = page.url();
    const vueProjectId = vueUrl.split('/projects/')[1].split('/ide')[0];
    assert.ok(vueProjectId, 'Valid project ID parsed from Vue URL');

    const vueProjectMeta = await readIdbProjectRecord(vueProjectId);
    assert.strictEqual(vueProjectMeta.found, true, 'Vue project record must exist in IndexedDB projects store');
    assert.strictEqual(vueProjectMeta.record.id, vueProjectId, 'Vue IndexedDB project id must match URL');
    assert.strictEqual(vueProjectMeta.record.name, vueName, 'Vue IndexedDB project name must match input');
    assert.strictEqual(vueProjectMeta.record.projectType, 'vue', 'Vue IndexedDB projectType must be vue');

    const vueServerUrl = await waitForDevServer('Vue');

    const vueFrame = page.frameLocator('[data-testid="preview-iframe"]');
    await vueFrame.locator('#app h1, h1').waitFor({ timeout: 35000 });
    const initialVueHeading = await vueFrame.locator('#app h1, h1').textContent();
    assert.match(initialVueHeading, /Hello from Vue/i);

    // Monaco Keyboard Edit on App.vue
    await openFileInMonaco('App.vue');

    const monacoPaneVue = await page.waitForSelector('.monaco-editor', { timeout: 10000 });
    await monacoPaneVue.click();

    const uniqueVueHeading = `GB Coder Production Monitor Vue ${Date.now().toString().slice(-4)}`;
    const editedVueCode = `<template>
  <div class="card">
    <h1 data-testid="heading">${uniqueVueHeading}</h1>
    <p>Vue production health check verified.</p>
  </div>
</template>

<script setup>
import { ref } from 'vue';
</script>
`;
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText(editedVueCode);

    const vueMonacoContent = await readMonacoModelContent('App.vue');
    assert.ok(vueMonacoContent && vueMonacoContent.includes(uniqueVueHeading), 'Monaco model must match Vue edit');

    // Wait for native Vite HMR in Vue preview
    await vueFrame.locator(`text=${uniqueVueHeading}`).waitFor({ timeout: 30000 });
    const hmrVueHeading = await vueFrame.locator('#app h1, h1').textContent();
    assert.strictEqual(hmrVueHeading.trim(), uniqueVueHeading);

    // Hardened IndexedDB autosave inspection
    const idbVueRecord = await waitForVerifiedIdbAutosave(vueProjectId, 'App.vue', uniqueVueHeading);
    assert.strictEqual(idbVueRecord.projectId, vueProjectId, 'Vue record projectId matches active project');
    assert.strictEqual(idbVueRecord.path, 'App.vue', 'Vue record path matches edited file');

    recordPhase('Vue + Vite Lifecycle & HMR', 'PASS', {
      projectId: vueProjectId,
      projectName: vueName,
      serverUrl: vueServerUrl,
      initialHeading: initialVueHeading.trim(),
      updatedHeading: hmrVueHeading.trim(),
      monacoMatchesIdb: true,
      idbStorageVerified: true,
    });

    // 4. Test C: Project Switching Persistence (React -> Vue -> React)
    console.log('\n--- Step 2C: Project Switching Persistence ---');
    await page.goto(`${targetConfig.targetUrl}/app/projects`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForSelector('[data-testid="project-dashboard"]', { timeout: 15000 });

    const reactCard = await page.waitForSelector(`text=${reactName}`, { timeout: 10000 });
    await reactCard.click();
    await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 35000, waitUntil: 'domcontentloaded' });

    await waitForDevServer('React Reopen');
    const reactReopenFrame = page.frameLocator('[data-testid="preview-iframe"]');
    await reactReopenFrame.locator('#root h1').waitFor({ timeout: 35000 });
    const reopenedReactHeading = await reactReopenFrame.locator('#root h1').textContent();
    assert.strictEqual(reopenedReactHeading.trim(), uniqueReactHeading);

    // Open App.jsx in Monaco and confirm exact match against IndexedDB
    await openFileInMonaco('App.jsx');

    const recheckedIdbRecord = await readIdbProjectFile(reactProjectId, 'App.jsx');
    const reopenedMonacoContent = await readMonacoModelContent('App.jsx');
    assert.strictEqual(
      recheckedIdbRecord.content.replace(/\r\n/g, '\n').trim(),
      savedReactContent.replace(/\r\n/g, '\n').trim(),
      'React file in IndexedDB must exactly match saved content after project switch',
    );
    assert.strictEqual(
      reopenedMonacoContent.replace(/\r\n/g, '\n').trim(),
      recheckedIdbRecord.content.replace(/\r\n/g, '\n').trim(),
      'Reopened Monaco editor content must match IndexedDB record',
    );
    await assertNoStorageWarnings('project switching');

    recordPhase('Project Switching Persistence', 'PASS', {
      message: 'Reopened React project rendered edited heading and matched IndexedDB + Monaco content',
      reopenedHeading: reopenedReactHeading.trim(),
      idbContentIntegrityVerified: true,
      monacoMatchesIdbAfterReopen: true,
    });

    // 5. Test D: Browser Hard Reload Persistence
    console.log('\n--- Step 2D: Browser Reload Persistence ---');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForDevServer('React Reload');

    const reactReloadFrame = page.frameLocator('[data-testid="preview-iframe"]');
    await reactReloadFrame.locator('#root h1').waitFor({ timeout: 35000 });
    const reloadedReactHeading = await reactReloadFrame.locator('#root h1').textContent();
    assert.strictEqual(reloadedReactHeading.trim(), uniqueReactHeading);

    await openFileInMonaco('App.jsx');

    const reloadedIdbProject = await readIdbProjectRecord(reactProjectId);
    assert.strictEqual(reloadedIdbProject.found, true, 'React project record must survive reload');
    assert.strictEqual(reloadedIdbProject.record.name, reactName, 'Project identity must survive reload');

    const reloadedIdbFile = await readIdbProjectFile(reactProjectId, 'App.jsx');
    const reloadedMonacoContent = await readMonacoModelContent('App.jsx');
    assert.strictEqual(
      reloadedIdbFile.content.replace(/\r\n/g, '\n').trim(),
      savedReactContent.replace(/\r\n/g, '\n').trim(),
      'IndexedDB file content must survive full browser reload',
    );
    assert.strictEqual(
      reloadedMonacoContent.replace(/\r\n/g, '\n').trim(),
      reloadedIdbFile.content.replace(/\r\n/g, '\n').trim(),
      'Reloaded Monaco model content must match IndexedDB record',
    );
    await assertNoStorageWarnings('browser reload');

    recordPhase('Browser Reload Persistence', 'PASS', {
      message: 'Persisted heading, project identity, IndexedDB content, and Monaco buffer survived full Chromium reload',
      reloadedHeading: reloadedReactHeading.trim(),
      monacoMatchesIdbAfterReload: true,
    });
  } catch (err) {
    console.error('\n[FAIL] CHROMIUM RUNTIME ERROR:', redactSecrets(err.message || String(err), EXTRA_SECRETS));
    ensureDiagnosticsDir();
    try {
      await page.screenshot({ path: path.join(DIAGNOSTICS_DIR, 'failure-screenshot.png'), fullPage: true });
      console.log('Saved failure screenshot to diagnostics/failure-screenshot.png');
    } catch (screenshotErr) {
      console.error('Failed to capture failure screenshot:', redactSecrets(screenshotErr.message, EXTRA_SECRETS));
    }
    throw err;
  } finally {
    await browser.close();
  }
}

function writeSummaryAndMarkdown() {
  ensureDiagnosticsDir();
  const cleanReport = redactReportObject(report, EXTRA_SECRETS);
  const summaryPath = path.join(DIAGNOSTICS_DIR, 'health-report.json');
  fs.writeFileSync(summaryPath, JSON.stringify(cleanReport, null, 2), 'utf-8');
  console.log(`\nDiagnostics report saved to: ${summaryPath}`);

  const stepSummaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (stepSummaryFile) {
    const markdown = [
      `# GB Coder Production Reliability Health Report`,
      `**Target**: \`${cleanReport.targetUrl}\`  `,
      `**Status**: \`${cleanReport.status}\`  `,
      `**Auth Status**: \`${cleanReport.authStatus}\`  `,
      `**Timestamp**: \`${cleanReport.timestamp}\`  `,
      `**Duration**: \`${(cleanReport.durationMs / 1000).toFixed(1)}s\`  `,
      `**Browser Version**: \`${cleanReport.browserVersion || 'N/A'}\`  `,
      ``,
      `## Verification Phases`,
      `| Phase | Status | Details |`,
      `| :--- | :--- | :--- |`,
      ...Object.entries(cleanReport.phases).map(([name, data]) => {
        const msg = redactSecrets(data.message || (data.headers ? JSON.stringify(data.headers) : 'OK'), EXTRA_SECRETS);
        return `| ${name} | **${data.status}** | ${msg} |`;
      }),
      ``,
    ];

    if (cleanReport.failures.length > 0) {
      markdown.push(`## Failures Encountered`);
      for (const fail of cleanReport.failures) {
        markdown.push(`- \`${redactSecrets(fail, EXTRA_SECRETS)}\``);
      }
      markdown.push(``);
    }

    try {
      fs.appendFileSync(stepSummaryFile, markdown.join('\n'), 'utf-8');
      console.log('Appended summary to GITHUB_STEP_SUMMARY');
    } catch (e) {
      console.error('Failed to write to GITHUB_STEP_SUMMARY:', redactSecrets(e.message, EXTRA_SECRETS));
    }
  }
}

async function main() {
  const startTime = Date.now();
  console.log('================================================================');
  console.log('GB CODER - PRODUCTION RELIABILITY HEALTH MONITOR');
  console.log('Target:', SAFE_TARGET_URL);
  console.log('Timestamp:', report.timestamp);
  console.log('================================================================');

  try {
    const targetConfig = validateTargetUrl(RAW_TARGET_URL, {
      bypassSecret: BYPASS_SECRET,
    });
    report.targetUrl = sanitizeTargetUrl(targetConfig.targetUrl, EXTRA_SECRETS);
    report.authStatus = targetConfig.useBypass ? 'BYPASS_CONFIGURED' : 'PUBLIC_NO_BYPASS';

    await verifyHttpEndpoints(targetConfig);
    await runChromiumWebContainerChecks(targetConfig);

    report.status = 'PASS';
    console.log('\n================================================================');
    console.log('ALL PRODUCTION RELIABILITY HEALTH CHECKS PASSED (100%)');
    console.log('================================================================');
  } catch (err) {
    const safeMsg = redactSecrets(err?.message || String(err), EXTRA_SECRETS);
    if (err instanceof AuthenticationRequiredError || err?.statusCategory === 'BLOCKED' || err?.code === 'AUTHENTICATION_REQUIRED') {
      report.status = 'BLOCKED';
      report.authStatus = 'AUTHENTICATION_REQUIRED';
      recordPhase('Authentication Gate', 'BLOCKED', { message: safeMsg });
      console.error('\nMONITORING BLOCKED (AUTHENTICATION_REQUIRED):', safeMsg);
    } else {
      report.status = 'FAIL';
      if (err?.code) {
        report.authStatus = err.code;
      }
      console.error('\nMONITORING FAILED:', safeMsg);
    }
    report.failures.push(safeMsg);
    process.exitCode = 1;
  } finally {
    report.durationMs = Date.now() - startTime;
    writeSummaryAndMarkdown();
  }
}

const isMainModule =
  process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);

if (isMainModule) {
  main();
}
