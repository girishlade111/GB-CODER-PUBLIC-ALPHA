import type { ProjectFile } from '../../types/files';
import {
  detectFramework,
  type FrameworkDetectionResult,
  type ManifestEntry,
} from '../import/projectDetection';
import { detectProjectCommands } from '../webcontainer/projectCommandDetection';
import type { ProjectTrustLevel } from '../webcontainer/runtimeTrust';
import { isAuthorizedWorkspacePath } from './executionPolicy';
import {
  MAX_MANIFEST_PARSE_BYTES,
  classifyManifestKind,
  parseManifestFile,
  type ParsedManifest,
} from './manifestParsers';

/**
 * Passive Workspace Scanner (MR-02).
 *
 * Strictly passive: never boots runtimes, downloads assets, installs packages,
 * executes code/configs, calls AI, or performs network requests.
 */

export type WorkspaceSourceKind = 'local' | 'zip' | 'github' | 'workspace';

export interface WorkspaceScanLimits {
  maxFiles: number;
  maxTotalBytes: number;
  maxFileReadBytes: number;
  maxDepth: number;
}

export const DEFAULT_SCAN_LIMITS: Readonly<WorkspaceScanLimits> = {
  maxFiles: 5000,
  maxTotalBytes: 50 * 1024 * 1024,
  maxFileReadBytes: MAX_MANIFEST_PARSE_BYTES,
  maxDepth: 12,
};

export interface WorkspaceScanInput {
  projectId: string;
  sourceKind?: WorkspaceSourceKind;
  files: ProjectFile[];
  trustLevel?: ProjectTrustLevel;
  importSource?: {
    repoFullName?: string;
    commitSha?: string;
  };
  limits?: Partial<WorkspaceScanLimits>;
  signal?: AbortSignal;
  previousScan?: WorkspaceScanResult;
}

export type EditorSupportStatus = 'supported' | 'syntax-only' | 'unknown';
export type CompilationSupportStatus = 'browser-wasm' | 'partial' | 'unsupported' | 'not-required';
export type ExecutableRuntimeStatus = 'browser-executable' | 'experimental' | 'unsupported' | 'unknown';

export interface SubprojectSupportMatrix {
  editorSupport: EditorSupportStatus;
  compilationSupport: CompilationSupportStatus;
  runtimeSupport: ExecutableRuntimeStatus;
}

export interface DetectedSubproject {
  id: string;
  rootPath: string; // '' for workspace root, e.g. 'apps/web' for nested
  name: string;
  languages: string[];
  frameworks: string[];
  primaryFramework: FrameworkDetectionResult['primaryFramework'];
  packageManagers: string[];
  manifests: ParsedManifest[];
  entryPoints: string[];
  scripts: Record<string, string>;
  databaseHints: string[];
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  support: SubprojectSupportMatrix;
  confidence: 'high' | 'medium' | 'low';
  evidencePaths: string[];
  warnings: string[];
  conflicts: string[];
  ambiguityReasons: string[];
  workspaceGlobs: string[];
  hasContainerConfig: boolean;
  hasNativeDependencyWarnings: boolean;
  /** Internal subproject workspace dependency names (for cycle detection in graph). */
  internalDependsOn: string[];
}

export interface WorkspaceScanDiff {
  incremental: boolean;
  addedPaths: string[];
  changedPaths: string[];
  removedPaths: string[];
  reusedManifestCount: number;
  reparsedManifestCount: number;
}

export interface WorkspaceScanResult {
  projectId: string;
  sourceKind: WorkspaceSourceKind;
  trustLevel: ProjectTrustLevel;
  isEmpty: boolean;
  cancelled: boolean;
  isMonorepo: boolean;
  isMixedLanguage: boolean;
  languages: string[];
  subprojects: DetectedSubproject[];
  workspaceConfigs: ParsedManifest[];
  fileCountScanned: number;
  fileCountIgnored: number;
  totalBytesScanned: number;
  rejectedPaths: string[];
  hasSensitiveFiles: boolean;
  sensitiveFileCount: number;
  limitWarnings: string[];
  warnings: string[];
  conflicts: string[];
  fileFingerprints: Record<string, string>;
  diff: WorkspaceScanDiff;
  scannedAt: number;
  executedCode: false;
  networkRequests: 0;
}

const IGNORED_DIRS = new Set([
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
]);

const SENSITIVE_FILE_PATTERN =
  /(?:^|\/)(?:\.env(?:\.[^/]+)?|\.npmrc|\.yarnrc\.yml|\.pypirc|id_rsa|id_ed25519|credentials\.json|service[-_]?account.*\.json)$/i;
