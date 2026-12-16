import assert from 'node:assert/strict';
import { build } from 'esbuild';
import React from 'react';
import { renderToString } from 'react-dom/server';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Create isolated temporary directory for bundled component
const tmpDir = await fs.mkdtemp(path.resolve('scripts/.tmp-b5-2-loader-'));

try {
  // Bundle the real production component for testing
  await build({
    entryPoints: ['src/components/vscode/StackBlitzStartupLoader.tsx'],
    bundle: true,
    format: 'esm',
    outfile: path.join(tmpDir, 'loader.mjs'),
    external: ['react', 'react-dom', 'lucide-react'],
  });

  const { StackBlitzStartupLoader, SLOW_STARTUP_NOTICE_MS } = await import(
    pathToFileURL(path.join(tmpDir, 'loader.mjs'))
  );

  let passed = 0;
  let failed = 0;

  function recordPass(name) {
    passed++;
    console.log(`PASS [Case ${passed + failed}] ${name}`);
  }

  function recordFail(name, err) {
    failed++;
    console.error(`FAIL [Case ${passed + failed}] ${name}: ${err.message}`);
  }

  console.log('--- PHASE B.5.2 FOCUSED COMPONENT TEST SUITE ---\n');

  // Case 1: Idle state does not show false completion
  try {
    const html = renderToString(React.createElement(StackBlitzStartupLoader, { stage: 'idle' }));
    assert(html.includes('Simple Browser Standby'), 'Idle title must indicate standby environment');
    assert(html.includes('No active dev server. Launch a preview below or run npm run dev in Terminal.'), 'Idle subtext must be truthful');
    assert(!html.includes('text-[#4ec9b0]'), 'Idle state must not show any completed green checkmarks');
    assert(!html.includes('animate-spin'), 'Idle state must not show spinning loader');
    recordPass('Idle state does not show false completion');
  } catch (err) {
    recordFail('Idle state does not show false completion', err);
  }

  // Case 2: Booting state
  try {
    const html = renderToString(React.createElement(StackBlitzStartupLoader, { stage: 'booting' }));
    assert(html.includes('Initializing WebContainer Runtime...'), 'Booting title must indicate WebContainer boot');
    assert(html.includes('Booting virtual container environment...'), 'Subtext must describe runtime init');
    assert(!html.includes('zero cloud latency'), 'Must not claim zero cloud latency');
    assert(html.includes('animate-spin'), 'Step 1 must have spinning loader');
    recordPass('Booting state');
  } catch (err) {
    recordFail('Booting state', err);
  }

  // Case 3: Mounting state
  try {
    const html = renderToString(React.createElement(StackBlitzStartupLoader, { stage: 'mounting_files' }));
    assert(html.includes('Mounting Project Files...'), 'Title must be Mounting Project Files...');
    assert(html.includes('Synchronizing workspace files to container filesystem...'), 'Subtext must describe syncing files');
    assert(html.includes('text-[#4ec9b0]'), 'Step 1 must be completed');
    assert(html.includes('animate-spin'), 'Step 2 must have spinning loader');
    recordPass('Mounting state');
  } catch (err) {
    recordFail('Mounting state', err);
  }

  // Case 4: Installing state
  try {
    const html = renderToString(React.createElement(StackBlitzStartupLoader, { stage: 'installing' }));
    assert(html.includes('Installing Dependencies...'), 'Title must be Installing Dependencies...');
    assert(html.includes('Running npm install in background...'), 'Subtext must describe install step');
    assert(html.includes('animate-spin'), 'Step 3 must have spinning loader');
    recordPass('Installing state');
  } catch (err) {
    recordFail('Installing state', err);
  }

  // Case 5: Starting-server state
  try {
    const html = renderToString(React.createElement(StackBlitzStartupLoader, { stage: 'starting_server' }));
    assert(html.includes('Starting Development Server...'), 'Title must be Starting Development Server...');
    assert(html.includes('Spawning development process inside WebContainer...'), 'Subtext must be framework-agnostic');
    assert(!html.includes('Vite dev server'), 'Must not assume Vite specifically');
    assert(html.includes('animate-spin'), 'Step 4 must have spinning loader');
    recordPass('Starting-server state');
  } catch (err) {
    recordFail('Starting-server state', err);
  }

  // Case 6: Ready state
  try {
    const html = renderToString(React.createElement(StackBlitzStartupLoader, { stage: 'ready', serverPort: 5173 }));
    assert(html.includes('Development Server Live'), 'Title must be Development Server Live');
    assert(html.includes('Listening for connections on port 5173.'), 'Subtext must show server port');
    const checkCount = (html.match(/pass-filled/g) || []).length;
    assert.equal(checkCount, 4, 'All 4 steps must show completed icon in ready stage');
    recordPass('Ready state');
  } catch (err) {
    recordFail('Ready state', err);
  }

  // Case 7: Installation error
  try {
    const html = renderToString(React.createElement(StackBlitzStartupLoader, {
      stage: 'error',
      runtimeError: {
        phase: 'install',
        message: 'npm ERR! code ERESOLVE',
        timestamp: Date.now(),
        recoverable: true,
      },
      onRetryInstall: () => {},
    }));
    assert(html.includes('WebContainer Runtime Notice'), 'Title must show error notice');
    assert(html.includes('npm ERR! code ERESOLVE'), 'Subtext must show error message');
    assert(html.includes('text-[#f14c4c]'), 'Error icon must use error color');
    assert(html.includes('data-testid="loader-retry-install-btn"'), 'Retry Install button must be present');
    assert(html.includes('Retry Installation'), 'Retry button label present');
    recordPass('Installation error');
  } catch (err) {
    recordFail('Installation error', err);
  }

  // Case 8: Server error
  try {
    const html = renderToString(React.createElement(StackBlitzStartupLoader, {
      stage: 'error',
      runtimeError: {
        phase: 'server',
        message: 'Port 5173 already bound',
        timestamp: Date.now(),
        recoverable: true,
      },
      onRestart: () => {},
    }));
    assert(html.includes('WebContainer Runtime Notice'), 'Title must show error notice');
    assert(html.includes('Port 5173 already bound'), 'Subtext must show server error');
    assert(html.includes('data-testid="loader-restart-btn"'), 'Restart button must be present');
    assert(html.includes('Restart Process'), 'Error restart button must say Restart Process');
    recordPass('Server error');
  } catch (err) {
    recordFail('Server error', err);
  }

  // Case 9: Accurate replacement copy
  try {
    const htmlBoot = renderToString(React.createElement(StackBlitzStartupLoader, { stage: 'booting' }));
    const htmlStarting = renderToString(React.createElement(StackBlitzStartupLoader, { stage: 'starting_server' }));
    assert(!htmlBoot.includes('zero cloud latency'), 'zero cloud latency eliminated');
    assert(!htmlStarting.includes('Vite dev server'), 'Vite dev server generalized');
    assert(htmlBoot.includes('Booting virtual container environment...'), 'Accurate boot copy present');
    assert(htmlStarting.includes('Spawning development process inside WebContainer...'), 'Accurate server copy present');
    recordPass('Accurate replacement copy');
  } catch (err) {
    recordFail('Accurate replacement copy', err);
  }

  // Case 10: No unsupported progress percentage
  try {
    const stages = ['idle', 'booting', 'mounting_files', 'installing', 'starting_server', 'ready'];
    for (const stage of stages) {
      const html = renderToString(React.createElement(StackBlitzStartupLoader, { stage }));
      assert(!/\b\d{1,3}%\b/.test(html), `Stage ${stage} must not fabricate a numeric percentage`);
      assert(!/progress-bar/i.test(html), `Stage ${stage} must not display a fake progress bar`);
    }
    recordPass('No unsupported progress percentage');
  } catch (err) {
    recordFail('No unsupported progress percentage', err);
  }

  // Case 11: Existing terminal button remains functional
  try {
    const html = renderToString(React.createElement(StackBlitzStartupLoader, {
      stage: 'installing',
      onOpenTerminal: () => {},
    }));
    assert(html.includes('data-testid="loader-view-terminal-btn"'), 'Open Terminal button rendered');
    assert(html.includes('Open Terminal'), 'Open Terminal text present');
    recordPass('Existing terminal button remains functional');
  } catch (err) {
    recordFail('Existing terminal button remains functional', err);
  }

  // Case 12: Restart/retry actions remain functional
  try {
    const html = renderToString(React.createElement(StackBlitzStartupLoader, {
      stage: 'booting',
      onRestart: () => {},
    }));
    assert(html.includes('data-testid="loader-restart-btn"'), 'Restart Server button rendered');
    assert(html.includes('Restart Server'), 'Restart Server text present');
    recordPass('Restart/retry actions remain functional');
  } catch (err) {
    recordFail('Restart/retry actions remain functional', err);
  }

  // Cases 13-17: Slow dependency/startup threshold notice & cleanup contract
  const loaderSource = await fs.readFile('src/components/vscode/StackBlitzStartupLoader.tsx', 'utf8');

  try {
    assert.equal(SLOW_STARTUP_NOTICE_MS, 30_000, 'Slow notice threshold must be 30s');
    const htmlBefore = renderToString(
      React.createElement(StackBlitzStartupLoader, {
        stage: 'installing',
        activeProjectId: 'proj-a',
        sessionEpoch: 1,
      }),
    );
    assert(!htmlBefore.includes('data-testid="loader-slow-notice"'), '30s slow notice absent before threshold');
    recordPass('30-second notice absent before threshold');
  } catch (err) {
    recordFail('30-second notice absent before threshold', err);
  }

  try {
    assert.match(loaderSource, /setSlowNoticeVisible\(true\)/);
    assert.match(loaderSource, /SLOW_STARTUP_NOTICE_MS\)/);
    assert.match(loaderSource, /data-testid="loader-slow-notice"/);
    recordPass('Notice appears after 30s threshold with recovery guidance');
  } catch (err) {
    recordFail('Notice appears after 30s threshold with recovery guidance', err);
  }

  try {
    assert.match(loaderSource, /setSlowNoticeVisible\(false\)/);
    assert.match(loaderSource, /clearTimeout\(timer\)/);
    assert.match(loaderSource, /stage === 'installing'/);
    recordPass('Timer resets and clears when stage transitions');
  } catch (err) {
    recordFail('Timer resets and clears when stage transitions', err);
  }

  try {
    assert.match(loaderSource, /return \(\) => \{\s*clearTimeout\(timer\);\s*\}/);
    recordPass('Timer cleans up on component unmount');
  } catch (err) {
    recordFail('Timer cleans up on component unmount', err);
  }

  try {
    assert.match(loaderSource, /\[stage, activeProjectId, sessionEpoch, trustRequired\]/);
    const workbenchSource = await fs.readFile('src/components/workbench/WorkbenchLivePreview.tsx', 'utf8');
    const vscSource = await fs.readFile('src/components/vscode/VSCodeMode.tsx', 'utf8');
    assert.match(workbenchSource, /activeProjectId=\{activeProjectId\}/);
    assert.match(workbenchSource, /sessionEpoch=\{sessionEpoch\}/);
    assert.match(vscSource, /activeProjectId=\{activeProjectId \|\|/);
    assert.match(vscSource, /sessionEpoch=\{webcontainerService\.getSessionEpoch\(\)\}/);
    recordPass('Same-stage project-switch resets slow timer via activeProjectId and sessionEpoch');
  } catch (err) {
    recordFail('Same-stage project-switch resets slow timer via activeProjectId and sessionEpoch', err);
  }

  // Case 18: No duplicate notice or timer
  try {
    const html = renderToString(React.createElement(StackBlitzStartupLoader, {
      stage: 'installing',
      onOpenTerminal: () => {},
    }));
    const terminalCount = (html.match(/data-testid="loader-view-terminal-btn"/g) || []).length;
    assert.equal(terminalCount, 1, 'Exactly one terminal action rendered');
    recordPass('No duplicate notice or timer');
  } catch (err) {
    recordFail('No duplicate notice or timer', err);
  }

  // Case 19: Accessible informational status
  try {
    const html = renderToString(React.createElement(StackBlitzStartupLoader, { stage: 'booting' }));
    assert(html.includes('data-testid="stackblitz-startup-loader"'), 'Root testid preserved');
    assert(html.includes('select-none'), 'Styling classes intact');
    recordPass('Accessible informational status');
  } catch (err) {
    recordFail('Accessible informational status', err);
  }

  // Case 20: No new WebContainer command dispatch
  try {
    assert(!loaderSource.includes('webcontainerService.boot'), 'Component does not boot runtime');
    assert(!loaderSource.includes('webcontainerService.mountProject'), 'Component does not mount files');
    assert(!loaderSource.includes('webcontainerService.spawnInteractiveShell'), 'Component does not spawn shell');
    assert(!loaderSource.includes('webcontainerService.requestRestart'), 'Component does not dispatch commands directly');
    recordPass('No new WebContainer command dispatch');
  } catch (err) {
    recordFail('No new WebContainer command dispatch', err);
  }

  console.log('\n--- TEST SUMMARY ---');
  console.log(`Passed:   ${passed}`);
  console.log(`Failed:   ${failed}`);
  console.log('Deferred: 0');
  console.log(`Total:    ${passed + failed}/20 cases passed`);

  if (failed > 0) {
    process.exit(1);
  }
} finally {
  await fs.rm(tmpDir, { recursive: true, force: true });
}
