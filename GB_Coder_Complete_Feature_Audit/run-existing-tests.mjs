import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const OUT_DIR = 'GB_Coder_Complete_Feature_Audit/evidence/test-results';
mkdirSync(OUT_DIR, { recursive: true });

const SUITE = process.argv[2] || 'unit';

const UNIT_SCRIPTS = [
  'scripts/audit-run-tests.mjs',
  'scripts/audit-api-byok-security.mjs',
  'scripts/audit-sandbox-command-security.mjs',
  'scripts/audit-package-manager-args.mjs',
  'scripts/audit-autosave-concurrency.mjs',
  'scripts/audit-headers.mjs',
  'scripts/audit-pwa-migration.mjs',
  'scripts/audit-build-output.mjs',
  'scripts/audit-integration.mjs',
  'scripts/audit-routes.mjs',
  'scripts/verify-import-chunk-recovery.mjs',
  'scripts/backup-restore-tests.mjs',
  'scripts/editor-persistence-tests.mjs',
  'scripts/workspace-reliability-tests.mjs',
  'scripts/workspace-coordination-tests.mjs',
  'scripts/project-file-integrity-tests.mjs',
  'scripts/framework-detection-template-tests.mjs',
  'scripts/nextjs-runtime-tests.mjs',
  'scripts/astro-angular-runtime-tests.mjs',
  'scripts/webcontainer-regression-tests.mjs',
  'scripts/webcontainer-lifecycle-hardening-tests.mjs',
  'scripts/webcontainer-terminal-package-hardening-tests.mjs',
  'scripts/runtime-status-tests.mjs',
  'scripts/reload-recovery-tests.mjs',
  'scripts/preview-refresh-tests.mjs',
  'scripts/open-in-new-tab-tests.mjs',
  'scripts/coep-resource-tests.mjs',
  'scripts/local-git-tests.mjs',
  'scripts/git-remote-tests.mjs',
  'scripts/phase07-collections-tests.mjs',
  'scripts/phase08-runtime-stabilization-tests.mjs',
  'scripts/phase09-public-github-import-tests.mjs',
  'scripts/phase10-direct-github-routes-tests.mjs',
  'scripts/phase11-authenticated-github-tests.mjs',
  'scripts/phase12-unified-template-registry-tests.mjs',
  'scripts/phase13-external-templates-tests.mjs',
  'scripts/phase14-backend-templates-tests.mjs',
  'scripts/phase15-fullstack-templates-tests.mjs',
  'scripts/phase16-docs-blogs-slides-tests.mjs',
  'scripts/phase17-creative-templates-tests.mjs',
  'scripts/phase18-mobile-vr-tests.mjs',
  'scripts/phase19-native-languages-tests.mjs',
  'scripts/phase20-stabilization-tests.mjs',
  'scripts/phase21-security-perf-tests.mjs',
  'scripts/phase22-release-verification-tests.mjs',
  'scripts/phase1h-security-acceptance-tests.mjs',
  'scripts/phase1h1-security-tests.mjs',
  'scripts/phase5-auth-unit-tests.mjs',
  'scripts/phase5-security-hardening-tests.mjs',
  'scripts/auth-tests.mjs',
  'scripts/verify-byok-provider-system.mjs',
  'scripts/verify-byok-security-gate.mjs',
  'scripts/verify-phase2-workbench.mjs',
  'scripts/verify-phase3a-assist.mjs',
  'scripts/verify-phase3b-tools.mjs',
  'scripts/verify-phase3c-agent.mjs',
  'scripts/mr00-browser-only-execution-tests.mjs',
  'scripts/mr01-runtime-registry-tests.mjs',
  'scripts/mr02-workspace-scanner-tests.mjs',
  'scripts/mr03-runtime-resolver-tests.mjs',
  'scripts/mr04-runtime-supervisor-tests.mjs',
  'scripts/mr05-shared-fs-concurrency-tests.mjs',
  'scripts/mr06-runtime-manager-tests.mjs',
  'scripts/mr07-js-ts-ecosystem-tests.mjs',
  'scripts/mr08-python-ecosystem-tests.mjs',
  'scripts/mr09-php-wp-ruby-tests.mjs',
  'scripts/mr10-engines-tests.mjs',
  'scripts/mr11-database-tests.mjs',
  'scripts/mr12-compiler-tests.mjs',
  'scripts/mr13-orchestration-tests.mjs',
  'scripts/mr14-certification-tests.mjs',
  'scripts/fx02-dotnet-wasm-tests.mjs',
  'scripts/fx03-tests.mjs',
  'scripts/fx04-tests.mjs',
  'scripts/fx05-tests.mjs',
  'scripts/fx06-tests.mjs',
];

