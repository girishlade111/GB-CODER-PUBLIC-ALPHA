import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const OUT_DIR = 'GB_Coder_Complete_Feature_Audit/evidence/runtime-outputs';
mkdirSync(OUT_DIR, { recursive: true });

const JOBS = [
  { id: 'micropython', args: ['scripts/mr10-browser-smoke.mjs', '--engine=micropython'], timeoutMs: 120000 },
  { id: 'quickjs', args: ['scripts/mr10-browser-smoke.mjs', '--engine=quickjs'], timeoutMs: 120000 },
  { id: 'wasmoon', args: ['scripts/mr10-browser-smoke.mjs', '--engine=wasmoon'], timeoutMs: 120000 },
  { id: 'fengari', args: ['scripts/mr10-browser-smoke.mjs', '--engine=fengari'], timeoutMs: 120000 },
  { id: 'webr', args: ['scripts/mr10-browser-smoke.mjs', '--engine=webr'], timeoutMs: 240000 },
  { id: 'swi-prolog', args: ['scripts/mr10-browser-smoke.mjs', '--engine=swi-prolog'], timeoutMs: 180000 },
  { id: 'pglite', args: ['scripts/mr11-browser-db-smoke.mjs', '--engine=pglite'], timeoutMs: 180000 },
  { id: 'duckdb', args: ['scripts/mr11-browser-db-smoke.mjs', '--engine=duckdb'], timeoutMs: 240000 },
  { id: 'orms', args: ['scripts/mr11-browser-db-smoke.mjs', '--engine=orms'], timeoutMs: 180000 },
  { id: 'wabt', args: ['scripts/mr12-browser-compiler-smoke.mjs', '--toolchain=wabt'], timeoutMs: 120000 },
  { id: 'clang', args: ['scripts/mr12-browser-compiler-smoke.mjs', '--toolchain=clang'], timeoutMs: 240000 },
];

function runJob(job) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const child = spawn(process.execPath, job.args, {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CI: '1' },
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        } else {
          child.kill('SIGKILL');
        }
      } catch {}
    }, job.timeoutMs);
    child.stdout.on('data', (d) => { if (stdout.length < 50000) stdout += d.toString(); });
    child.stderr.on('data', (d) => { if (stderr.length < 30000) stderr += d.toString(); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const durationMs = Date.now() - t0;
      const logFile = join(OUT_DIR, `${job.id}.log`);
      writeFileSync(logFile, `CMD=node ${job.args.join(' ')}\nEXIT=${code} TIMEOUT=${timedOut} DURATION_MS=${durationMs}\n---STDOUT---\n${stdout}\n---STDERR---\n${stderr}`);
      resolve({
        id: job.id,
        cmd: `node ${job.args.join(' ')}`,
        status: timedOut ? 'TIMEOUT' : code === 0 ? 'PASS' : 'FAIL',
        exitCode: code,
        timedOut,
        durationMs,
        logFile,
        tail: (stdout + '\n' + stderr).trim().split(/\r?\n/).slice(-8).join('\n'),
      });
    });
  });
}

const results = [];
for (const job of JOBS) {
  const res = await runJob(job);
  results.push(res);
  console.log(`[${res.status}] ${res.id} (${res.durationMs}ms, exit=${res.exitCode})`);
}
const summary = {
  timestamp: new Date().toISOString(),
  total: results.length,
  passed: results.filter((r) => r.status === 'PASS').length,
  failed: results.filter((r) => r.status === 'FAIL').length,
  timeout: results.filter((r) => r.status === 'TIMEOUT').length,
  results,
};
writeFileSync(join(OUT_DIR, 'remaining-runtimes-summary.json'), JSON.stringify(summary, null, 2));
console.log(`\nREMAINING RUNTIMES SUMMARY: total=${summary.total} passed=${summary.passed} failed=${summary.failed} timeout=${summary.timeout}`);
