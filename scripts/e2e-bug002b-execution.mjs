/**
 * BUG-002B real Chromium / WebContainer execution checks. Disposable imported
 * project and isolated browser context; no owner project or evidence files.
 * Run: node scripts/e2e-bug002b-execution.mjs --scenario=terminal|tasks|server
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const scenario = process.argv.find((arg) => arg.startsWith('--scenario='))?.split('=')[1] ?? 'terminal';
const port = 4300 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
const projectDir = fs.mkdtempSync(path.join(process.env.LOCALAPPDATA || process.cwd(), 'Temp', 'gbcoder-bug002b-'));
const files = {
  'package.json': JSON.stringify({
    name: 'bug002b-execution',
    version: '1.0.0',
    private: true,
    scripts: {
      dev: 'node server.mjs',
      build: 'node build.mjs',
      test: 'node test.mjs',
      long: 'node long.mjs',
    },
  }, null, 2),
  'index.html': '<!doctype html><html><body><h1>BUG002B_APP_V1</h1></body></html>',
  'server.mjs': "import http from 'node:http'; import fs from 'node:fs'; http.createServer((req,res)=>{res.setHeader('content-type','text/html'); res.end(fs.readFileSync('index.html','utf8'))}).listen(3000,()=>console.log('BUG002B_SERVER_READY'));\n",
  'build.mjs': "import fs from 'node:fs'; fs.mkdirSync('dist',{recursive:true}); fs.writeFileSync('dist/bug002b.txt','BUG002B_ARTIFACT'); console.log('BUG002B_BUILD_OK');\n",
  'test.mjs': "import fs from 'node:fs'; if(fs.existsSync('fail.flag')){console.error('BUG002B_TEST_FAIL');process.exit(7)} console.log('BUG002B_TEST_OK');\n",
  'long.mjs': "console.log('BUG002B_LONG_STARTED'); setInterval(()=>{},1000);\n",
};
for (const [file, content] of Object.entries(files)) {
  fs.writeFileSync(path.join(projectDir, file), content);
}

async function health() {
  return new Promise((resolve) => {
    const req = http.get(`${base}/api/health`, (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false));
    req.setTimeout(1000, () => { req.destroy(); resolve(false); });
  });
}
async function menu(page, group, id) {
  await page.locator(`[data-testid="menubar-${group.toLowerCase()}"]`).click();
  await page.locator(`[data-testid="menu-${group.toLowerCase()}-${id.replaceAll('.', '-')}"]`).click();
}
async function terminalText(page) {
  return page.locator('.xterm-rows').first().innerText();
}
async function shell(page, command) {
  const term = page.locator('.xterm').first();
  await term.click();
  await page.keyboard.type(command);
  await page.keyboard.press('Enter');
}
async function main() {
  const server = spawn(process.execPath, ['scripts/preview-combined.mjs', `--port=${port}`], { stdio: 'ignore' });
  let browser;
  try {
    const deadline = Date.now() + 25000;
    while (!(await health())) {
      assert.ok(Date.now() < deadline, 'Combined production-header preview did not start');
      await new Promise((r) => setTimeout(r, 250));
    }
    browser = await chromium.launch({ headless: true, args: ['--enable-features=SharedArrayBuffer', '--no-sandbox'] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    const warnings = [];
    page.on('console', (message) => {
      if (/WASI.*ExperimentalWarning/.test(message.text())) warnings.push(message.text());
      if (message.type() === 'error') console.log(`BROWSER_ERROR=${message.text().slice(0, 260)}`);
      if (/WebContainer|Task|npm|Runtime|runtime/i.test(message.text()) && message.type() !== 'error')
        console.log(`BROWSER_${message.type()}=${message.text().slice(0, 220)}`);
    });
    page.on('pageerror', (error) => console.log(`PAGE_ERROR=${error.message.slice(0, 260)}`));
    await page.addInitScript(() => localStorage.setItem('gbcoder_onboarded', 'true'));
    await page.goto(`${base}/app/`, { waitUntil: 'domcontentloaded' });
    assert.equal(await page.evaluate(() => crossOriginIsolated), true, 'COOP/COEP isolation required');
    await page.locator('[data-testid="dashboard-empty-create"], button:has-text("New Project")').first().click();
    await page.locator('[data-testid="new-project-tab-upload"]').click();
    await page.locator('[data-testid="new-project-upload-panel"] input[webkitdirectory]').setInputFiles(projectDir);
    await page.locator('[data-testid="confirm-import"]').click();
    await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 30000 });
    const projectId = page.url().match(/\/app\/projects\/([^/]+)\/ide/)[1];
    console.log(`PROJECT=${projectId} SCENARIO=${scenario}`);
    const dialog = page.locator('[role="dialog"]').first();
    if (await dialog.isVisible({ timeout: 1000 }).catch(() => false)) {
      console.log(`DIALOG=${(await dialog.innerText()).slice(0, 400)}`);
      const trust = dialog.getByRole('button', { name: /trust|allow|continue/i }).first();
      if (await trust.isVisible().catch(() => false)) await trust.click();
    }
    if (scenario === 'terminal') {
      await menu(page, 'Terminal', 'workbench.action.terminal.new');
      await page.waitForFunction(() => document.querySelectorAll('[data-testid^="terminal-session-tab-"]').length > 0, { timeout: 120000 });
      await shell(page, 'echo BUG002B_TERMINAL_OK');
      await page.waitForFunction(() => (document.querySelector('.xterm-rows')?.textContent?.match(/BUG002B_TERMINAL_OK/g) ?? []).length >= 3, null, { timeout: 20000 });
      console.log(`TERMINAL_TEXT=${JSON.stringify((await terminalText(page)).slice(-450))}`);
      console.log(`SESSIONS=${JSON.stringify(await page.evaluate(() => window.__GBCODER_WEBCONTAINER_SERVICE__?.listTerminalSessions()))}`);
      await menu(page, 'Terminal', 'workbench.action.terminal.new');
      await page.waitForFunction(() => document.querySelectorAll('[data-testid^="terminal-session-tab-"]').length >= 2, null, { timeout: 20000 });
      console.log(`TWO_SESSIONS=${JSON.stringify(await page.evaluate(() => window.__GBCODER_WEBCONTAINER_SERVICE__?.listTerminalSessions()))}`);
      await menu(page, 'Terminal', 'workbench.action.terminal.split');
      await page.waitForTimeout(1000);
      console.log(`SPLIT_PANES=${await page.locator('.xterm').count()}`);
      assert.equal(await page.locator('.xterm').count(), 2, 'Split must render two independent xterm panes');
    } else if (scenario === 'tasks') {
      await menu(page, 'Run', 'workbench.action.runBuildTask');
      await page.waitForTimeout(3000);
      console.log(`TASK_SESSIONS=${JSON.stringify(await page.evaluate(() => window.__GBCODER_WEBCONTAINER_SERVICE__?.listTerminalSessions()))}`);
      console.log(`TASK_STATE=${JSON.stringify(await page.evaluate(() => {
        const svc = window.__GBCODER_WEBCONTAINER_SERVICE__;
        return { project: svc?.getActiveProjectId(), stage: svc?.getState().startupStage, sessions: svc?.listTerminalSessions(), artifact: Boolean(window.__GBCODER_WEBCONTAINER_INSTANCE__) };
      }))}`);
      const started = Date.now();
      let artifact = null;
      while (Date.now() - started < 90000 && artifact !== 'BUG002B_ARTIFACT') {
        artifact = await page.evaluate(async () => {
          const wc = window.__GBCODER_WEBCONTAINER_INSTANCE__;
          if (!wc) return null;
          try { return await wc.fs.readFile('dist/bug002b.txt', 'utf8'); } catch { return null; }
        });
        if (artifact !== 'BUG002B_ARTIFACT') await page.waitForTimeout(500);
      }
      assert.equal(artifact, 'BUG002B_ARTIFACT', 'Build must create a real artifact in the project VFS');
      console.log(`TASK_WAIT_MS=${Date.now()-started}`);
      console.log(`TASK_TEXT=${JSON.stringify((await terminalText(page)).slice(-500))}`);
      console.log(`TASK_FINAL=${JSON.stringify(await page.evaluate(async () => {
        const svc = window.__GBCODER_WEBCONTAINER_SERVICE__;
        return { sessions: svc?.listTerminalSessions(), artifact: await window.__GBCODER_WEBCONTAINER_INSTANCE__.fs.readFile('dist/bug002b.txt','utf8') };
      }))}`);
    } else if (scenario === 'server') {
      await menu(page, 'Run', 'workbench.action.startDevServer');
      await page.locator('[data-testid="preview-iframe"]').waitFor({ state: 'visible', timeout: 180000 });
      console.log(`PREVIEW=${await page.locator('[data-testid="preview-iframe"]').getAttribute('src')}`);
    }
    console.log(`WASI_WARNINGS=${warnings.length}`);
  } finally {
    await browser?.close();
    server.kill();
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
