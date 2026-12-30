/**
 * Normalized Dependency Snapshot, Diff & Manifest Validation Engine (FEATURE-013).
 *
 * Pure and passive: never executes code, spawns processes, downloads packages,
 * or accesses the network. Keeps dependency installation fingerprints strictly
 * separate from execution-trust configuration hashes.
 */

import type { ProjectFile } from '../../types/files.ts';
import {
  classifyPythonDependency,
  normalizePythonPackageName,
  type PythonPackageStatus,
} from '../nativeRuntime/pythonEcosystem.ts';
import {
  detectProjectCommands,
  type PackageManagerSource,
  type PackageManagerType,
} from '../webcontainer/projectCommandDetection.ts';
import { redactRuntimeSecrets } from './executionPolicy.ts';

export type DependencyEcosystem = 'node' | 'python' | 'other' | 'unsupported';

export type NodeDependencyGroup =
  | 'dependencies'
  | 'devDependencies'
  | 'optionalDependencies'
  | 'peerDependencies'
  | 'peerDependenciesMeta'
  | 'bundledDependencies'
  | 'overrides'
  | 'resolutions'
  | 'workspaces'
  | 'packageManager'
  | 'engines'
  | 'pnpm'
  | 'volta';

export interface DependencyChangeItem {
  name: string;
  group: NodeDependencyGroup | 'python' | 'lockfile';
  kind: 'added' | 'removed' | 'changed';
  previousSpec?: string;
  nextSpec?: string;
  manifestPath?: string;
  externalSource?: boolean;
  pythonStatus?: PythonPackageStatus;
  reason?: string;
}

export interface InstallLifecycleScriptEntry {
  path: string;
  scriptName: string;
  command: string;
}

export interface ExternalDependencySourceEntry {
  name: string;
  spec: string;
  group: string;
  path: string;
}

export interface PythonNormalizedDep {
  name: string;
  normalizedName: string;
  specifier: string;
  sourcePath: string;
  status: PythonPackageStatus;
  lockVersion?: string;
  reason: string;
}

export interface NormalizedDependencySnapshot {
  ecosystem: DependencyEcosystem;
  workspaceRoot: string;
  targetId: string;
  packageManager: PackageManagerType | 'bun' | 'pyodide' | 'none';
  packageManagerSource: PackageManagerSource | 'manifest' | 'none';
  packageManagerVersion: string | null;
  fingerprint: string;
  manifestHash: string;
  lockfileHash: string;
  lockfiles: string[];
  manifestPaths: string[];
  valid: boolean;
  parseError: string | null;
  unsupportedReason: string | null;
  hasConflictingLockfiles: boolean;
  conflicts: string[];
  /** Node normalized sections (empty for non-Node). */
  nodeSections: Partial<Record<NodeDependencyGroup, Record<string, string>>>;
  /** Python normalized packages (empty for non-Python). */
  pythonDeps: Record<string, PythonNormalizedDep>;
  /** Install lifecycle scripts found in package.json files (for trust checks only). */
  lifecycleScripts: InstallLifecycleScriptEntry[];
  /** External dependency sources (git+, http(s)://, file:, link:, portal:, tarball URLs). */
  externalSources: ExternalDependencySourceEntry[];
  /** True if workspace root declares npm/pnpm/yarn workspaces. */
  isWorkspaceRoot: boolean;
  workspaceGlobs: string[];
  /** Optional extra pinned deps supplied on project record. */
  extraDepsHash: string;
}

export interface DependencySnapshotDiff {
  hasMeaningfulChange: boolean;
  manifestChanged: boolean;
  lockfileChanged: boolean;
  lockfileOnlyChange: boolean;
  added: DependencyChangeItem[];
  removed: DependencyChangeItem[];
  changed: DependencyChangeItem[];
  allChanges: DependencyChangeItem[];
  lifecycleScriptsChanged: boolean;
  addedLifecycleScripts: InstallLifecycleScriptEntry[];
  externalSourcesAdded: ExternalDependencySourceEntry[];
  /** True for Python when packages are removed or specs change in-place. */
  requiresRuntimeReinit: boolean;
  parseError: string | null;
}

const IGNORED_PATH_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.output',
  '.cache',
  'coverage',
  '.turbo',
  'vendor',
  '__pycache__',
  '.venv',
  'venv',
  'target',
  'obj',
  '__macosx',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.vite',
  '.svelte-kit',
  '.astro',
  '.quasar',
  '.docusaurus',
  '_site',
  '.slidev',
  '.remotion',
]);

const INSTALL_LIFECYCLE_SCRIPT_NAMES = [
  'preinstall',
  'install',
  'postinstall',
  'prepare',
  'prepack',
  'prepublishOnly',
] as const;

const NODE_LOCKFILE_BASENAMES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'pnpm-lock.yml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
]);

const NODE_WORKSPACE_CONFIG_BASENAMES = new Set([
  'pnpm-workspace.yaml',
  'pnpm-workspace.yml',
  '.npmrc',
  '.yarnrc.yml',
]);

