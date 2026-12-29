/**
 * BUG-002B real Chromium / WebContainer execution checks. Disposable imported
 * project and isolated browser context; no owner project or evidence files.
 * Run: node scripts/e2e-bug002b-execution.mjs --scenario=terminal|tasks|server|active|active-build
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
  'test.mjs': "console.error('BUG002B_TEST_FAIL'); process.exit(7);\n",
  'long.mjs': "import fs from 'node:fs'; let n=0; console.log('BUG002B_LONG_STARTED'); setInterval(()=>fs.writeFileSync('heartbeat.txt',String(++n)),300);\n",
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
async function terminalText(page, viewport = 'primary') {
  return page.locator(`[data-testid="terminal-${viewport}-viewport"] .xterm-rows`).innerText();
}
async function shell(page, command, viewport = 'primary') {
  const term = page.locator(`[data-testid="terminal-${viewport}-viewport"] .xterm`);
  await term.click();
  await page.keyboard.type(command);
  await page.keyboard.press('Enter');
}
async function waitFor(page, condition, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await page.waitForTimeout(250);
  }
  throw new Error(`Condition not met after ${timeoutMs}ms. Terminal: ${(await terminalText(page).catch(() => '')).slice(-500)}`);
}
const summaries = (page) => page.evaluate(() => window.__GBCODER_WEBCONTAINER_SERVICE__.listTerminalSessions());
const sessionByTitle = async (page, title, except = []) =>
  (await summaries(page)).find((session) => session.title === title && !except.includes(session.id));
async function task(page, group, id, name, code, marker) {
  const previous = (await summaries(page)).map((s) => s.id);
  await menu(page, group, id);
  await waitFor(page, async () => (await sessionByTitle(page, `Task: ${name}`, previous))?.taskExitCode === code, 90000);
  await waitFor(page, async () => (await terminalText(page)).includes(`[Task] ${name} exited with code ${code}`), 10000);
  const text = await terminalText(page);
  assert.match(text, new RegExp(marker));
  assert.match(text, new RegExp(`\\[Task\\] ${name} exited with code ${code}`));
  console.log(`TASK_${name.toUpperCase()}=${JSON.stringify({ code, marker, tail: text.slice(-240) })}`);
}
async function chooseTask(page, name) {
  await menu(page, 'Run', 'workbench.action.runTask');
  const input = page.getByRole('dialog').getByRole('textbox');
  await waitFor(page, () => input.evaluate((element) => document.activeElement === element), 5000);
  await input.fill(name);
  assert.equal(await input.inputValue(), name);
  await page.getByRole('dialog').getByRole('button', { name: /run task/i }).click();
}
async function preview(page, timeoutMs = 180000) {
  const iframe = page.locator('[data-testid="preview-iframe"]');
  await iframe.waitFor({ state: 'visible', timeout: timeoutMs });
  await waitFor(page, async () => (await iframe.getAttribute('src'))?.includes('--3000--'), timeoutMs);
  const src = await iframe.getAttribute('src');
  await page.frameLocator('[data-testid="preview-iframe"]').getByText('BUG002B_APP_V1').waitFor({ timeout: 90000 });
  console.log(`PREVIEW_CONTENT=${JSON.stringify({ src, title: 'BUG002B_APP_V1' })}`);
  return src;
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
    const pageErrors = [];
    page.on('console', (message) => {
      if (/WASI.*ExperimentalWarning/.test(message.text())) warnings.push(message.text());
      if (message.type() === 'error') console.log(`BROWSER_ERROR=${message.text().slice(0, 260)}`);
      if (/WebContainer|Task|npm|Runtime|runtime|DevServerManager|port.close/i.test(message.text()) && message.type() !== 'error')
        console.log(`BROWSER_${message.type()}=${message.text().slice(0, 220)}`);
    });
    page.on('pageerror', (error) => {
      pageErrors.push(error.message);
      console.log(`PAGE_ERROR=${(error.stack || error.message).slice(0, 1050)}`);
    });
    await page.addInitScript(() => localStorage.setItem('gbcoder_onboarded', 'true'));
    await page.goto(`${base}/app/`, { waitUntil: 'domcontentloaded' });
    assert.equal(await page.evaluate(() => crossOriginIsolated), true, 'COOP/COEP isolation required');
    await page.locator('[data-testid="dashboard-empty-create"], button:has-text("New Project")').first().click();
    await page.locator('[data-testid="new-project-tab-upload"]').click();
    await page.locator('[data-testid="new-project-upload-panel"] input[webkitdirectory]').setInputFiles(projectDir);
    await page.locator('[data-testid="confirm-import"]').click();
    await page.waitForURL(/\/app\/projects\/[^/]+\/ide/, { timeout: 30000 });
    await page.locator('[data-testid="vscode-mode"]').waitFor({ timeout: 30000 });
    await waitFor(page, () => page.evaluate(() => Boolean(window.__GBCODER_WEBCONTAINER_SERVICE__)));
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
      await waitFor(page, async () => (await summaries(page)).length > 0, 120000);
      await shell(page, 'echo BUG002B_TERMINAL_OK');
      await waitFor(page, async () => (await terminalText(page)).split('BUG002B_TERMINAL_OK').length >= 4, 30000);
      console.log(`TERMINAL_TEXT=${JSON.stringify((await terminalText(page)).slice(-450))}`);
      console.log(`SESSIONS=${JSON.stringify(await summaries(page))}`);
      await menu(page, 'Terminal', 'workbench.action.terminal.new');
      await waitFor(page, async () => (await summaries(page)).length >= 2);
      console.log(`TWO_SESSIONS=${JSON.stringify(await summaries(page))}`);
      await menu(page, 'Terminal', 'workbench.action.terminal.split');
      await page.locator('[data-testid="terminal-split-viewport"] .xterm').waitFor();
      assert.equal(await page.locator('.xterm').count(), 2, 'Split must render two independent xterm panes');
      await shell(page, 'echo BUG002B_SPLIT_ONLY', 'split');
      await waitFor(page, async () => (await terminalText(page, 'split')).split('BUG002B_SPLIT_ONLY').length >= 3, 30000);
      assert.doesNotMatch(await terminalText(page), /BUG002B_SPLIT_ONLY/);
      console.log('SPLIT_INDEPENDENT=true');
      await menu(page, 'Terminal', 'workbench.action.terminal.clear');
      await waitFor(page, async () => !(await terminalText(page)).includes('BUG002B_TERMINAL_OK'), 10000);
      console.log('CLEAR_IS_LOCAL=true');
      await menu(page, 'Terminal', 'workbench.action.terminal.focus');
      await shell(page, 'echo BUG002B_AFTER_CLEAR');
      await waitFor(page, async () => (await terminalText(page)).split('BUG002B_AFTER_CLEAR').length >= 3, 30000);
      await menu(page, 'Terminal', 'workbench.action.terminal.rename');
      const rename = page.getByRole('dialog');
      await rename.getByRole('textbox').fill('BUG002B Renamed');
      await rename.getByRole('button', { name: /rename|save|confirm/i }).click();
      await waitFor(page, async () => Boolean((await summaries(page)).find((s) => s.title === 'BUG002B Renamed')));
      console.log('RENAME=true');
    } else if (scenario === 'tasks') {
      await task(page, 'Run', 'workbench.action.runBuildTask', 'build', 0, 'BUG002B_BUILD_OK');
      const artifact = await page.evaluate(() => window.__GBCODER_WEBCONTAINER_INSTANCE__.fs.readFile('dist/bug002b.txt', 'utf8'));
      assert.equal(artifact, 'BUG002B_ARTIFACT', 'Build must create a real artifact in the project VFS');
      await task(page, 'Terminal', 'workbench.action.runTestTask', 'test', 7, 'BUG002B_TEST_FAIL');
      await chooseTask(page, 'long');
      await waitFor(page, async () => (await terminalText(page)).includes('BUG002B_LONG_STARTED'), 90000);
      const longSession = await sessionByTitle(page, 'Task: long');
      assert.equal(longSession.taskExitCode, null);
      const heartbeat = () => page.evaluate(async () => {
        try { return await window.__GBCODER_WEBCONTAINER_INSTANCE__.fs.readFile('heartbeat.txt', 'utf8'); } catch { return null; }
      });
      await waitFor(page, async () => Number(await heartbeat()) >= 2, 15000);
      await menu(page, 'Terminal', 'workbench.action.terminal.kill');
      await waitFor(page, async () => !(await sessionByTitle(page, 'Task: long')), 30000);
      const afterKill = await heartbeat();
      await page.waitForTimeout(1600);
      assert.equal(await heartbeat(), afterKill, 'Killing the terminal must stop the real child process');
      console.log('LONG_TASK_KILLED=true');
      await chooseTask(page, 'long');
      try {
        await waitFor(page, async () => (await terminalText(page)).includes('BUG002B_LONG_STARTED'), 20000);
      } catch (error) {
        console.log(`SECOND_LONG_SESSIONS=${JSON.stringify(await summaries(page))}`);
        console.log(`SECOND_LONG_UI=${JSON.stringify((await page.locator('body').innerText()).slice(-900))}`);
        throw error;
      }
      await waitFor(page, async () => Number(await heartbeat()) > Number(afterKill) + 1, 15000);
      await page.locator('[data-testid="terminal-primary-viewport"] .xterm').click();
      await page.keyboard.press('Control+c');
      await waitFor(page, async () => (await sessionByTitle(page, 'Task: long'))?.taskExitCode === -1, 30000);
      await waitFor(page, async () => (await terminalText(page)).includes('[Task] long cancelled'), 10000);
      const afterInterrupt = await heartbeat();
      await page.waitForTimeout(1600);
      assert.equal(await heartbeat(), afterInterrupt, 'Ctrl+C must stop the real task process');
      console.log('LONG_TASK_INTERRUPTED=true');
      await menu(page, 'Terminal', 'workbench.action.terminal.new');
      await waitFor(page, async () => (await summaries(page)).some((s) => s.title.startsWith('Terminal')), 60000);
      await shell(page, 'node long.mjs');
      await waitFor(page, async () => (await terminalText(page)).includes('BUG002B_LONG_STARTED'), 30000);
      await task(page, 'Run', 'workbench.action.runBuildTask', 'build', 0, 'BUG002B_BUILD_OK');
      const shellSession = (await summaries(page)).find((s) => s.title.startsWith('Terminal'));
      assert.equal(shellSession.status, 'running');
      await page.locator(`[data-testid="terminal-session-tab-${shellSession.id}"]`).click();
      await page.locator('[data-testid="terminal-primary-viewport"] .xterm').click();
      await page.keyboard.press('Control+c');
      await shell(page, 'echo BUG002B_INTERRUPTED_SHELL_OK');
      await waitFor(page, async () => (await terminalText(page)).split('BUG002B_INTERRUPTED_SHELL_OK').length >= 3, 30000);
      console.log('TASK_FOREGROUND_ISOLATED=true');
    } else if (scenario === 'server') {
      await menu(page, 'Run', 'workbench.action.startDevServer');
      await preview(page);
      const serverSession = (await summaries(page)).find((session) => session.title === 'Dev Server');
      assert.ok(serverSession, 'Server must own a dedicated shell');
      await menu(page, 'Run', 'workbench.action.stopDevServer');
      await waitFor(page, async () => !(await page.locator('[data-testid="preview-iframe"]').isVisible()) &&
        await page.locator('[data-testid="menubar-run"]').isVisible(), 30000);
      console.log('STOP_PREVIEW_HIDDEN=true');
      await waitFor(page, async () =>
        await page.getByText('Development server stopped.', { exact: true }).isVisible(), 10000);
      console.log('STOP_CONFIRMED=true');
      console.log(`STOP_STATE=${JSON.stringify(await page.evaluate(() => window.__GBCODER_WEBCONTAINER_SERVICE__.getState())).slice(0, 700)}`);
      await menu(page, 'Run', 'workbench.action.restartDevServer');
      try {
        await preview(page, 65000);
      } catch (error) {
        console.log(`RESTART_STATE=${JSON.stringify(await page.evaluate(() => window.__GBCODER_WEBCONTAINER_SERVICE__.getState())).slice(0, 900)}`);
        console.log(`RESTART_TERMINAL=${JSON.stringify((await terminalText(page)).slice(-900))}`);
        console.log(`RESTART_SESSIONS=${JSON.stringify(await page.evaluate(() => {
          const svc = window.__GBCODER_WEBCONTAINER_SERVICE__;
          return svc.listTerminalSessions().map((s) => ({ ...s, tail: svc.getTerminalSession(s.id)?.outputBuffer.join('').slice(-900) }));
        }))}`);
        throw error;
      }
      console.log(`SERVER_SESSION=${JSON.stringify((await summaries(page)).find((s) => s.id === serverSession.id))}`);
      const serverLifecycle = await page.evaluate((id) => {
        const svc = window.__GBCODER_WEBCONTAINER_SERVICE__;
        return {
          readyCount: svc.getTerminalSession(id)?.outputBuffer.join('').split('BUG002B_SERVER_READY').length - 1,
          activePorts: svc.getState().activeServers.map((s) => s.port),
        };
      }, serverSession.id);
      assert.ok(serverLifecycle.readyCount >= 2, 'Restart must launch the real server process again');
      assert.ok(serverLifecycle.activePorts.includes(3000), 'Restart must rebind the preview port');
      console.log(`RESTART_PROCESS=${JSON.stringify(serverLifecycle)}`);
      await menu(page, 'Run', 'workbench.action.stopAllRuntimes');
      const confirmation = page.getByRole('dialog');
      if (await confirmation.isVisible({ timeout: 1000 }).catch(() => false)) {
        await confirmation.getByRole('button', { name: /stop all/i }).click();
      }
      await waitFor(page, async () =>
        (await summaries(page)).length === 0 &&
        !(await page.locator('[data-testid="preview-iframe"]').isVisible()) &&
        (await page.evaluate(() => window.__GBCODER_WEBCONTAINER_SERVICE__.getState().activeServers.length)) === 0,
      30000);
      console.log('STOP_ALL_TERMINATED_SERVER_AND_SESSIONS=true');
    } else if (scenario === 'active') {
      await menu(page, 'Run', 'workbench.action.runActiveTarget');
      const select = page.getByRole('dialog');
      if (await select.isVisible({ timeout: 1500 }).catch(() => false)) {
        console.log(`ACTIVE_TARGET_CHOICE=${(await select.innerText()).slice(0, 500)}`);
        await select.getByRole('button', { name: /run target/i }).click();
      }
      await preview(page);
    } else if (scenario === 'active-build') {
      const runBuildTarget = async () => {
        await menu(page, 'Run', 'workbench.action.runActiveTarget');
        const select = page.getByRole('dialog');
        await waitFor(page, () => select.getByRole('textbox').evaluate((element) => document.activeElement === element), 5000);
        await select.getByRole('textbox').fill('target:sub:root:script:build');
        await select.getByRole('button', { name: /run target/i }).click();
      };
      await runBuildTarget();
      const trustDialog = page.locator('[data-testid="repository-trust-dialog"]');
      if (await trustDialog.isVisible({ timeout: 5000 }).catch(() => false)) {
        await trustDialog.getByRole('button', { name: /trust & run/i }).click();
        await waitFor(page, async () =>
          (await page.evaluate(() => window.__GBCODER_WEBCONTAINER_SERVICE__.getState().activeServers.length)) > 0,
        60000);
        if (await page.locator('[data-testid="review-trust-btn"]').isVisible({ timeout: 1500 }).catch(() => false)) {
          await page.locator('[data-testid="review-trust-btn"]').click();
          await trustDialog.getByRole('button', { name: /trust & run/i }).click();
        }
        await preview(page, 60000);
        await runBuildTarget();
      }
      const trusted = await page.evaluate((id) =>
        JSON.parse(localStorage.getItem('gb-coder-runtime-trust-v1') || '{}')[id]?.userConsented === true,
      projectId);
      assert.equal(trusted, true, 'Run Target must execute only after explicit project trust');
      let artifact = null;
      try {
        await waitFor(page, async () => {
          artifact = await page.evaluate(async () => {
            try { return await window.__GBCODER_WEBCONTAINER_INSTANCE__?.fs.readFile('dist/bug002b.txt', 'utf8'); }
            catch { return null; }
          });
          return artifact === 'BUG002B_ARTIFACT';
        }, 30000);
      } catch (error) {
        console.log(`ACTIVE_BUILD_STATE=${JSON.stringify(await page.evaluate(() => window.__GBCODER_WEBCONTAINER_SERVICE__.getState()))}`);
        console.log(`ACTIVE_BUILD_BODY=${JSON.stringify((await page.locator('body').innerText()).slice(-1500))}`);
        await menu(page, 'Run', 'workbench.action.openRuntimes');
        console.log(`ACTIVE_BUILD_RUNTIME_PANEL=${JSON.stringify((await page.locator('body').innerText()).slice(0, 2600))}`);
        const logsButton = page.getByRole('button', { name: /View Logs/i }).first();
        if (await logsButton.isVisible().catch(() => false)) await logsButton.click();
        console.log(`ACTIVE_BUILD_LOGS=${JSON.stringify((await page.locator('body').innerText()).slice(0, 1500))}`);
        throw error;
      }
      console.log(`ACTIVE_BUILD_ARTIFACT=${artifact}`);
    }
    console.log(`WASI_WARNINGS=${warnings.length}`);
    assert.deepEqual(pageErrors, [], 'No uncaught browser errors in the scenario');
  } finally {
    await browser?.close();
    server.kill();
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