const SENSITIVE_EXT_PATTERN = /\.(?:pem|key|p12|pfx|keystore)$/i;

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescript',
  html: 'html',
  htm: 'html',
  css: 'css',
  scss: 'css',
  sass: 'css',
  less: 'css',
  json: 'json',
  py: 'python',
  php: 'php',
  rb: 'ruby',
  rs: 'rust',
  go: 'go',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  groovy: 'groovy',
  cs: 'csharp',
  fs: 'fsharp',
  vb: 'vb',
  dart: 'dart',
  swift: 'swift',
  zig: 'zig',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  lua: 'lua',
  r: 'r',
  pl: 'prolog',
  pro: 'prolog',
  sql: 'sql',
  jq: 'jq',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  wasm: 'wasm',
  wat: 'wasm',
  md: 'markdown',
  yaml: 'yaml',
  yml: 'yaml',
  toml: 'toml',
  xml: 'xml',
};

const KNOWN_ENTRY_FILENAMES = [
  'index.html',
  'src/main.tsx',
  'src/main.ts',
  'src/main.jsx',
  'src/main.js',
  'src/index.tsx',
  'src/index.ts',
  'src/index.js',
  'main.py',
  'app.py',
  'manage.py',
  'server.py',
  'index.php',
  'wp-config.php',
  'main.go',
  'src/main.rs',
  'src/lib.rs',
  'bin/cli.js',
  'index.js',
  'server.js',
  'main.rb',
  'app.rb',
  'query.jq',
];

const SUBPROJECT_MANIFEST_KINDS = new Set([
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'composer.json',
  'Gemfile',
  'Cargo.toml',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'dotnet-project',
  'pubspec.yaml',
  'Package.swift',
  'build.zig',
  'CMakeLists.txt',
  'wordpress-config',
]);

function normalizeWorkspacePath(rawPath: string): { ok: boolean; path: string } {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    return { ok: false, path: String(rawPath ?? '') };
  }
  if (!isAuthorizedWorkspacePath(rawPath)) {
    return { ok: false, path: rawPath };
  }
  const clean = rawPath.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
  if (!clean) return { ok: false, path: rawPath };
  return { ok: true, path: clean };
}

function isIgnoredPath(cleanPath: string): boolean {
  const segments = cleanPath.split('/');
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (IGNORED_DIRS.has(segments[i].toLowerCase())) return true;
  }
  const base = segments[segments.length - 1].toLowerCase();
  if (base === '.ds_store' || base === 'thumbs.db') return true;
  return false;
}

function isSensitiveFile(cleanPath: string): boolean {
  return SENSITIVE_FILE_PATTERN.test(cleanPath) || SENSITIVE_EXT_PATTERN.test(cleanPath);
}

function dirOf(cleanPath: string): string {
  const idx = cleanPath.lastIndexOf('/');
  return idx === -1 ? '' : cleanPath.slice(0, idx);
}