const E2E_SCRIPTS = [
  'scripts/monaco-worker-tests.mjs',
  'scripts/e2e-stale-chunk-recovery.mjs',
  'scripts/e2e-import-trust-gating.mjs',
  'scripts/e2e-empty-repo-import.mjs',
  'scripts/e2e-editor-persistence.mjs',
  'scripts/e2e-backup-restore.mjs',
  'scripts/e2e-workspace-reliability.mjs',
  'scripts/e2e-workspace-app.mjs',
  'scripts/e2e-phase2-workbench.mjs',
  'scripts/e2e-phase08-webcontainer-smoke.mjs',
  'scripts/mr05-browser-concurrency-smoke.mjs',
  'scripts/mr06-browser-ide-smoke.mjs',
  'scripts/mr08-browser-python-smoke.mjs',
  'scripts/mr09-browser-php-wp-ruby-smoke.mjs',
  'scripts/mr10-browser-smoke.mjs',
  'scripts/mr11-browser-db-smoke.mjs',
  'scripts/mr12-browser-compiler-smoke.mjs',
  'scripts/mr13-browser-orchestration-smoke.mjs',
  'scripts/mr15-cross-browser-smoke.mjs',
  'scripts/fx02-dotnet-browser-smoke.mjs',
  'scripts/fx03-browser-smoke.mjs',
  'scripts/fx04-browser-smoke.mjs',
  'scripts/fx05-browser-smoke.mjs',
];

const list = SUITE === 'e2e' ? E2E_SCRIPTS : UNIT_SCRIPTS;
const timeoutMs = SUITE === 'e2e' ? 240000 : 60000;

function runOne(script) {
  return new Promise((resolve) => {
    if (!existsSync(script)) {
      resolve({ script, status: 'MISSING', exitCode: null, durationMs: 0, tail: 'File not found' });
      return;
    }
    const start = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const child = spawn(process.execPath, [script], {
      cwd: process.cwd(),
      env: { ...process.env, CI: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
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
    }, timeoutMs);
    child.stdout.on('data', (d) => { if (stdout.length < 50000) stdout += d.toString(); });
    child.stderr.on('data', (d) => { if (stderr.length < 30000) stderr += d.toString(); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const durationMs = Date.now() - start;
      const logFile = join(OUT_DIR, `run-${SUITE}-${script.replace(/[^a-zA-Z0-9_-]/g, '_')}.log`);
      writeFileSync(logFile, `EXIT=${code} TIMEOUT=${timedOut} DURATION_MS=${durationMs}\n---STDOUT---\n${stdout}\n---STDERR---\n${stderr}`);
      const combined = (stdout + '\n' + stderr).trim();
      const tail = combined.split(/\r?\n/).slice(-12).join('\n');
      resolve({
        script,
        status: timedOut ? 'TIMEOUT' : code === 0 ? 'PASS' : 'FAIL',
        exitCode: code,
        timedOut,
        durationMs,
        logFile,
        tail,
      });
    });
  });
}

const results = [];
for (const script of list) {
  const res = await runOne(script);
  results.push(res);
  console.log(`[${res.status}] ${res.script} (${res.durationMs}ms, exit=${res.exitCode})`);
}

const summary = {
  suite: SUITE,
  timestamp: new Date().toISOString(),
  total: results.length,
  passed: results.filter((r) => r.status === 'PASS').length,
  failed: results.filter((r) => r.status === 'FAIL').length,
  timeout: results.filter((r) => r.status === 'TIMEOUT').length,
  missing: results.filter((r) => r.status === 'MISSING').length,
  results,
};
writeFileSync(join(OUT_DIR, `existing-${SUITE}-summary.json`), JSON.stringify(summary, null, 2));
console.log(`\nSUMMARY (${SUITE}): total=${summary.total} passed=${summary.passed} failed=${summary.failed} timeout=${summary.timeout} missing=${summary.missing}`);
