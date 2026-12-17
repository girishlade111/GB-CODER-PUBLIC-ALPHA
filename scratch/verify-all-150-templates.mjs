import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import JSZip from 'jszip';

const tempDir = join(tmpdir(), `gb-p22-tpl-${Date.now()}`);
mkdirSync(tempDir, { recursive: true });

function bundleTs(entryPath, outName) {
  const outfile = join(tempDir, outName);
  buildSync({
    entryPoints: [entryPath],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    banner: {
      js: `
        const __g = globalThis;
        if (!__g.window) __g.window = __g;
        if (!__g.location) __g.location = { origin: 'http://localhost:4173', hostname: 'localhost' };
        if (!__g.document) __g.document = { baseURI: 'http://localhost:4173/app/' };
      `,
    },
  });
  return import(`file://${outfile.replace(/\\/g, '/')}`);
}

const registryMod = await bundleTs('src/services/templates/unifiedTemplateRegistry.ts', 'registry.mjs');
const pinnedMod = await bundleTs('src/services/templates/pinnedRemoteManifest.ts', 'pinned.mjs');
const detectMod = await bundleTs('src/services/import/projectDetection.ts', 'detect.mjs');

const templatesRepoDir = join(process.cwd(), '..', 'GB-CODER-TEMPLATES');
const catalogJson = JSON.parse(readFileSync(join(templatesRepoDir, 'dist', 'catalog.json'), 'utf8'));
const pinnedManifestJson = JSON.parse(readFileSync(join(templatesRepoDir, 'dist', 'pinned-manifest.json'), 'utf8'));

const allActive = registryMod.listUnifiedTemplates({ includePlanned: true, includeLegacy: true });
const stats = registryMod.unifiedTemplateRegistry.getStats();
const planned = allActive.filter((t) => t.verificationStatus === 'planned');
const bundledStarters = allActive.filter((t) => t.kind === 'starter' && t.source !== 'remote');
const externalStarters = allActive.filter((t) => t.kind === 'starter' && t.source === 'remote');
const websites = allActive.filter((t) => t.kind === 'website');

console.log(JSON.stringify({
  stats,
  totalActive: allActive.length,
  planned: planned.length,
  bundledStarters: bundledStarters.length,
  externalStarters: externalStarters.length,
  websites: websites.length,
  catalogJsonCount: catalogJson.templates.length,
  pinnedRemoteCount: pinnedMod.PINNED_REMOTE_TEMPLATES.length,
}, null, 2));

assert.equal(planned.length, 0, 'Expected 0 planned entries');
assert.equal(bundledStarters.length, 8, 'Expected 8 bundled starters');
assert.equal(websites.length, 64, 'Expected 64 website templates');
assert.equal(externalStarters.length, 78, 'Expected 78 external starters');
assert.equal(allActive.length, 150, 'Expected 150 unique active entries');

const validation = registryMod.validateTemplateRegistry(allActive);
assert.equal(validation.valid, true, `Registry validation issues: ${JSON.stringify(validation.issues)}`);

// 1. Verify 8 bundled starters + 64 websites payload generation and workspace creation
const bundledIssues = [];
for (const entry of [...bundledStarters, ...websites]) {
  try {
    const fileMap = await registryMod.unifiedTemplateRegistry.generateFiles(entry.id);
    const paths = Object.keys(fileMap);
    if (paths.length === 0) {
      if (entry.startupConfig?.executionKind !== 'empty') {
        bundledIssues.push(`${entry.id}: returned 0 files`);
      }
      continue;
    }
    for (const p of paths) {
      const check = registryMod.validateTemplatePath(p);
      if (!check.valid) bundledIssues.push(`${entry.id}: invalid path ${p}: ${check.reason}`);
    }
    if (entry.entry && !paths.includes(entry.entry)) {
      bundledIssues.push(`${entry.id}: entry file "${entry.entry}" missing from generated files (${paths.join(',')})`);
    }
    if (entry.startupConfig?.requiresInstall && !paths.includes('package.json')) {
      bundledIssues.push(`${entry.id}: requiresInstall=true but no package.json generated`);
    }
  } catch (err) {
    bundledIssues.push(`${entry.id}: threw ${err.message}`);
  }
}
assert.equal(bundledIssues.length, 0, `Bundled/website issues: ${bundledIssues.join('; ')}`);