function hashFileContent(path: string, content: string): string {
  let h = 2166136261;
  const len = content.length;
  for (let i = 0; i < len; i += 1) {
    h ^= content.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${len}:${(h >>> 0).toString(16)}:${path.length}`;
}

function deriveLanguageFromPath(cleanPath: string): string | null {
  const base = cleanPath.split('/').pop() || cleanPath;
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = base.slice(dot + 1).toLowerCase();
  return EXTENSION_LANGUAGE_MAP[ext] ?? null;
}

function computeSupportMatrix(
  languages: string[],
  fw: FrameworkDetectionResult,
  hasContainerConfig: boolean,
  hasNativeWarnings: boolean,
): SubprojectSupportMatrix {
  if (hasContainerConfig) {
    return {
      editorSupport: 'supported',
      compilationSupport: 'unsupported',
      runtimeSupport: 'unsupported',
    };
  }

  const hasBrowserJs = languages.some((l) =>
    ['javascript', 'typescript', 'html', 'css'].includes(l),
  );
  const hasNativeRuntimeLang = languages.some((l) =>
    ['python', 'php', 'jq'].includes(l),
  );
  const hasNonBrowserCompiled = languages.some((l) =>
    ['rust', 'go', 'java', 'kotlin', 'groovy', 'csharp', 'fsharp', 'vb', 'dart', 'swift', 'zig', 'c', 'cpp', 'ruby', 'r', 'prolog', 'lua'].includes(l),
  );

  if (fw.primaryFramework === 'wordpress') {
    return {
      editorSupport: 'supported',
      compilationSupport: 'not-required',
      runtimeSupport: 'experimental',
    };
  }
  if (hasNativeRuntimeLang && !hasNonBrowserCompiled && !hasBrowserJs) {
    return {
      editorSupport: 'supported',
      compilationSupport: 'not-required',
      runtimeSupport: hasNativeWarnings ? 'experimental' : 'experimental',
    };
  }
  if (hasBrowserJs && !hasNonBrowserCompiled && !hasNativeWarnings) {
    const isFrameworkReady =
      fw.runtimeSupport === 'verified' ||
      fw.runtimeSupport === 'experimental' ||
      fw.primaryFramework === 'vanilla';
    return {
      editorSupport: 'supported',
      compilationSupport: fw.primaryFramework === 'vanilla' ? 'not-required' : 'browser-wasm',
      runtimeSupport: isFrameworkReady ? 'experimental' : 'unknown',
    };
  }
  if (hasNonBrowserCompiled && !hasBrowserJs) {
    return {
      editorSupport: 'syntax-only',
      compilationSupport: 'unsupported',
      runtimeSupport: 'unsupported',
    };
  }
  if (hasBrowserJs && (hasNonBrowserCompiled || hasNativeWarnings)) {
    return {
      editorSupport: 'supported',
      compilationSupport: 'partial',
      runtimeSupport: 'experimental',
    };
  }
  return {
    editorSupport: languages.length > 0 ? 'syntax-only' : 'unknown',
    compilationSupport: 'not-required',
    runtimeSupport: 'unknown',
  };
}

function emptyCancelledResult(
  input: WorkspaceScanInput,
  trustLevel: ProjectTrustLevel,
): WorkspaceScanResult {
  return {
    projectId: input.projectId,
    sourceKind: input.sourceKind ?? 'local',
    trustLevel,
    isEmpty: input.files.length === 0,
    cancelled: true,
    isMonorepo: false,
    isMixedLanguage: false,
    languages: [],
    subprojects: [],
    workspaceConfigs: [],
    fileCountScanned: 0,
    fileCountIgnored: 0,
    totalBytesScanned: 0,
    rejectedPaths: [],
    hasSensitiveFiles: false,
    sensitiveFileCount: 0,
    limitWarnings: ['Scan cancelled before completion.'],
    warnings: [],
    conflicts: [],
    fileFingerprints: {},
    diff: {
      incremental: Boolean(input.previousScan),
      addedPaths: [],
      changedPaths: [],
      removedPaths: [],
      reusedManifestCount: 0,
      reparsedManifestCount: 0,
    },
    scannedAt: Date.now(),
    executedCode: false,
    networkRequests: 0,
  };
}

export class WorkspaceScanner {
  /**
   * Passively scans a workspace file list without executing code, importing
   * runtime engines, or touching the network.
   */
  public static scan(input: WorkspaceScanInput): WorkspaceScanResult {
    const trustLevel: ProjectTrustLevel =
      input.trustLevel ?? (input.sourceKind === 'github' ? 'untrusted' : 'trusted');
    const limits: WorkspaceScanLimits = {
      ...DEFAULT_SCAN_LIMITS,
      ...input.limits,
    };

    if (input.signal?.aborted) {
      return emptyCancelledResult(input, trustLevel);
    }

    const rejectedPaths: string[] = [];
    const limitWarnings: string[] = [];
    const warnings: string[] = [];
    const conflicts: string[] = [];
    const scannedFiles: Array<{ path: string; content: string; file: ProjectFile }> = [];
    const fileFingerprints: Record<string, string> = {};
    let fileCountIgnored = 0;
    let totalBytesScanned = 0;
    let sensitiveFileCount = 0;

    // Sort deterministically by path for reproducible scans and graphs.
    const sorted = [...(input.files || [])].sort((a, b) =>
      String(a?.path || '').localeCompare(String(b?.path || '')),
    );

    for (const file of sorted) {
      if (input.signal?.aborted) {
        return emptyCancelledResult(input, trustLevel);
      }

      const norm = normalizeWorkspacePath(file?.path);
      if (!norm.ok) {
        rejectedPaths.push(norm.path);
        continue;
      }
      const cleanPath = norm.path;
      const depth = cleanPath.split('/').length;
      if (depth > limits.maxDepth) {
        fileCountIgnored += 1;
        continue;
      }
      if (isIgnoredPath(cleanPath)) {
        fileCountIgnored += 1;
        continue;
      }
      if (isSensitiveFile(cleanPath)) {
        sensitiveFileCount += 1;
        continue;
      }
      if (scannedFiles.length >= limits.maxFiles) {
        if (!limitWarnings.some((w) => w.includes('maxFiles'))) {
          limitWarnings.push(`Scan truncated at maxFiles limit (${limits.maxFiles}).`);
        }
        break;
      }

      const rawContent = typeof file.content === 'string' ? file.content : '';
      if (totalBytesScanned + rawContent.length > limits.maxTotalBytes) {
        if (!limitWarnings.some((w) => w.includes('maxTotalBytes'))) {
          limitWarnings.push(`Scan truncated at maxTotalBytes limit (${limits.maxTotalBytes} bytes).`);
        }
        break;
      }

      const boundedContent =
        rawContent.length > limits.maxFileReadBytes
          ? rawContent.slice(0, limits.maxFileReadBytes)
          : rawContent;

      totalBytesScanned += rawContent.length;
      fileFingerprints[cleanPath] = hashFileContent(cleanPath, rawContent);
      scannedFiles.push({ path: cleanPath, content: boundedContent, file });
    }

    if (rejectedPaths.length > 0) {
      warnings.push(`Rejected ${rejectedPaths.length} unauthorized path(s) outside workspace root.`);
    }

    // Incremental diff against previousScan
    const prevFingerprints = input.previousScan?.fileFingerprints ?? {};
    const addedPaths: string[] = [];
    const changedPaths: string[] = [];
    const removedPaths: string[] = [];
    const prevManifestByPath = new Map<string, ParsedManifest>();

    if (input.previousScan) {
      for (const sp of input.previousScan.subprojects) {
        for (const m of sp.manifests) prevManifestByPath.set(m.path, m);
      }
      for (const wc of input.previousScan.workspaceConfigs) {
        prevManifestByPath.set(wc.path, wc);
      }
      for (const [p, fp] of Object.entries(fileFingerprints)) {
        if (!(p in prevFingerprints)) addedPaths.push(p);
        else if (prevFingerprints[p] !== fp) changedPaths.push(p);
      }
      for (const p of Object.keys(prevFingerprints)) {
        if (!(p in fileFingerprints)) removedPaths.push(p);
      }
    }

    let reusedManifestCount = 0;
    let reparsedManifestCount = 0;
    const parsedManifests: ParsedManifest[] = [];
    const workspaceConfigs: ParsedManifest[] = [];

    for (const item of scannedFiles) {
      if (input.signal?.aborted) {
        return emptyCancelledResult(input, trustLevel);
      }
      const kind = classifyManifestKind(item.path);
      if (!kind) continue;

      const isUnchanged =
        Boolean(input.previousScan) &&
        prevFingerprints[item.path] === fileFingerprints[item.path] &&
        prevManifestByPath.has(item.path);

      const parsed = isUnchanged
        ? prevManifestByPath.get(item.path)!
        : parseManifestFile(item.path, item.content);

      if (!parsed) continue;
      if (isUnchanged) reusedManifestCount += 1;
      else reparsedManifestCount += 1;

      if (parsed.parseError) {
        warnings.push(`Malformed manifest "${parsed.path}": ${parsed.parseError}`);
      }
      if (
        parsed.kind === 'pnpm-workspace.yaml' ||
        parsed.kind === 'lerna.json' ||
        parsed.kind === 'nx.json' ||
        parsed.kind === 'turbo.json' ||
        parsed.kind === 'dotnet-solution'
      ) {
        workspaceConfigs.push(parsed);
      }
      parsedManifests.push(parsed);
    }

    // Group subproject roots
    const subprojectRoots = new Set<string>();
    for (const m of parsedManifests) {
      if (SUBPROJECT_MANIFEST_KINDS.has(m.kind)) {
        subprojectRoots.add(dirOf(m.path));
      }
    }
    if (subprojectRoots.size === 0 && scannedFiles.length > 0) {
      subprojectRoots.add('');
    }

    const sortedRoots = Array.from(subprojectRoots).sort((a, b) => a.localeCompare(b));
    const allLanguagesSet = new Set<string>();
    for (const item of scannedFiles) {
      const lang = deriveLanguageFromPath(item.path);
      if (lang && !['markdown', 'yaml', 'toml', 'xml', 'json'].includes(lang)) {
        allLanguagesSet.add(lang);
      }
      if (lang === 'jq') allLanguagesSet.add('jq');
    }

    // Build detected subprojects
    const subprojects: DetectedSubproject[] = [];
    const nameToRoot = new Map<string, string>();

    for (const rootPath of sortedRoots) {
      const prefix = rootPath ? `${rootPath}/` : '';
      const subFiles = scannedFiles.filter((f) => {
        if (rootPath === '') {
          // Root subproject owns files not claimed by a more specific nested subproject root.
          return !sortedRoots.some((other) => other !== '' && f.path.startsWith(`${other}/`));
        }
        return f.path.startsWith(prefix);
      });
      const subManifests = parsedManifests.filter((m) => dirOf(m.path) === rootPath);

      const relEntries: ManifestEntry[] = subFiles.map((f) => ({
        path: rootPath ? f.path.slice(prefix.length) : f.path,
        content: f.content,
      }));
      const relProjectFiles: ProjectFile[] = subFiles.map((f) => ({
        ...f.file,
        path: rootPath ? f.path.slice(prefix.length) : f.path,
      }));

      // Reuse existing detectors instead of duplicating framework/PM detection!
      const fw = detectFramework(relEntries);
      const cmdInfo = detectProjectCommands(relProjectFiles);

      const langSet = new Set<string>();
      for (const f of subFiles) {
        const lang = deriveLanguageFromPath(f.path);
        if (lang && !['markdown', 'yaml', 'toml', 'xml', 'json'].includes(lang)) {
          langSet.add(lang);
        }
      }
      for (const m of subManifests) {
        for (const lang of m.languages) langSet.add(lang);
      }
      if (fw.primaryFramework === 'python') langSet.add('python');
      if (fw.primaryFramework === 'php' || fw.primaryFramework === 'wordpress') langSet.add('php');
      if (fw.primaryFramework === 'jq') langSet.add('jq');

      const pmSet = new Set<string>();
      if (cmdInfo.hasManifest) pmSet.add(cmdInfo.packageManager);
      for (const m of subManifests) {
        if (m.packageManager) pmSet.add(m.packageManager);
      }

      const frameworks = new Set<string>();
      if (fw.primaryFramework !== 'unknown') frameworks.add(fw.primaryFramework);
      for (const m of subManifests) {
        for (const hint of m.frameworkHints) frameworks.add(hint);
      }

      const scripts: Record<string, string> = {};
      const dependencies: Record<string, string> = {};
      const devDependencies: Record<string, string> = {};
      const entrySet = new Set<string>();
      const dbSet = new Set<string>();
      const subWarnings: string[] = [...fw.warnings];
      const subConflicts: string[] = [...fw.conflicts, ...cmdInfo.conflicts];
      const ambiguityReasons: string[] = [];
      const workspaceGlobs: string[] = [];
      let hasContainerConfig = false;
      let hasNativeWarnings = false;
      let pkgName = rootPath ? rootPath.split('/').pop() || rootPath : input.projectId;

      for (const m of subManifests) {
        Object.assign(scripts, m.scripts);
        Object.assign(dependencies, m.dependencies);
        Object.assign(devDependencies, m.devDependencies);
        for (const e of m.entryPoints) entrySet.add(e);
        for (const db of m.databaseHints) dbSet.add(db);
        for (const g of m.workspaces) workspaceGlobs.push(g);
        if (m.kind === 'Dockerfile' || m.kind === 'docker-compose') hasContainerConfig = true;
        if (m.nativeDependencyWarnings.length > 0) {
          hasNativeWarnings = true;
          subWarnings.push(...m.nativeDependencyWarnings);
        }
        if (m.parseError) subWarnings.push(`Parse error in ${m.path}: ${m.parseError}`);
        if (m.kind === 'package.json' && !m.parseError) {
          const raw = subFiles.find((f) => f.path === m.path)?.content;
          if (raw) {
            try {
              const parsedPkg = JSON.parse(raw) as { name?: unknown };
              if (typeof parsedPkg.name === 'string' && parsedPkg.name.trim()) {
                pkgName = parsedPkg.name.trim();
              }
            } catch {
              // Already reported via parseError
            }
          }
        }
      }

      for (const f of subFiles) {
        const rel = rootPath ? f.path.slice(prefix.length) : f.path;
        if (KNOWN_ENTRY_FILENAMES.includes(rel)) entrySet.add(f.path);
        if (rel.toLowerCase().endsWith('.sql')) dbSet.add('sql');
      }

      if (cmdInfo.hasConflictingLockfiles) {
        const msg = `Multiple conflicting lockfiles detected in "${rootPath || '.'}": ${cmdInfo.lockfiles.join(', ')}.`;
        if (!subConflicts.includes(msg)) subConflicts.push(msg);
      }

      if (subManifests.some((m) => m.kind === 'package.json') && subManifests.some((m) => m.kind === 'requirements.txt' || m.kind === 'pyproject.toml')) {
        ambiguityReasons.push('Mixed Node.js and Python manifests present in the same subproject root.');
      }
      if (fw.primaryFramework === 'unknown' && langSet.size > 0) {
        ambiguityReasons.push('No recognized framework detected; language-level fallback only.');
      }

      const languages = Array.from(langSet).sort();
      for (const l of languages) allLanguagesSet.add(l);
      const evidencePaths = Array.from(
        new Set([
          ...subManifests.map((m) => m.path),
          ...Array.from(entrySet).filter((e) => subFiles.some((f) => f.path === e)),
        ]),
      ).sort();

      const id = rootPath ? `sub:${rootPath}` : 'sub:root';
      nameToRoot.set(pkgName, id);

      subprojects.push({
        id,
        rootPath,
        name: pkgName,
        languages,
        frameworks: Array.from(frameworks).sort(),
        primaryFramework: fw.primaryFramework,
        packageManagers: Array.from(pmSet).sort(),
        manifests: subManifests,
        entryPoints: Array.from(entrySet).sort(),
        scripts,
        databaseHints: Array.from(dbSet).sort(),
        dependencies,
        devDependencies,
        support: computeSupportMatrix(languages, fw, hasContainerConfig, hasNativeWarnings),
        confidence: fw.confidence,
        evidencePaths,
        warnings: Array.from(new Set(subWarnings)),
        conflicts: Array.from(new Set(subConflicts)),
        ambiguityReasons,
        workspaceGlobs: Array.from(new Set(workspaceGlobs)),
        hasContainerConfig,
        hasNativeDependencyWarnings: hasNativeWarnings,
        internalDependsOn: [],
      });
    }

    // Resolve internal workspace dependencies between subprojects (for cycle detection).
    for (const sp of subprojects) {
      const deps = new Set([
        ...Object.keys(sp.dependencies),
        ...Object.keys(sp.devDependencies),
      ]);
      for (const depName of deps) {
        const targetId = nameToRoot.get(depName);
        if (targetId && targetId !== sp.id) {
          sp.internalDependsOn.push(targetId);
        }
      }
      sp.internalDependsOn.sort();
    }

    // Aggregate top-level conflicts & warnings
    for (const sp of subprojects) {
      for (const c of sp.conflicts) conflicts.push(c);
      for (const w of sp.warnings) warnings.push(w);
    }

    const hasWorkspaceConfig = workspaceConfigs.length > 0 || subprojects.some((s) => s.workspaceGlobs.length > 0);
    const isMonorepo = hasWorkspaceConfig || subprojects.length > 1;
    const execEcosystems = new Set<string>();
    for (const lang of allLanguagesSet) {
      if (['html', 'css', 'json', 'markdown', 'yaml', 'toml', 'xml', 'sql'].includes(lang)) continue;
      if (lang === 'javascript' || lang === 'typescript') execEcosystems.add('js-ts');
      else execEcosystems.add(lang);
    }
    const isMixedLanguage = execEcosystems.size > 1;

    return {
      projectId: input.projectId,
      sourceKind: input.sourceKind ?? 'local',
      trustLevel,
      isEmpty: scannedFiles.length === 0,
      cancelled: false,
      isMonorepo,
      isMixedLanguage,
      languages: Array.from(allLanguagesSet).sort(),
      subprojects,
      workspaceConfigs,
      fileCountScanned: scannedFiles.length,
      fileCountIgnored,
      totalBytesScanned,
      rejectedPaths,
      hasSensitiveFiles: sensitiveFileCount > 0,
      sensitiveFileCount,
      limitWarnings,
      warnings: Array.from(new Set(warnings)),
      conflicts: Array.from(new Set(conflicts)),
      fileFingerprints,
      diff: {
        incremental: Boolean(input.previousScan),
        addedPaths: addedPaths.sort(),
        changedPaths: changedPaths.sort(),
        removedPaths: removedPaths.sort(),
        reusedManifestCount,
        reparsedManifestCount,
      },
      scannedAt: Date.now(),
      executedCode: false,
      networkRequests: 0,
    };
  }
}