const PYTHON_MANIFEST_RE = /^(?:pyproject\.toml|requirements(?:[-_.a-z0-9]+)?\.txt|pipfile|environment\.ya?ml)$/i;

const OTHER_UNSUPPORTED_MANIFEST_RE =
  /^(?:composer\.json|composer\.lock|gemfile|gemfile\.lock|cargo\.toml|cargo\.lock|go\.mod|go\.sum|pom\.xml|build\.gradle(?:\.kts)?|pubspec\.ya?ml|package\.swift|build\.zig)$/i;

const EXTERNAL_SPEC_RE = /^(?:git\+|git:\/\/|github:|gitlab:|bitbucket:|https?:\/\/|file:|link:|portal:|ssh:\/\/)/i;

export function normalizeWorkspacePath(rawPath: string): string {
  return (rawPath || '')
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '')
    .replace(/\/+/g, '/');
}

export function isIgnoredDependencyPath(rawPath: string): boolean {
  const clean = normalizeWorkspacePath(rawPath);
  if (!clean) return true;
  if (clean.includes('/../') || clean.startsWith('../') || clean.endsWith('~') || clean.endsWith('.swp') || clean.endsWith('.tmp')) {
    return true;
  }
  const parts = clean.split('/');
  for (let i = 0; i < parts.length; i += 1) {
    if (IGNORED_PATH_SEGMENTS.has(parts[i].toLowerCase())) return true;
  }
  const base = parts[parts.length - 1].toLowerCase();
  return base === '.ds_store' || base === 'thumbs.db';
}

export function isDependencyManifestPath(rawPath: string): boolean {
  const clean = normalizeWorkspacePath(rawPath);
  if (isIgnoredDependencyPath(clean)) return false;
  const base = clean.split('/').pop()?.toLowerCase() || '';
  if (base === 'package.json') return true;
  if (NODE_LOCKFILE_BASENAMES.has(base)) return true;
  if (NODE_WORKSPACE_CONFIG_BASENAMES.has(base)) return true;
  if (PYTHON_MANIFEST_RE.test(base)) return true;
  if (OTHER_UNSUPPORTED_MANIFEST_RE.test(base)) return true;
  if (/\.(?:csproj|fsproj|vbproj)$/i.test(base)) return true;
  return false;
}

export function isNodeLockfilePath(rawPath: string): boolean {
  const clean = normalizeWorkspacePath(rawPath);
  if (isIgnoredDependencyPath(clean)) return false;
  const base = clean.split('/').pop()?.toLowerCase() || '';
  return NODE_LOCKFILE_BASENAMES.has(base);
}

export function classifyDependencyManifestEcosystem(rawPath: string): DependencyEcosystem | null {
  const clean = normalizeWorkspacePath(rawPath);
  if (isIgnoredDependencyPath(clean)) return null;
  const base = clean.split('/').pop()?.toLowerCase() || '';
  if (base === 'bun.lock' || base === 'bun.lockb') return 'unsupported';
  if (base === 'package.json' || NODE_LOCKFILE_BASENAMES.has(base) || NODE_WORKSPACE_CONFIG_BASENAMES.has(base)) {
    return 'node';
  }
  if (PYTHON_MANIFEST_RE.test(base)) return 'python';
  if (OTHER_UNSUPPORTED_MANIFEST_RE.test(base) || /\.(?:csproj|fsproj|vbproj)$/i.test(base)) {
    return 'other';
  }
  return null;
}

export function redactDependencyMessage(message: string): string {
  if (!message) return '';
  return redactRuntimeSecrets(message)
    .replace(/https?:\/\/[^/\s:@]+:[^/\s@]+@/gi, 'https://[REDACTED]@')
    .replace(/(?:_authToken|authToken|password|token|secret|api[_-]?key)\s*[:=]\s*['"]?[^\s'"&]+['"]?/gi, '[REDACTED]')
    .slice(0, 600);
}

function stableHash(input: string): string {
  let h1 = 5381;
  let h2 = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 = ((h1 << 5) + h1) ^ c;
    h2 = Math.imul(h2 ^ c, 16777619);
  }
  return `${(h1 >>> 0).toString(16)}-${(h2 >>> 0).toString(16)}-${input.length}`;
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    out[key] = canonicalizeValue((value as Record<string, unknown>)[key]);
  }
  return out;
}

function normalizeTextForHash(text: string): string {
  return (text || '').replace(/\r\n/g, '\n').trim();
}

function flattenToStringMap(val: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!val) return out;
  if (typeof val === 'string') {
    out.__value__ = val.trim();
    return out;
  }
  if (Array.isArray(val)) {
    const items = val
      .map((item) => (typeof item === 'string' ? item.trim() : JSON.stringify(canonicalizeValue(item))))
      .filter(Boolean)
      .sort();
    for (const item of items) {
      out[item] = item;
    }
    return out;
  }
  if (typeof val === 'object') {
    for (const key of Object.keys(val as Record<string, unknown>).sort()) {
      const entry = (val as Record<string, unknown>)[key];
      if (entry === undefined) continue;
      out[key] = typeof entry === 'string' ? entry.trim() : JSON.stringify(canonicalizeValue(entry));
    }
  }
  return out;
}

