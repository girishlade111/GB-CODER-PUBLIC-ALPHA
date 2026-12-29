/**
 * BUG-006 Regression Suite — WASI ExperimentalWarning Presentation Deduplication
 * & Terminal Session outputEpoch Lifecycle.
 *
 * Run with: node --test scripts/bug006-wasi-dedup-tests.mjs
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const outdir = mkdtempSync(join(tmpdir(), 'gb-bug006-'));

await build({
  stdin: {
    contents: `
      export * from './src/services/webcontainer/wasiWarningDeduplicator.ts';
      export * from './src/services/webcontainer/terminalSessionManager.ts';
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

const { WasiWarningDeduplicator, TerminalSessionManager } = await import(
  pathToFileURL(join(outdir, 'bundle.mjs')).href
);

after(() => rmSync(outdir, { recursive: true, force: true }));

const WASI_LINE = (pid = 14) =>
  `(node:${pid}) ExperimentalWarning: WASI is an experimental feature and might change at any time`;
const TRACE_HINT =
  '(Use `node --trace-warnings ...` to show where the warning was created)';
const WASI_PAIR = (pid = 14, eol = '\r\n') =>
  `${WASI_LINE(pid)}${eol}${TRACE_HINT}${eol}`;

// eslint-disable-next-line no-control-regex
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');

function makeMockContainer() {
  return {
    spawn: async () => ({
      input: {
        getWriter: () => ({
          write: async () => {},
          releaseLock: () => {},
        }),
      },
      output: new ReadableStream({ start() {} }),
      exit: new Promise(() => {}),
      resize() {},
      kill() {},
    }),
  };
}

describe('BUG-006 — WASI ExperimentalWarning deduplication & terminal lifecycle', () => {
  test('1. Single WASI warning and paired trace hint remain visible verbatim', () => {
    const dedup = new WasiWarningDeduplicator();
    const out = dedup.push(WASI_PAIR(14)) + dedup.flush();
    assert.equal(out, WASI_PAIR(14));
    assert.deepEqual(dedup.getStats(), { total: 1, collapsed: 0, byPid: { '14': 1 } });
  });

  test('2. Repeated identical WASI warnings aggregate into one visible warning and count summary', () => {
    const events = [];
    const dedup = new WasiWarningDeduplicator({
      onStatsChange: (s) => events.push({ total: s.total, collapsed: s.collapsed }),
    });
    let out = '';
    for (let i = 0; i < 4; i++) out += dedup.push(WASI_PAIR(14));
    out += dedup.push('VITE v8.3.1 ready in 18702 ms\r\n');
    out += dedup.flush();

    const clean = stripAnsi(out);
    assert.equal((clean.match(/ExperimentalWarning:\s*WASI is an experimental feature/g) || []).length, 1);
    assert.equal((clean.match(/--trace-warnings/g) || []).length, 1);
    assert.match(clean, /\[\.\.\. repeated 3 more times \(4 total\): \(node:14\) ExperimentalWarning: WASI\]/);
    assert.ok(clean.includes('VITE v8.3.1 ready in 18702 ms\r\n'));
    assert.deepEqual(dedup.getStats(), { total: 4, collapsed: 3, byPid: { '14': 4 } });
    assert.deepEqual(events[events.length - 1], { total: 4, collapsed: 3 });

    // Raw mode passes all warnings through while keeping exact total count
    const rawDedup = new WasiWarningDeduplicator({ enabled: false });
    const rawOut =
      rawDedup.push(WASI_PAIR(14) + WASI_PAIR(14) + WASI_PAIR(14)) + rawDedup.flush();
    assert.equal(rawOut, WASI_PAIR(14).repeat(3));
    assert.deepEqual(rawDedup.getStats(), { total: 3, collapsed: 0, byPid: { '14': 3 } });
  });

  test('3. Different warning types and different PIDs remain visible', () => {
    const dedup = new WasiWarningDeduplicator();
    const fetchWarn =
      '(node:14) ExperimentalWarning: Fetch is an experimental feature and might change at any time\r\n';
    const depWarn = '(node:14) [DEP0040] DeprecationWarning: punycode is deprecated\r\n';
    const viteWarn = '(!) VITE_CONFIG_NATIVE_IGNORE_WARNING\r\n';

    const input =
      WASI_PAIR(14) +
      WASI_PAIR(14) +
      fetchWarn +
      WASI_PAIR(15) +
      WASI_PAIR(15) +
      depWarn +
      viteWarn;
    const clean = stripAnsi(dedup.push(input) + dedup.flush());

    assert.ok(clean.includes(fetchWarn));
    assert.ok(clean.includes(depWarn));
    assert.ok(clean.includes(viteWarn));
    assert.equal((clean.match(/\(node:14\) ExperimentalWarning: WASI is an experimental/g) || []).length, 1);
    assert.equal((clean.match(/\(node:15\) ExperimentalWarning: WASI is an experimental/g) || []).length, 1);
    assert.match(clean, /repeated 1 more time \(2 total\): \(node:14\)/);
    assert.match(clean, /repeated 1 more time \(2 total\): \(node:15\)/);
    assert.deepEqual(dedup.getStats(), { total: 4, collapsed: 2, byPid: { '14': 2, '15': 2 } });
  });

  test('4. Errors immediately before, between, and after WASI warnings remain intact and ordered', () => {
    const dedup = new WasiWarningDeduplicator();
    const err1 = 'ERROR_BEFORE: ENOENT missing file\r\n';
    const err2 = 'ERROR_BETWEEN: TypeError: boom\r\n    at foo (src/a.js:1:1)\r\n';
    const err3 = 'ERROR_AFTER: Process exited with code 1\r\n';

    const input =
      err1 +
      WASI_PAIR(14) +
      WASI_PAIR(14) +
      WASI_PAIR(14) +
      err2 +
      WASI_PAIR(14) +
      WASI_PAIR(14) +
      err3;
    const clean = stripAnsi(dedup.push(input) + dedup.flush());

    const i1 = clean.indexOf('ERROR_BEFORE: ENOENT missing file');
    const i2 = clean.indexOf('ERROR_BETWEEN: TypeError: boom');
    const iStack = clean.indexOf('at foo (src/a.js:1:1)');
    const i3 = clean.indexOf('ERROR_AFTER: Process exited with code 1');
    const iSum1 = clean.indexOf('repeated 2 more times (3 total)');
    const iSum2 = clean.indexOf('repeated 1 more time (2 total)');

    assert.ok(i1 >= 0 && iSum1 > i1 && i2 > iSum1 && iStack > i2 && iSum2 > iStack && i3 > iSum2);
  });

  test('5. Handles fragmented byte-by-byte chunks, CRLF/LF, and ANSI-colored warnings', () => {
    const dedup = new WasiWarningDeduplicator();
    const ansiWasi = `\x1b[33m${WASI_LINE(14)}\x1b[39m\r\n\x1b[90m${TRACE_HINT}\x1b[39m\r\n`;
    const stream = ansiWasi + ansiWasi + WASI_PAIR(14, '\n') + 'DONE\r\n';

    // Feed character by character to stress every possible chunk split (mid-ANSI, mid-PID, mid-CRLF)
    let out = '';
    for (const ch of stream) {
      out += dedup.push(ch);
    }
    out += dedup.flush();

    const clean = stripAnsi(out);
    assert.equal((clean.match(/ExperimentalWarning:\s*WASI is an experimental feature/g) || []).length, 1);
    assert.ok(out.includes('\x1b[33m(node:14)')); // First warning preserves ANSI color verbatim
    assert.match(clean, /repeated 2 more times \(3 total\): \(node:14\)/);
    assert.ok(clean.endsWith('DONE\r\n'));
    assert.deepEqual(dedup.getStats(), { total: 3, collapsed: 2, byPid: { '14': 3 } });
  });

  test('6. Multiple terminal sessions aggregate independently and replayBuffer=false avoids duplicate delivery', async () => {
    const dedupA = new WasiWarningDeduplicator();
    const dedupB = new WasiWarningDeduplicator();
    const outA = dedupA.push(WASI_PAIR(14) + WASI_PAIR(14)) + dedupA.flush();
    const outB = dedupB.push(WASI_PAIR(14)) + dedupB.flush();

    assert.equal(dedupA.getStats().total, 2);
    assert.equal(dedupA.getStats().collapsed, 1);
    assert.equal(dedupB.getStats().total, 1);
    assert.equal(dedupB.getStats().collapsed, 0);
    assert.match(stripAnsi(outA), /repeated 1 more time \(2 total\)/);
    assert.equal(outB, WASI_PAIR(14));

    const mgr = new TerminalSessionManager();
    const container = makeMockContainer();
    const s = await mgr.createSession(container, { projectId: 'p-dedup' });
    mgr.pushSystemOutput(s.id, WASI_PAIR(14));
    const received = [];
    const unsub = mgr.subscribeSession(s.id, (c) => received.push(c), false);
    assert.equal(received.length, 0, 'replayBuffer=false must not double-replay existing buffer');
    mgr.pushSystemOutput(s.id, 'LIVE_LINE\r\n');
    assert.deepEqual(received, ['LIVE_LINE\r\n']);
    unsub();
    mgr.teardownAll();
  });

  test('7. Process restart, terminal clear, and disposal reset outputEpoch and dedup state', async () => {
    const mgr = new TerminalSessionManager();
    const container = makeMockContainer();
    const s = await mgr.createSession(container, { projectId: 'p-lifecycle' });
    assert.equal(s.outputEpoch, 0);

    mgr.clearSession(s.id);
    assert.equal(s.outputEpoch, 1);
    assert.equal(s.outputBuffer.length, 0);
    assert.equal(mgr.listSessions('p-lifecycle')[0].outputEpoch, 1);

    await mgr.restartSession(s.id, container);
    assert.equal(s.outputEpoch, 2);
    assert.equal(mgr.listSessions('p-lifecycle')[0].outputEpoch, 2);

    const dedup = new WasiWarningDeduplicator();
    dedup.push(WASI_PAIR(14) + WASI_PAIR(14));
    assert.equal(dedup.getStats().total, 2);
    dedup.reset();
    assert.deepEqual(dedup.getStats(), { total: 0, collapsed: 0, byPid: {} });
    assert.equal(dedup.push(WASI_PAIR(14)), WASI_PAIR(14));

    mgr.closeSession(s.id);
    assert.equal(mgr.getSession(s.id), undefined);
  });

  test('8. Interactive prompts, bare CR overwrites, and cursor ANSI sequences pass through immediately', () => {
    const dedup = new WasiWarningDeduplicator();
    assert.equal(dedup.push('❯ '), '❯ ');
    assert.equal(dedup.push('$ '), '$ ');
    assert.equal(dedup.push('Enter name (y/n): '), 'Enter name (y/n): ');
    assert.equal(dedup.push('Progress 40%\rProgress 80%'), 'Progress 40%\rProgress 80%');
    assert.equal(dedup.push('\x1b[2J\x1b[H'), '\x1b[2J\x1b[H');

    // Pending repeat summary flushes immediately before an interactive prompt without newline
    dedup.push(WASI_PAIR(14) + WASI_PAIR(14));
    const promptOut = dedup.push('❯ ');
    const clean = stripAnsi(promptOut);
    assert.match(clean, /repeated 1 more time \(2 total\)/);
    assert.ok(clean.endsWith('❯ '));
  });

  test('9. High-volume warning bursts stay bounded and emit concise summaries', () => {
    const dedup = new WasiWarningDeduplicator();
    let out = '';
    for (let i = 0; i < 20_000; i++) {
      out += dedup.push(WASI_PAIR(14));
    }
    out += dedup.flush();

    const clean = stripAnsi(out);
    assert.equal((clean.match(/ExperimentalWarning:\s*WASI is an experimental feature/g) || []).length, 1);
    assert.match(clean, /repeated 19999 more times \(20000 total\)/);
    assert.ok(clean.length < 300);

    // Distinct PID burst caps tracked PID map size
    const pidDedup = new WasiWarningDeduplicator();
    for (let pid = 1; pid <= 100; pid++) {
      pidDedup.push(WASI_PAIR(pid));
    }
    const stats = pidDedup.getStats();
    assert.equal(stats.total, 100);
    assert.ok(Object.keys(stats.byPid).length <= 33, `Expected bounded PID map, got ${Object.keys(stats.byPid).length}`);
    assert.equal(stats.byPid.other, 68);
  });
});