// 2. Verify all 78 external templates locally + catalog sync + ZIP integrity + lockfiles + licenses
const catalogById = new Map(catalogJson.templates.map((t) => [t.id, t]));
const pinnedById = new Map(pinnedManifestJson.templates.map((t) => [t.id, t]));
const externalIssues = [];
const missingLockfiles = [];
const remoteChecks = [];
const statusCounts = {};
const categoryCounts = {};
const licenseSummary = {};
const startersByStatus = {};

for (const t of allActive) {
  statusCounts[t.verificationStatus] = (statusCounts[t.verificationStatus] || 0) + 1;
  for (const c of t.categories) {
    categoryCounts[c] = (categoryCounts[c] || 0) + 1;
  }
  if (t.kind === 'starter') {
    startersByStatus[t.verificationStatus] = startersByStatus[t.verificationStatus] || [];
    startersByStatus[t.verificationStatus].push({
      id: t.id,
      source: t.source || 'bundled',
      runtime: t.runtimeType,
      exec: t.startupConfig?.executionKind,
      pm: t.packageManager,
    });
  }
}

for (const ext of externalStarters) {
  const catEntry = catalogById.get(ext.id);
  const pinEntry = pinnedById.get(ext.id);
  if (!catEntry) {
    externalIssues.push(`${ext.id}: missing from GB-CODER-TEMPLATES/dist/catalog.json`);
    continue;
  }
  if (!pinEntry) {
    externalIssues.push(`${ext.id}: missing from GB-CODER-TEMPLATES/dist/pinned-manifest.json`);
    continue;
  }
  const rm = ext.remoteMetadata;
  if (rm.sha256 !== catEntry.sha256 || rm.sha256 !== pinEntry.sha256) {
    externalIssues.push(`${ext.id}: sha256 mismatch app=${rm.sha256} cat=${catEntry.sha256} pin=${pinEntry.sha256}`);
  }
  if (rm.archiveSize !== catEntry.archiveSize || rm.version !== catEntry.version) {
    externalIssues.push(`${ext.id}: size/version mismatch`);
  }
  if (ext.verificationStatus !== catEntry.verificationStatus) {
    externalIssues.push(`${ext.id}: verificationStatus mismatch app=${ext.verificationStatus} cat=${catEntry.verificationStatus}`);
  }
  const localZipPath = join(templatesRepoDir, 'dist', rm.archivePath);
  if (!existsSync(localZipPath)) {
    externalIssues.push(`${ext.id}: missing local dist ZIP at ${localZipPath}`);
    continue;
  }
  const zipBuf = readFileSync(localZipPath);
  const actualSha = createHash('sha256').update(zipBuf).digest('hex');
  if (actualSha !== rm.sha256 || zipBuf.length !== rm.archiveSize) {
    externalIssues.push(`${ext.id}: local ZIP digest/size mismatch`);
  }

  const sourceDir = join(templatesRepoDir, 'templates', catEntry.domain, ext.id);
  if (!existsSync(join(sourceDir, 'template.json'))) externalIssues.push(`${ext.id}: missing template.json`);
  if (!existsSync(join(sourceDir, 'LICENSE'))) externalIssues.push(`${ext.id}: missing LICENSE`);
  if (!existsSync(join(sourceDir, 'README.md'))) externalIssues.push(`${ext.id}: missing README.md`);
  const lic = ext.license || catEntry.license || 'UNKNOWN';
  licenseSummary[lic] = (licenseSummary[lic] || 0) + 1;

  // Extract ZIP and inspect files, lockfiles, package.json, entry, framework detection
  const zip = await JSZip.loadAsync(zipBuf);
  const fileNames = Object.keys(zip.files).filter((k) => !zip.files[k].dir);
  for (const fn of fileNames) {
    const chk = registryMod.validateTemplatePath(fn);
    if (!chk.valid) externalIssues.push(`${ext.id}: unsafe ZIP entry ${fn}`);
  }
  if (ext.entry && !fileNames.includes(ext.entry)) {
    externalIssues.push(`${ext.id}: entry "${ext.entry}" missing inside ZIP`);
  }
  if (ext.startupConfig?.requiresInstall) {
    if (!fileNames.includes('package.json')) {
      externalIssues.push(`${ext.id}: missing package.json inside ZIP`);
    } else {
      const hasLock = fileNames.some((f) => f === 'package-lock.json' || f === 'pnpm-lock.yaml' || f === 'yarn.lock');
      if (!hasLock) {
        missingLockfiles.push(ext.id);
      }
      const pkg = JSON.parse(await zip.files['package.json'].async('string'));
      const declaredDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      if (Object.keys(declaredDeps).length === 0 && ext.verificationStatus !== 'cli-only') {
        externalIssues.push(`${ext.id}: package.json has 0 deps`);
      }
    }
  }

  // Test framework detection on extracted files
  const extractedFiles = await Promise.all(
    fileNames.slice(0, 60).map(async (p) => ({
      path: p,
      content: await zip.files[p].async('string'),
    }))
  );
  const detected = detectMod.detectFramework(extractedFiles);
  if (!detected || !detected.primaryFramework) {
    externalIssues.push(`${ext.id}: detectFramework failed`);
  }

  // Check remote ZIP integrity on raw.githubusercontent.com (in bounded batches of 10)
  remoteChecks.push({ id: ext.id, archivePath: rm.archivePath, expectedSha: rm.sha256, expectedSize: rm.archiveSize });
}