function normalizeLockfileContent(cleanPath: string, content: string): string {
  const base = cleanPath.split('/').pop()?.toLowerCase() || '';
  const text = normalizeTextForHash(content);
  if (!text) return '';
  if (base === 'package-lock.json' || base === 'npm-shrinkwrap.json') {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      // Remove cosmetic root metadata while preserving lockfile version, packages, and dependencies
      const relevant: Record<string, unknown> = {};
      if (parsed.lockfileVersion !== undefined) relevant.lockfileVersion = parsed.lockfileVersion;
      if (parsed.requires !== undefined) relevant.requires = parsed.requires;
      if (parsed.packages !== undefined) relevant.packages = parsed.packages;
      if (parsed.dependencies !== undefined) relevant.dependencies = parsed.dependencies;
      return JSON.stringify(canonicalizeValue(relevant));
    } catch {
      return text;
    }
  }
  return text;
}

function dirOf(cleanPath: string): string {
  const idx = cleanPath.lastIndexOf('/');
  return idx === -1 ? '' : cleanPath.slice(0, idx);
}

function extractExternalSources(
  group: string,
  map: Record<string, string>,
  manifestPath: string,
): ExternalDependencySourceEntry[] {
  const found: ExternalDependencySourceEntry[] = [];
  for (const [name, spec] of Object.entries(map)) {
    if (typeof spec === 'string' && EXTERNAL_SPEC_RE.test(spec.trim())) {
      found.push({ name, spec: spec.trim(), group, path: manifestPath });
    }
  }
  return found;
}

function extractLifecycleScriptsFromPkg(
  manifestPath: string,
  pkg: Record<string, unknown>,
): InstallLifecycleScriptEntry[] {
  const scripts = pkg.scripts;
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) return [];
  const entries: InstallLifecycleScriptEntry[] = [];
  for (const hook of INSTALL_LIFECYCLE_SCRIPT_NAMES) {
    const val = (scripts as Record<string, unknown>)[hook];
    if (typeof val === 'string' && val.trim().length > 0) {
      entries.push({ path: manifestPath, scriptName: hook, command: val.trim() });
    }
  }
  return entries;
}

function validateTomlSyntax(content: string): string | null {
  const lines = (content || '').split(/\r?\n/);
  let bracketDepth = 0;
  const seenSections = new Set<string>();
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    // Strip comments outside quotes
    let inSingle = false;
    let inDouble = false;
    let clean = '';
    for (let j = 0; j < raw.length; j += 1) {
      const ch = raw[j];
      const prev = j > 0 ? raw[j - 1] : '';
      if (ch === "'" && !inDouble) {
        inSingle = !inSingle;
      } else if (ch === '"' && !inSingle && prev !== '\\') {
        inDouble = !inDouble;
      } else if (ch === '#' && !inSingle && !inDouble) {
        break;
      }
      clean += ch;
    }
    if (inSingle || inDouble) {
      return `Unclosed string quote in pyproject.toml at line ${i + 1}.`;
    }
    const trimmed = clean.trim();
    if (!trimmed) continue;
    if (bracketDepth === 0 && trimmed.startsWith('[')) {
      if (!/^\[{1,2}[^[\]]+\]{1,2}$/.test(trimmed)) {
        return `Invalid TOML table header in pyproject.toml at line ${i + 1}.`;
      }
      const key = trimmed.replace(/^\[+|\]+$/g, '').trim().toLowerCase();
      if (!trimmed.startsWith('[[') && seenSections.has(key)) {
        return `Duplicate TOML section [${key}] in pyproject.toml at line ${i + 1}.`;
      }
      if (!trimmed.startsWith('[[')) {
        seenSections.add(key);
      }
      continue;
    }
    for (let j = 0; j < trimmed.length; j += 1) {
      const ch = trimmed[j];
      if (ch === '[') bracketDepth += 1;
      else if (ch === ']') bracketDepth -= 1;
      if (bracketDepth < 0) {
        return `Unexpected closing bracket ']' in pyproject.toml at line ${i + 1}.`;
      }
    }
  }
  if (bracketDepth !== 0) {
    return 'Unclosed array bracket "[" in pyproject.toml.';
  }
  return null;
}

