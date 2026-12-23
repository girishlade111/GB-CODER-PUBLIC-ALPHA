import { readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';

const OUT = 'GB_Coder_Complete_Feature_Audit/evidence/test-results/static-security-scan.json';
const CODE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.astro']);
const IGNORE_DIRS = new Set(['node_modules', 'dist', 'dist-staging', '.astro', '.git', '.vercel', 'GB_Coder_Complete_Feature_Audit', 'reports', 'diagnostics']);

function walk(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (CODE_EXTS.has(extname(entry.name))) acc.push(full);
  }
  return acc;
}

const PATTERNS = [
  { id: 'dangerouslySetInnerHTML', severity: 'review', re: /dangerouslySetInnerHTML/g },
  { id: 'innerHTML', severity: 'review', re: /\.innerHTML\s*=/g },
  { id: 'documentWrite', severity: 'review', re: /document\.write\s*\(/g },
  { id: 'directEval', severity: 'review', re: /\beval\s*\(/g },
  { id: 'newFunction', severity: 'review', re: /\bnew\s+Function\s*\(/g },
  { id: 'postMessageWildcard', severity: 'review', re: /\.postMessage\s*\([^)]*['"]\*['"]\s*\)/g },
  { id: 'sandboxScriptsSameOrigin', severity: 'high-check', re: /sandbox\s*=\s*["'`][^"'`]*allow-scripts[^"'`]*allow-same-origin|allow-same-origin[^"'`]*allow-scripts/g },
  { id: 'targetBlankNoRel', severity: 'low-check', re: /target=["']_blank["'](?![^>]*rel=)/g },
  { id: 'hardcodedKeyPrefix', severity: 'critical-check', re: /(?:AIza[0-9A-Za-z\-_]{35}|sk-[a-zA-Z0-9]{20,}|ghp_[a-zA-Z0-9]{30,}|xoxb-[0-9A-Za-z\-]+)/g },
  { id: 'httpInsecureUrl', severity: 'low-check', re: /http:\/\/(?!localhost|127\.0\.0\.1|0\.0\.0\.0|www\.w3\.org|schemas\.|example\.com|your-)/g },
  { id: 'remoteExecRef', severity: 'review', re: /e2b\.dev|\/api\/sandbox|judge0|piston|wandbox|jdoodle/gi },
  { id: 'deprecatedModelRef', severity: 'info', re: /gemini-1\.5|gemini-pro(?!-)/gi },
  { id: 'todoPlaceholder', severity: 'info', re: /\b(?:TODO|FIXME|HACK|XXX|PLACEHOLDER)\b/g },
];

const roots = ['src', 'api', 'server', 'apps/marketing/src', 'standalone/static-editor/src', 'supabase/functions'];
const findings = {};
const fileCounts = {};
let totalFiles = 0;

for (const r of roots) {
  const files = walk(r);
  fileCounts[r] = files.length;
  totalFiles += files.length;
  for (const file of files) {
    if (statSync(file).size > 2 * 1024 * 1024) continue;
    const text = readFileSync(file, 'utf8');
    const lines = text.split(/\r?\n/);
    for (const p of PATTERNS) {
      let count = 0;
      const samples = [];
      for (let i = 0; i < lines.length; i++) {
        p.re.lastIndex = 0;
        if (p.re.test(lines[i])) {
          count += 1;
          if (samples.length < 3) {
            samples.push({ line: i + 1, text: lines[i].trim().slice(0, 180) });
          }
        }
      }
      if (count > 0) {
        if (!findings[p.id]) findings[p.id] = { severity: p.severity, totalHits: 0, files: [] };
        findings[p.id].totalHits += count;
        findings[p.id].files.push({ file: file.replace(/\\/g, '/'), count, samples });
      }
    }
  }
}

// Check secret leakage in built dist/
const distSecretMatches = [];
const distFiles = walk('dist');
const SECRET_RE = /(?:AIza[0-9A-Za-z\-_]{35}|sk-[a-zA-Z0-9]{32,}|ghp_[a-zA-Z0-9]{36}|13pMPcBJ0)/g;
for (const file of distFiles) {
  if (statSync(file).size > 10 * 1024 * 1024) continue;
  const text = readFileSync(file, 'utf8');
  const m = text.match(SECRET_RE);
  if (m) distSecretMatches.push({ file: file.replace(/\\/g, '/'), count: m.length });
}

// Check server/ usage from main app
const serverRefsInSrc = [];
for (const file of walk('src')) {
  const text = readFileSync(file, 'utf8');
  if (/localhost:3001|ws:\/\/localhost|\/terminal\b/.test(text)) {
    const lines = text.split(/\r?\n/);
    lines.forEach((l, i) => {
      if (/localhost:3001|ws:\/\/localhost/.test(l)) {
        serverRefsInSrc.push({ file: file.replace(/\\/g, '/'), line: i + 1, text: l.trim().slice(0, 160) });
      }
    });
  }
}

const report = {
  timestamp: new Date().toISOString(),
  totalFilesScanned: totalFiles,
  fileCounts,
  distFilesScanned: distFiles.length,
  distSecretMatches,
  serverRefsInSrc,
  summary: Object.fromEntries(Object.entries(findings).map(([k, v]) => [k, { severity: v.severity, totalHits: v.totalHits, fileCount: v.files.length }])),
  findings,
};
writeFileSync(OUT, JSON.stringify(report, null, 2));
console.log('Scanned', totalFiles, 'source files and', distFiles.length, 'dist files');
console.log('distSecretMatches:', distSecretMatches.length);
console.log('serverRefsInSrc:', serverRefsInSrc.length);
console.log('SUMMARY:', JSON.stringify(report.summary, null, 2));