let remoteOk = 0;
const remoteFailures = [];
const baseUrl = `https://raw.githubusercontent.com/${pinnedMod.PINNED_TEMPLATE_REPO}/${pinnedMod.PINNED_TEMPLATE_COMMIT_SHA}/dist`;

for (let i = 0; i < remoteChecks.length; i += 10) {
  const batch = remoteChecks.slice(i, i + 10);
  await Promise.all(batch.map(async (item) => {
    const url = `${baseUrl}/${item.archivePath}`;
    try {
      const res = await fetch(url);
      if (!res.ok) {
        remoteFailures.push(`${item.id}: HTTP ${res.status}`);
        return;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const sha = createHash('sha256').update(buf).digest('hex');
      if (sha !== item.expectedSha || buf.length !== item.expectedSize) {
        remoteFailures.push(`${item.id}: remote sha/size mismatch (${buf.length} vs ${item.expectedSize})`);
        return;
      }
      remoteOk += 1;
    } catch (err) {
      remoteFailures.push(`${item.id}: fetch error ${err.message}`);
    }
  }));
}

console.log('Status counts:', JSON.stringify(statusCounts));
console.log('Category counts:', JSON.stringify(categoryCounts));
console.log('License summary:', JSON.stringify(licenseSummary));
console.log('Missing lockfiles (' + missingLockfiles.length + '):', JSON.stringify(missingLockfiles));
console.log('Starters by verificationStatus:', JSON.stringify(startersByStatus, null, 2));
console.log('External issues:', externalIssues);
console.log(`Remote ZIP integrity: ${remoteOk}/${remoteChecks.length} OK`);
if (remoteFailures.length > 0) console.log('Remote failures:', remoteFailures);

rmSync(tempDir, { recursive: true, force: true });
assert.equal(externalIssues.length, 0, `External template issues: ${externalIssues.join('; ')}`);
assert.equal(remoteFailures.length, 0, `Remote ZIP failures: ${remoteFailures.join('; ')}`);
console.log('ALL 150 TEMPLATES VERIFIED SUCCESSFULLY!');