export function parsePythonManifestEntries(
  scopedFiles: ProjectFile[],
): {
  deps: Record<string, PythonNormalizedDep>;
  parseError: string | null;
  manifestPaths: string[];
} {
  const deps: Record<string, PythonNormalizedDep> = {};
  const manifestPaths: string[] = [];
  let parseError: string | null = null;

  const record = (rawName: string, specifier: string, sourcePath: string) => {
    const dep = classifyPythonDependency(rawName, specifier, sourcePath);
    if (!dep.normalizedName) return;
    deps[dep.normalizedName] = {
      name: dep.name,
      normalizedName: dep.normalizedName,
      specifier: specifier.trim(),
      sourcePath,
      status: dep.status,
      lockVersion: dep.lockVersion,
      reason: dep.reason,
    };
  };

  for (const file of scopedFiles) {
    const cleanPath = normalizeWorkspacePath(file.path);
    if (isIgnoredDependencyPath(cleanPath)) continue;
    const base = cleanPath.split('/').pop()?.toLowerCase() || '';
    if (!PYTHON_MANIFEST_RE.test(base)) continue;
    manifestPaths.push(cleanPath);
    const content = typeof file.content === 'string' ? file.content : '';

    if (base === 'pyproject.toml') {
      const syntaxErr = validateTomlSyntax(content);
      if (syntaxErr) {
        parseError = syntaxErr;
        continue;
      }
      const lines = content.split(/\r?\n/);
      let section = '';
      let inArray = false;
      for (const rawLine of lines) {
        const line = rawLine.split('#')[0].trim();
        if (!line) continue;
        const secMatch = /^\[([^\]]+)\]$/.exec(line);
        if (secMatch) {
          section = secMatch[1].toLowerCase().trim();
          inArray = false;
          continue;
        }
        if (section === 'project' && /^dependencies\s*=\s*\[/i.test(line)) {
          const inner = /\[([^\]]*)\]/.exec(line);
          if (inner) {
            for (const tok of inner[1].split(',')) {
              const cleaned = tok.trim().replace(/^['"]|['"]$/g, '');
              if (!cleaned) continue;
              const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*(.*)$/.exec(cleaned);
              if (m) record(m[1], m[2].trim(), cleanPath);
            }
          } else {
            inArray = true;
          }
          continue;
        }
        if (inArray) {
          if (line.includes(']')) inArray = false;
          for (const m of line.matchAll(/['"]([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*([^'"]*)['"]/g)) {
            record(m[1], m[2].trim(), cleanPath);
          }
          continue;
        }
        if (section === 'tool.poetry.dependencies' || section.startsWith('project.optional-dependencies')) {
          const kv = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*(.+)$/.exec(line);
          if (kv && kv[1].toLowerCase() !== 'python') {
            record(kv[1], kv[2].trim().replace(/^['"]|['"]$/g, ''), cleanPath);
          }
        }
      }
    } else if (/^requirements(?:[-_.a-z0-9]+)?\.txt$/i.test(base)) {
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i].split('#')[0].trim();
        if (!line || line.startsWith('-')) continue;
        const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*(.*)$/.exec(line);
        if (!m) {
          parseError = `Invalid requirement syntax in ${cleanPath} at line ${i + 1}: "${line.slice(0, 60)}"`;
          continue;
        }
        record(m[1], m[2].trim(), cleanPath);
      }
    }
  }

  return { deps, parseError, manifestPaths: manifestPaths.sort() };
}

function matchWorkspaceGlob(dir: string, glob: string): boolean {
  const cleanGlob = normalizeWorkspacePath(glob).replace(/\/+$/, '');
  const cleanDir = normalizeWorkspacePath(dir).replace(/\/+$/, '');
  if (!cleanGlob || !cleanDir) return false;
  if (cleanGlob === cleanDir) return true;
  if (cleanGlob.endsWith('/*')) {
    const parent = cleanGlob.slice(0, -2);
    if (!cleanDir.startsWith(`${parent}/`)) return false;
    const rest = cleanDir.slice(parent.length + 1);
    return !rest.includes('/');
  }
  if (cleanGlob.endsWith('/**')) {
    const parent = cleanGlob.slice(0, -3);
    return cleanDir.startsWith(`${parent}/`);
  }
  const regexStr = `^${cleanGlob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]+')}$`;
  try {
    return new RegExp(regexStr).test(cleanDir);
  } catch {
    return false;
  }
}

export function extractWorkspaceGlobs(files: ProjectFile[]): string[] {
  const globs = new Set<string>();
  const rootPkg = files.find((f) => normalizeWorkspacePath(f.path).toLowerCase() === 'package.json');
  if (rootPkg?.content) {
    try {
      const parsed = JSON.parse(rootPkg.content) as { workspaces?: unknown };
      if (Array.isArray(parsed.workspaces)) {
        for (const g of parsed.workspaces) {
          if (typeof g === 'string' && g.trim()) globs.add(g.trim());
        }
      } else if (
        parsed.workspaces &&
        typeof parsed.workspaces === 'object' &&
        Array.isArray((parsed.workspaces as { packages?: unknown }).packages)
      ) {
        for (const g of (parsed.workspaces as { packages: unknown[] }).packages) {
          if (typeof g === 'string' && g.trim()) globs.add(g.trim());
        }
      }
    } catch {
      // Ignore malformed root package.json here
    }
  }
  const pnpmWs = files.find((f) => {
    const p = normalizeWorkspacePath(f.path).toLowerCase();
    return p === 'pnpm-workspace.yaml' || p === 'pnpm-workspace.yml';
  });
  if (pnpmWs?.content) {
    for (const line of pnpmWs.content.split(/\r?\n/)) {
      const m = /^\s*-\s*['"]?([^'"#]+?)['"]?\s*$/.exec(line);
      if (m && m[1]) globs.add(m[1].trim());
    }
  }
  return Array.from(globs).sort();
}

/**
 * Resolves the authoritative dependency workspace root for a changed manifest path.
 * Shared root workspaces reconcile at root ('') rather than redundantly inside child dirs.
 */
export function resolveDependencyRootForPath(
  changedPath: string,
  allFiles: ProjectFile[],
): { ecosystem: DependencyEcosystem; workspaceRoot: string } | null {
  const clean = normalizeWorkspacePath(changedPath);
  const ecosystem = classifyDependencyManifestEcosystem(clean);
  if (!ecosystem) return null;

  const dir = dirOf(clean);
  if (ecosystem === 'node' || ecosystem === 'unsupported') {
    const globs = extractWorkspaceGlobs(allFiles);
    if (dir && globs.length > 0 && globs.some((g) => matchWorkspaceGlob(dir, g))) {
      return { ecosystem, workspaceRoot: '' };
    }
    return { ecosystem, workspaceRoot: dir };
  }
  return { ecosystem, workspaceRoot: dir };
}

export function buildNodeDependencySnapshot(options: {
  files: ProjectFile[];
  workspaceRoot: string;
  targetId: string;
  extraDependencies?: Record<string, string>;
}): NormalizedDependencySnapshot {
  const cleanRoot = normalizeWorkspacePath(options.workspaceRoot).replace(/\/+$/, '');
  const prefix = cleanRoot ? `${cleanRoot}/` : '';
  const allClean = (options.files || [])
    .filter((f) => f && f.path && !isIgnoredDependencyPath(f.path))
    .map((f) => ({ ...f, path: normalizeWorkspacePath(f.path) }));

  const scopedFiles: ProjectFile[] = cleanRoot
    ? allClean
        .filter((f) => f.path.startsWith(prefix))
        .map((f) => ({ ...f, path: f.path.slice(prefix.length) }))
    : allClean;

  const cmdInfo = detectProjectCommands(scopedFiles);
  const workspaceGlobs = cleanRoot === '' ? extractWorkspaceGlobs(allClean) : [];
  const isWorkspaceRoot = cleanRoot === '' && (workspaceGlobs.length > 0 || cmdInfo.isWorkspace);

  // Collect package.json files belonging to this workspace root (root + matched workspace members if root)
  const relevantPkgFiles = allClean.filter((f) => {
    const base = f.path.split('/').pop()?.toLowerCase() || '';
    if (base !== 'package.json') return false;
    const pkgDir = dirOf(f.path);
    if (pkgDir === cleanRoot) return true;
    if (isWorkspaceRoot && workspaceGlobs.some((g) => matchWorkspaceGlob(pkgDir, g))) {
      return true;
    }
    return false;
  }).sort((a, b) => a.path.localeCompare(b.path));

  const lockfileEntries: Array<[string, string]> = [];
  const lockfiles: string[] = [];
  for (const f of scopedFiles) {
    const base = f.path.split('/').pop()?.toLowerCase() || '';
    if (!f.path.includes('/') && NODE_LOCKFILE_BASENAMES.has(base)) {
      const fullPath = `${prefix}${f.path}`;
      lockfiles.push(fullPath);
      lockfileEntries.push([fullPath, normalizeLockfileContent(fullPath, f.content || '')]);
    }
  }
  lockfiles.sort();
  lockfileEntries.sort((a, b) => a[0].localeCompare(b[0]));

  const hasBunLock = scopedFiles.some((f) => {
    const base = f.path.split('/').pop()?.toLowerCase() || '';
    return base === 'bun.lock' || base === 'bun.lockb';
  });

  const nodeSections: Partial<Record<NodeDependencyGroup, Record<string, string>>> = {};
  const lifecycleScripts: InstallLifecycleScriptEntry[] = [];
  const externalSources: ExternalDependencySourceEntry[] = [];
  const manifestPaths = relevantPkgFiles.map((f) => f.path);

  let parseError: string | null = null;
  let declaredBun = false;
  let packageManager: PackageManagerType | 'bun' = cmdInfo.packageManager;
  let packageManagerSource: PackageManagerSource = cmdInfo.packageManagerSource;
  let packageManagerVersion: string | null = cmdInfo.packageManagerVersion ?? null;
  const conflicts = [...cmdInfo.conflicts];

  for (const pkgFile of relevantPkgFiles) {
    const raw = typeof pkgFile.content === 'string' ? pkgFile.content : '';
    let parsed: Record<string, unknown>;
    try {
      if (!raw.trim()) {
        throw new Error('Empty package.json');
      }
      const p: unknown = JSON.parse(raw);
      if (!p || typeof p !== 'object' || Array.isArray(p)) {
        throw new Error('package.json root must be a JSON object');
      }
      parsed = p as Record<string, unknown>;
    } catch (err) {
      parseError = `${pkgFile.path}: ${err instanceof Error ? err.message : 'Invalid JSON in package.json'}`;
      continue;
    }

    const pkgKeyPrefix = pkgFile.path === (prefix ? `${prefix}package.json` : 'package.json') ? '' : `${dirOf(pkgFile.path)}::`;

    const addSection = (group: NodeDependencyGroup, val: unknown, checkExternal = false) => {
      const map = flattenToStringMap(val);
      if (Object.keys(map).length === 0) return;
      const bucket = nodeSections[group] ?? {};
      for (const [k, v] of Object.entries(map)) {
        bucket[`${pkgKeyPrefix}${k}`] = v;
      }
      nodeSections[group] = bucket;
      if (checkExternal) {
        externalSources.push(...extractExternalSources(group, map, pkgFile.path));
      }
    };

    addSection('dependencies', parsed.dependencies, true);
    addSection('devDependencies', parsed.devDependencies, true);
    addSection('optionalDependencies', parsed.optionalDependencies, true);
    addSection('peerDependencies', parsed.peerDependencies, false);
    addSection('peerDependenciesMeta', parsed.peerDependenciesMeta, false);
    addSection('bundledDependencies', parsed.bundledDependencies ?? parsed.bundleDependencies, false);
    addSection('overrides', parsed.overrides, true);
    addSection('resolutions', parsed.resolutions, true);
    addSection('workspaces', parsed.workspaces, false);
    addSection('packageManager', parsed.packageManager, false);
    addSection('engines', parsed.engines, false);
    addSection('pnpm', parsed.pnpm, false);
    addSection('volta', parsed.volta, false);

    lifecycleScripts.push(...extractLifecycleScriptsFromPkg(pkgFile.path, parsed));

    if (pkgKeyPrefix === '' && typeof parsed.packageManager === 'string') {
      const trimmed = parsed.packageManager.trim();
      if (/^bun(?:@|$)/i.test(trimmed)) {
        declaredBun = true;
        packageManager = 'bun';
        packageManagerSource = 'packageManager-field';
        packageManagerVersion = trimmed.split('@')[1] || null;
      }
    }
  }

  // Config files affecting installation resolution
  const cfgEntries: Array<[string, string]> = [];
  for (const f of scopedFiles) {
    const base = f.path.split('/').pop()?.toLowerCase() || '';
    if (!f.path.includes('/') && NODE_WORKSPACE_CONFIG_BASENAMES.has(base)) {
      cfgEntries.push([`${prefix}${f.path}`, normalizeTextForHash(f.content || '')]);
    }
  }
  cfgEntries.sort((a, b) => a[0].localeCompare(b[0]));

  const extraEntries =
    cleanRoot === ''
      ? Object.entries(options.extraDependencies || {})
          .filter(([k, v]) => Boolean(k) && typeof v === 'string')
          .sort(([a], [b]) => a.localeCompare(b))
      : [];
  const extraDepsHash = extraEntries.length > 0 ? stableHash(JSON.stringify(extraEntries)) : '';

  const manifestHash = stableHash(
    JSON.stringify([
      canonicalizeValue(nodeSections),
      cfgEntries,
      extraDepsHash,
    ]),
  );
  const lockfileHash = stableHash(JSON.stringify(lockfileEntries));
  const fingerprint = stableHash(JSON.stringify([manifestHash, lockfileHash, packageManager]));

  let unsupportedReason: string | null = null;
  if (declaredBun || (hasBunLock && !lockfiles.some((l) => !l.toLowerCase().includes('bun.lock')))) {
    packageManager = 'bun';
    unsupportedReason = 'Bun runtime is not available inside the browser WebContainer environment. Switch to npm, yarn, or pnpm or run locally.';
  } else if (cmdInfo.compatibilityStatus === 'unsupported_version' && cmdInfo.runtimeWarning) {
    unsupportedReason = cmdInfo.runtimeWarning;
  } else if (cmdInfo.conflicts.some((c) => c.startsWith('Unsupported packageManager'))) {
    unsupportedReason = cmdInfo.conflicts.find((c) => c.startsWith('Unsupported packageManager')) || null;
  }

  return {
    ecosystem: unsupportedReason ? 'unsupported' : 'node',
    workspaceRoot: cleanRoot,
    targetId: options.targetId,
    packageManager,
    packageManagerSource,
    packageManagerVersion,
    fingerprint,
    manifestHash,
    lockfileHash,
    lockfiles,
    manifestPaths,
    valid: parseError === null,
    parseError,
    unsupportedReason,
    hasConflictingLockfiles: cmdInfo.hasConflictingLockfiles,
    conflicts,
    nodeSections,
    pythonDeps: {},
    lifecycleScripts: lifecycleScripts.sort((a, b) => `${a.path}:${a.scriptName}`.localeCompare(`${b.path}:${b.scriptName}`)),
    externalSources: externalSources.sort((a, b) => `${a.path}:${a.group}:${a.name}`.localeCompare(`${b.path}:${b.group}:${b.name}`)),
    isWorkspaceRoot,
    workspaceGlobs,
    extraDepsHash,
  };
}

export function buildPythonDependencySnapshot(options: {
  files: ProjectFile[];
  workspaceRoot: string;
  targetId: string;
}): NormalizedDependencySnapshot {
  const cleanRoot = normalizeWorkspacePath(options.workspaceRoot).replace(/\/+$/, '');
  const prefix = cleanRoot ? `${cleanRoot}/` : '';
  const allClean = (options.files || [])
    .filter((f) => f && f.path && !isIgnoredDependencyPath(f.path))
    .map((f) => ({ ...f, path: normalizeWorkspacePath(f.path) }));

  const scopedFiles = cleanRoot
    ? allClean.filter((f) => f.path.startsWith(prefix))
    : allClean;

  const { deps, parseError, manifestPaths } = parsePythonManifestEntries(scopedFiles);
  const normalizedList = Object.values(deps)
    .sort((a, b) => a.normalizedName.localeCompare(b.normalizedName))
    .map((d) => [d.normalizedName, d.specifier, d.status]);

  const manifestHash = stableHash(JSON.stringify(normalizedList));
  return {
    ecosystem: 'python',
    workspaceRoot: cleanRoot,
    targetId: options.targetId,
    packageManager: 'pyodide',
    packageManagerSource: manifestPaths.length > 0 ? 'manifest' : 'none',
    packageManagerVersion: null,
    fingerprint: manifestHash,
    manifestHash,
    lockfileHash: '',
    lockfiles: [],
    manifestPaths,
    valid: parseError === null,
    parseError,
    unsupportedReason: null,
    hasConflictingLockfiles: false,
    conflicts: [],
    nodeSections: {},
    pythonDeps: deps,
    lifecycleScripts: [],
    externalSources: [],
    isWorkspaceRoot: false,
    workspaceGlobs: [],
    extraDepsHash: '',
  };
}

export function diffDependencySnapshots(
  prev: NormalizedDependencySnapshot | null,
  next: NormalizedDependencySnapshot,
): DependencySnapshotDiff {
  const added: DependencyChangeItem[] = [];
  const removed: DependencyChangeItem[] = [];
  const changed: DependencyChangeItem[] = [];

  if (!next.valid) {
    return {
      hasMeaningfulChange: false,
      manifestChanged: false,
      lockfileChanged: false,
      lockfileOnlyChange: false,
      added,
      removed,
      changed,
      allChanges: [],
      lifecycleScriptsChanged: false,
      addedLifecycleScripts: [],
      externalSourcesAdded: [],
      requiresRuntimeReinit: false,
      parseError: next.parseError,
    };
  }

  let requiresRuntimeReinit = false;

  if (next.ecosystem === 'node' || next.ecosystem === 'unsupported') {
    const groups = new Set<NodeDependencyGroup>([
      ...(Object.keys(prev?.nodeSections ?? {}) as NodeDependencyGroup[]),
      ...(Object.keys(next.nodeSections) as NodeDependencyGroup[]),
    ]);
    for (const group of groups) {
      const prevMap = prev?.nodeSections[group] ?? {};
      const nextMap = next.nodeSections[group] ?? {};
      const keys = new Set([...Object.keys(prevMap), ...Object.keys(nextMap)]);
      for (const name of Array.from(keys).sort()) {
        const pVal = prevMap[name];
        const nVal = nextMap[name];
        if (pVal === undefined && nVal !== undefined) {
          added.push({
            name,
            group,
            kind: 'added',
            nextSpec: nVal,
            externalSource: EXTERNAL_SPEC_RE.test(nVal),
          });
        } else if (pVal !== undefined && nVal === undefined) {
          removed.push({
            name,
            group,
            kind: 'removed',
            previousSpec: pVal,
          });
        } else if (pVal !== nVal) {
          changed.push({
            name,
            group,
            kind: 'changed',
            previousSpec: pVal,
            nextSpec: nVal,
            externalSource: EXTERNAL_SPEC_RE.test(nVal || ''),
          });
        }
      }
    }
  } else if (next.ecosystem === 'python') {
    const prevMap = prev?.pythonDeps ?? {};
    const nextMap = next.pythonDeps;
    const keys = new Set([...Object.keys(prevMap), ...Object.keys(nextMap)]);
    for (const key of Array.from(keys).sort()) {
      const pDep = prevMap[key];
      const nDep = nextMap[key];
      if (!pDep && nDep) {
        added.push({
          name: nDep.name,
          group: 'python',
          kind: 'added',
          nextSpec: nDep.specifier || nDep.lockVersion || 'latest',
          manifestPath: nDep.sourcePath,
          pythonStatus: nDep.status,
          reason: nDep.reason,
        });
      } else if (pDep && !nDep) {
        removed.push({
          name: pDep.name,
          group: 'python',
          kind: 'removed',
          previousSpec: pDep.specifier || pDep.lockVersion || '',
          manifestPath: pDep.sourcePath,
          pythonStatus: pDep.status,
        });
        requiresRuntimeReinit = true;
      } else if (pDep && nDep && pDep.specifier !== nDep.specifier) {
        changed.push({
          name: nDep.name,
          group: 'python',
          kind: 'changed',
          previousSpec: pDep.specifier || pDep.lockVersion || '',
          nextSpec: nDep.specifier || nDep.lockVersion || '',
          manifestPath: nDep.sourcePath,
          pythonStatus: nDep.status,
          reason: nDep.reason,
        });
        requiresRuntimeReinit = true;
      }
    }
  }

  const prevScripts = new Map(
    (prev?.lifecycleScripts ?? []).map((s) => [`${s.path}::${s.scriptName}`, s.command]),
  );
  const addedLifecycleScripts = next.lifecycleScripts.filter(
    (s) => prevScripts.get(`${s.path}::${s.scriptName}`) !== s.command,
  );
  const nextScriptKeys = new Set(next.lifecycleScripts.map((s) => `${s.path}::${s.scriptName}`));
  const removedLifecycleScript = (prev?.lifecycleScripts ?? []).some(
    (s) => !nextScriptKeys.has(`${s.path}::${s.scriptName}`),
  );
  const lifecycleScriptsChanged = addedLifecycleScripts.length > 0 || removedLifecycleScript;

  const prevExtKeys = new Set(
    (prev?.externalSources ?? []).map((e) => `${e.path}::${e.group}::${e.name}::${e.spec}`),
  );
  const externalSourcesAdded = next.externalSources.filter(
    (e) => !prevExtKeys.has(`${e.path}::${e.group}::${e.name}::${e.spec}`),
  );

  const manifestChanged = !prev || prev.manifestHash !== next.manifestHash;
  const lockfileChanged = Boolean(prev && prev.lockfileHash !== next.lockfileHash);
  const lockfileOnlyChange = !manifestChanged && lockfileChanged;

  if (lockfileOnlyChange) {
    changed.push({
      name: next.lockfiles.join(', ') || 'lockfile',
      group: 'lockfile',
      kind: 'changed',
      previousSpec: prev?.lockfileHash.slice(0, 8),
      nextSpec: next.lockfileHash.slice(0, 8),
    });
  }

  const allChanges = [...added, ...removed, ...changed];
  const hasMeaningfulChange =
    manifestChanged || lockfileChanged || added.length > 0 || removed.length > 0 || changed.length > 0;

  return {
    hasMeaningfulChange,
    manifestChanged,
    lockfileChanged,
    lockfileOnlyChange,
    added,
    removed,
    changed,
    allChanges,
    lifecycleScriptsChanged,
    addedLifecycleScripts,
    externalSourcesAdded,
    requiresRuntimeReinit,
    parseError: null,
  };
}

/**
 * Computes whether a dependency change warrants restarting an already-running
 * Node dev server. Healthy servers usually stay up and discover updated deps via HMR;
 * restarts only occur for framework/bundler/plugin/config-level package updates.
 */
export function shouldRestartDevServerForDiff(diff: DependencySnapshotDiff): {
  shouldRestart: boolean;
  reason: string | null;
} {
  if (!diff.hasMeaningfulChange) {
    return { shouldRestart: false, reason: null };
  }
  const serverCriticalRe =
    /^(?:vite|@vitejs\/|next|@next\/|astro|@astrojs\/|@angular\/|svelte|@sveltejs\/|nuxt|@nuxt\/|tailwindcss|@tailwindcss\/|postcss|autoprefixer|esbuild|rollup|webpack|ts-node|tsx|express|fastify|koa|hono|@nestjs\/)/i;
  for (const item of diff.allChanges) {
    const pkgName = item.name.includes('::') ? item.name.split('::')[1] : item.name;
    if (item.group === 'workspaces' || item.group === 'packageManager' || item.group === 'overrides' || item.group === 'resolutions') {
      return {
        shouldRestart: true,
        reason: `${item.group} configuration changed; dev server restart recommended.`,
      };
    }
    if (serverCriticalRe.test(pkgName)) {
      return {
        shouldRestart: true,
        reason: `Core runtime/bundler package "${pkgName}" ${item.kind}; dev server restart recommended.`,
      };
    }
    if (item.kind === 'removed' && (item.group === 'dependencies' || item.group === 'devDependencies')) {
      return {
        shouldRestart: true,
        reason: `Removed dependency "${pkgName}" may still be cached in the running dev server.`,
      };
    }
  }
  return { shouldRestart: false, reason: null };
}

export function normalizePythonPackageList(rawNames: string[]): string[] {
  return Array.from(new Set(rawNames.map((n) => normalizePythonPackageName(n)).filter(Boolean))).sort();
}
