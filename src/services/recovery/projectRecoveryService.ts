/**
 * Local-first Project File Recovery service.
 *
 * Detects credible starter-template contamination inside framework projects
 * using multiple independent signals, loads recovery candidates from local
 * sources in priority order, builds a normalized path/SHA-256 comparison plan,
 * and applies user-approved repairs atomically behind a verified pre-repair
 * checkpoint with concurrent-edit conflict detection and rollback support.
 *
 * Contains no hardcoded project names, repository URLs, or app-specific markup.
 * Starter fingerprints are derived directly from defaultWebStarter exports.
 */

import {
  DEFAULT_STARTER_CSS,
  DEFAULT_STARTER_HTML,
  DEFAULT_STARTER_JS,
} from '../templates/starters/defaultWebStarter';
import {
  PLAIN_CSS_PATH,
  PLAIN_HTML_PATH,
  PLAIN_JS_PATH,
  type ProjectFile,
  type ProjectType,
  languageForPath,
  normalizePath,
} from '../../types/files';
import {
  type ProjectImportSource,
  type ProjectRecord,
  getProject,
  readProjectFiles,
  saveProjectFiles,
  snapshotOf,
  updateProject,
} from '../projects/projectDatabase';
import { checkpointStore } from '../checkpoints/checkpointStore';
import { snapshotService } from '../snapshotService';
import {
  getLog as getGitLog,
  isRepositoryInitialized,
  readFilesAtCommit,
} from '../git/gitEngineService';
import { buildImportPlan } from '../import/importEngine';

export type ContaminationSignalCode =
  | 'exact_default_starter_html'
  | 'normalized_default_starter_html'
  | 'framework_manifest_present'
  | 'framework_source_present'
  | 'missing_root_index'
  | 'missing_expected_entry'
  | 'broken_module_entry'
  | 'starter_companion_present'
  | 'import_provenance_present'
  | 'history_available';

export interface ContaminationSignal {
  code: ContaminationSignalCode;
  label: string;
  detail: string;
}

export interface SuspectedInjectedFile {
  path: string;
  kind: 'css' | 'js';
  exactStarterMatch: boolean;
  reason: string;
}

export interface ContaminationReport {
  detected: boolean;
  severity: 'none' | 'warning' | 'high';
  confidence: 'none' | 'low' | 'medium' | 'high';
  summary: string;
  signals: ContaminationSignal[];
  affectedPaths: string[];
  suspectedInjectedFiles: SuspectedInjectedFile[];
  hasFrameworkManifest: boolean;
  hasFrameworkSource: boolean;
  frameworkHint: string | null;
  missingEntryReason: string | null;
}

export type RecoverySourceKind =
  | 'checkpoint'
  | 'snapshot'
  | 'git'
  | 'local-folder'
  | 'backup-file';

export interface RecoverySourceOption {
  id: string;
  kind: RecoverySourceKind;
  priority: number;
  label: string;
  detail: string;
  timestamp?: number;
  isCleanCandidate?: boolean;
  files?: ProjectFile[];
  checkpointId?: string;
  commitSha?: string;
  snapshotId?: string;
}

export type FileComparisonStatus =
  | 'damaged_match'
  | 'missing_entry'
  | 'suspected_injected_starter'
  | 'modified_user_file'
  | 'ambiguous_conflict'
  | 'candidate_only'
  | 'current_only'
  | 'unchanged';

export interface RecoveryFileDiffEntry {
  path: string;
  status: FileComparisonStatus;
  preselected: boolean;
  ambiguous: boolean;
  reason: string;
  currentContent: string | null;
  candidateContent: string | null;
  currentHash: string | null;
  candidateHash: string | null;
  currentLanguage: ProjectFile['language'];
  candidateLanguage: ProjectFile['language'];
  isSuspectedRemoval: boolean;
}

export interface RecoveryComparisonPlan {
  source: RecoverySourceOption;
  entries: RecoveryFileDiffEntry[];
  suspectedInjected: RecoveryFileDiffEntry[];
  overlapCount: number;
  overlapRatio: number;
  lowOverlapWarning: string | null;
  baselineHashes: Record<string, string | null>;
  changedCount: number;
  damagedCount: number;
}

export interface RecoveryApplyResult {
  ok: boolean;
  error?: string;
  conflicts?: string[];
  checkpointId?: string;
  updatedPaths?: string[];
  removedPaths?: string[];
  nextFiles?: ProjectFile[];
  updatedRecord?: ProjectRecord | null;
}

const FRAMEWORK_DEPENDENCIES = new Set([
  'react',
  'react-dom',
  'vue',
  'svelte',
  'solid-js',
  'next',
  'nuxt',
  'astro',
  '@angular/core',
  'vite',
  '@vitejs/plugin-react',
  '@vitejs/plugin-vue',
  '@sveltejs/vite-plugin-svelte',
  '@tailwindcss/vite',
]);

const CONFIG_FILE_RE =
  /(^|\/)(vite\.config\.(ts|js|mjs|cjs|mts)|next\.config\.(ts|js|mjs|cjs)|astro\.config\.(ts|js|mjs)|svelte\.config\.(ts|js|mjs)|nuxt\.config\.(ts|js|mjs)|angular\.json|tsconfig\.json)$/i;

const FRAMEWORK_SOURCE_RE = /^src\/.+\.(tsx|jsx|vue|svelte|ts)$/i;

const COMMON_ENTRY_CANDIDATES = [
  'src/main.tsx',
  'src/main.ts',
  'src/main.jsx',
  'src/main.js',
  'src/index.tsx',
  'src/index.ts',
  'src/index.jsx',
  'src/index.js',
  'src/app.tsx',
  'src/app.jsx',
];

const COMPANION_CSS_PATHS = new Set([PLAIN_CSS_PATH, 'styles.css']);
const COMPANION_JS_PATHS = new Set([PLAIN_JS_PATH]);

const normalizeLineEndings = (text: string): string => text.replace(/\r\n/g, '\n');

const normalizeComparable = (text: string): string =>
  normalizeLineEndings(text).trim().replace(/[ \t]+$/gm, '');

const NORM_STARTER_HTML = normalizeComparable(DEFAULT_STARTER_HTML);
const NORM_STARTER_CSS = normalizeComparable(DEFAULT_STARTER_CSS);
const NORM_STARTER_JS = normalizeComparable(DEFAULT_STARTER_JS);

export const normalizeRecoveryPath = (rawPath: string): string => {
  const clean = normalizePath(rawPath).replace(/^\/+/, '');
  return clean;
};

export const matchesDefaultStarterHtml = (
  content: string,
): 'exact' | 'normalized' | 'none' => {
  if (content === DEFAULT_STARTER_HTML) return 'exact';
  if (normalizeLineEndings(content) === normalizeLineEndings(DEFAULT_STARTER_HTML)) {
    return 'exact';
  }
  if (normalizeComparable(content) === NORM_STARTER_HTML) return 'normalized';
  return 'none';
};

export const matchesDefaultStarterCss = (content: string): boolean =>
  content === DEFAULT_STARTER_CSS || normalizeComparable(content) === NORM_STARTER_CSS;

export const matchesDefaultStarterJs = (content: string): boolean =>
  content === DEFAULT_STARTER_JS || normalizeComparable(content) === NORM_STARTER_JS;

export const sha256Hex = async (text: string): Promise<string> => {
  const encoder = new TextEncoder();
  const data = encoder.encode(text);
  if (globalThis.crypto?.subtle?.digest) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
    const bytes = new Uint8Array(digest);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Fallback deterministic digest only when SubtleCrypto is unavailable
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < data.length; i++) {
    h1 ^= data[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= data[i] + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
};

const parsePackageJsonDeps = (files: ProjectFile[]): {
  present: boolean;
  frameworkDeps: string[];
  hasVite: boolean;
} => {
  const pkg = files.find((f) => normalizeRecoveryPath(f.path).toLowerCase() === 'package.json');
  if (!pkg) return { present: false, frameworkDeps: [], hasVite: false };
  try {
    const parsed = JSON.parse(pkg.content) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const names = new Set([
      ...Object.keys(parsed.dependencies ?? {}),
      ...Object.keys(parsed.devDependencies ?? {}),
    ]);
    const matched = Array.from(names).filter((dep) => FRAMEWORK_DEPENDENCIES.has(dep));
    return {
      present: true,
      frameworkDeps: matched,
      hasVite: names.has('vite'),
    };
  } catch {
    return { present: true, frameworkDeps: [], hasVite: false };
  }
};

const extractModuleScriptRefs = (htmlContent: string): string[] => {
  const refs: string[] = [];
  const scriptRe = /<script\b[^>]*type\s*=\s*["']module["'][^>]*src\s*=\s*["']([^"']+)["'][^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = scriptRe.exec(htmlContent)) !== null) {
    refs.push(match[1]);
  }
  const reverseRe = /<script\b[^>]*src\s*=\s*["']([^"']+)["'][^>]*type\s*=\s*["']module["'][^>]*>/gi;
  while ((match = reverseRe.exec(htmlContent)) !== null) {
    refs.push(match[1]);
  }
  return refs;
};

const resolveScriptRefPath = (src: string): string | null => {
  const trimmed = src.trim();
  if (/^(https?:)?\/\//i.test(trimmed) || trimmed.startsWith('data:')) return null;
  const withoutQuery = trimmed.split(/[?#]/)[0];
  return normalizeRecoveryPath(withoutQuery.replace(/^\.\//, '').replace(/^\/+/, ''));
};

const isCompanionReferencedInProject = (
  companionPath: string,
  files: ProjectFile[],
): boolean => {
  const baseName = companionPath.split('/').pop() ?? companionPath;
  const escaped = baseName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const refRe = new RegExp(`['"./\\\\]${escaped}(?:['"?#\\s]|$)`, 'i');
  for (const file of files) {
    const norm = normalizeRecoveryPath(file.path);
    if (norm === companionPath) continue;
    if (norm.toLowerCase() === PLAIN_HTML_PATH && matchesDefaultStarterHtml(file.content) !== 'none') {
      continue;
    }
    if (refRe.test(file.content)) return true;
  }
  return false;
};

export interface ContaminationInput {
  projectId?: string;
  projectType: ProjectType;
  entry?: string;
  importSource?: ProjectImportSource;
  files: ProjectFile[];
  hasVerifiedHistory?: boolean;
}

/**
 * Multi-signal detector for starter-template contamination in framework projects.
 * Avoids false positives for legitimate static HTML projects and custom HTML
 * that happens to contain starter-like headings.
 */
export const detectProjectContamination = (
  input: ContaminationInput,
): ContaminationReport => {
  const files = input.files ?? [];
  const byPath = new Map(files.map((f) => [normalizeRecoveryPath(f.path), f]));
  const pkgInfo = parsePackageJsonDeps(files);
  const hasFrameworkSource = files.some((f) => {
    const norm = normalizeRecoveryPath(f.path);
    return FRAMEWORK_SOURCE_RE.test(norm) || CONFIG_FILE_RE.test(norm);
  });
  const hasFrameworkManifest = pkgInfo.frameworkDeps.length > 0;
  const isDeclaredFramework = input.projectType === 'react' || input.projectType === 'vue';
  const hasFrameworkEvidence = hasFrameworkManifest || hasFrameworkSource || isDeclaredFramework;

  // Never flag plain static projects without framework manifest/source evidence.
  if (!hasFrameworkEvidence) {
    return {
      detected: false,
      severity: 'none',
      confidence: 'none',
      summary: 'Static project with no framework contamination signals.',
      signals: [],
      affectedPaths: [],
      suspectedInjectedFiles: [],
      hasFrameworkManifest: false,
      hasFrameworkSource: false,
      frameworkHint: null,
      missingEntryReason: null,
    };
  }

  const signals: ContaminationSignal[] = [];
  const affectedPaths: string[] = [];
  const suspectedInjectedFiles: SuspectedInjectedFile[] = [];

  if (hasFrameworkManifest) {
    signals.push({
      code: 'framework_manifest_present',
      label: 'Framework manifest detected',
      detail: `package.json declares: ${pkgInfo.frameworkDeps.slice(0, 6).join(', ')}`,
    });
  }
  if (hasFrameworkSource) {
    signals.push({
      code: 'framework_source_present',
      label: 'Framework source files present',
      detail: 'Found src/ module files or framework build configuration.',
    });
  }

  const rootIndex = byPath.get(PLAIN_HTML_PATH);
  const entryCandidate =
    (input.entry ? normalizeRecoveryPath(input.entry) : undefined) ??
    COMMON_ENTRY_CANDIDATES.find((candidate) => byPath.has(candidate));

  let starterMatch: 'exact' | 'normalized' | 'none' = 'none';
  let missingRootIndex = false;
  let missingExpectedEntry = false;
  let brokenModuleEntry = false;
  let missingEntryReason: string | null = null;

  if (!rootIndex) {
    const expectsRootIndex =
      pkgInfo.hasVite ||
      Boolean(input.entry && /\.(tsx|jsx|ts|js|vue)$/i.test(input.entry)) ||
      files.some((f) => /vite\.config\./i.test(f.path));
    if (expectsRootIndex) {
      missingRootIndex = true;
      affectedPaths.push(PLAIN_HTML_PATH);
      missingEntryReason = 'Root index.html is missing from this Vite/SPA project.';
      signals.push({
        code: 'missing_root_index',
        label: 'Root index.html missing',
        detail: missingEntryReason,
      });
    }
  } else {
    starterMatch = matchesDefaultStarterHtml(rootIndex.content);
    if (starterMatch === 'exact') {
      affectedPaths.push(PLAIN_HTML_PATH);
      signals.push({
        code: 'exact_default_starter_html',
        label: 'Root index.html matches default starter',
        detail: 'Exact match with GB Coder DEFAULT_STARTER_HTML template fingerprint.',
      });
    } else if (starterMatch === 'normalized') {
      affectedPaths.push(PLAIN_HTML_PATH);
      signals.push({
        code: 'normalized_default_starter_html',
        label: 'Root index.html matches normalized default starter',
        detail: 'Normalized content matches GB Coder DEFAULT_STARTER_HTML fingerprint.',
      });
    }

    const moduleRefs = extractModuleScriptRefs(rootIndex.content);
    if (entryCandidate && byPath.has(entryCandidate)) {
      if (moduleRefs.length === 0) {
        missingExpectedEntry = true;
        missingEntryReason = `Root index.html does not load expected module entry "${entryCandidate}".`;
        signals.push({
          code: 'missing_expected_entry',
          label: 'Module entry reference missing',
          detail: missingEntryReason,
        });
      } else {
        const localRefs = moduleRefs
          .map(resolveScriptRefPath)
          .filter((ref): ref is string => Boolean(ref));
        const hasValidTarget = localRefs.some((ref) => byPath.has(ref));
        if (localRefs.length > 0 && !hasValidTarget) {
          brokenModuleEntry = true;
          missingEntryReason = `Root index.html references missing module(s): ${localRefs.join(', ')}.`;
          signals.push({
            code: 'broken_module_entry',
            label: 'Module entry target missing',
            detail: missingEntryReason,
          });
        }
      }
    }
  }

  // Flag potential starter companion files separately; never delete automatically.
  for (const cssPath of COMPANION_CSS_PATHS) {
    const file = byPath.get(cssPath);
    if (!file) continue;
    if (matchesDefaultStarterCss(file.content) && !isCompanionReferencedInProject(cssPath, files)) {
      suspectedInjectedFiles.push({
        path: cssPath,
        kind: 'css',
        exactStarterMatch: true,
        reason: 'Matches GB Coder default starter CSS and is not referenced by project sources.',
      });
    }
  }
  for (const jsPath of COMPANION_JS_PATHS) {
    const file = byPath.get(jsPath);
    if (!file) continue;
    if (matchesDefaultStarterJs(file.content) && !isCompanionReferencedInProject(jsPath, files)) {
      suspectedInjectedFiles.push({
        path: jsPath,
        kind: 'js',
        exactStarterMatch: true,
        reason: 'Matches GB Coder default starter JS and is not referenced by project sources.',
      });
    }
  }

  if (suspectedInjectedFiles.length > 0) {
    signals.push({
      code: 'starter_companion_present',
      label: 'Possible starter companion files',
      detail: `Review manually (never auto-deleted): ${suspectedInjectedFiles.map((f) => f.path).join(', ')}`,
    });
  }

  if (input.importSource) {
    signals.push({
      code: 'import_provenance_present',
      label: 'Import provenance available',
      detail: `Imported via ${input.importSource.provider} (${input.importSource.importKind}).`,
    });
  }
  if (input.hasVerifiedHistory) {
    signals.push({
      code: 'history_available',
      label: 'Local history available',
      detail: 'Project checkpoints or snapshots exist for comparison.',
    });
  }

  const starterDetected = starterMatch !== 'none';
  const detected =
    (starterDetected && hasFrameworkEvidence) ||
    (missingRootIndex && (hasFrameworkManifest || isDeclaredFramework)) ||
    (suspectedInjectedFiles.length > 0 && (missingExpectedEntry || brokenModuleEntry));

  let confidence: ContaminationReport['confidence'] = 'none';
  let severity: ContaminationReport['severity'] = 'none';
  let summary = 'No starter-template contamination detected.';

  if (detected) {
    if (starterDetected && (hasFrameworkManifest || hasFrameworkSource)) {
      confidence = 'high';
      severity = 'high';
      summary = 'Root index.html matches the GB Coder default starter inside a framework project.';
    } else if (missingRootIndex) {
      confidence = 'high';
      severity = 'high';
      summary = 'Framework project is missing its root index.html entry file.';
    } else {
      confidence = 'medium';
      severity = 'warning';
      summary = 'Framework entry references appear damaged alongside default starter companion files.';
    }
  }

  const frameworkHint = pkgInfo.frameworkDeps.includes('react')
    ? 'React'
    : pkgInfo.frameworkDeps.includes('vue')
      ? 'Vue'
      : pkgInfo.frameworkDeps.includes('svelte')
        ? 'Svelte'
        : isDeclaredFramework
          ? input.projectType === 'react'
            ? 'React'
            : 'Vue'
          : pkgInfo.hasVite
            ? 'Vite'
            : null;

  return {
    detected,
    severity,
    confidence,
    summary,
    signals,
    affectedPaths: Array.from(new Set(affectedPaths)),
    suspectedInjectedFiles,
    hasFrameworkManifest,
    hasFrameworkSource,
    frameworkHint,
    missingEntryReason,
  };
};

/**
 * Loads available local recovery sources in strict priority order:
 * 1. Verified project checkpoints & matching legacy snapshots
 * 2. Local Git commits (when initialized)
 * (User-selected local folders and backups are loaded explicitly via UI pickers.)
 */
export const listLocalRecoverySources = async (
  projectId: string,
  currentFiles: ProjectFile[],
): Promise<RecoverySourceOption[]> => {
  const options: RecoverySourceOption[] = [];
  const currentPaths = new Set(currentFiles.map((f) => normalizeRecoveryPath(f.path)));

  // Priority 1: Verified Project Checkpoints
  try {
    const checkpoints = await checkpointStore.listCheckpoints(projectId);
    for (const cp of checkpoints.slice(0, 12)) {
      try {
        const files = await checkpointStore.readCheckpointFiles(projectId, cp.id);
        if (files.length === 0) continue;
        const cpReport = detectProjectContamination({
          projectId,
          projectType: 'plain',
          files,
        });
        options.push({
          id: `checkpoint:${cp.id}`,
          kind: 'checkpoint',
          priority: 1,
          label: cp.name || 'Project Checkpoint',
          detail: `${files.length} files (${cp.trigger})`,
          timestamp: cp.createdAt,
          isCleanCandidate: !cpReport.detected,
          checkpointId: cp.id,
          files,
        });
      } catch {
        // Skip unreadable checkpoint records
      }
    }
  } catch {
    // Checkpoint DB may be unavailable in restricted contexts
  }

  // Priority 1b: Legacy snapshots with substantial path overlap
  try {
    const snapshots = snapshotService.getSnapshots();
    for (const snap of snapshots) {
      const snapFiles = snap.projectState?.project?.files ?? [];
      if (snapFiles.length === 0) continue;
      let shared = 0;
      for (const f of snapFiles) {
        if (currentPaths.has(normalizeRecoveryPath(f.path))) shared += 1;
      }
      const denom = Math.max(1, Math.min(currentPaths.size || snapFiles.length, snapFiles.length));
      if (shared / denom < 0.5) continue;
      const snapReport = detectProjectContamination({
        projectId,
        projectType: snap.projectState.project.projectType,
        entry: snap.projectState.project.entry,
        files: snapFiles,
      });
      options.push({
        id: `snapshot:${snap.id}`,
        kind: 'snapshot',
        priority: 2,
        label: `Snapshot: ${snap.name}`,
        detail: `${snapFiles.length} files (${shared} matching paths)`,
        timestamp: Date.parse(snap.timestamp) || undefined,
        isCleanCandidate: !snapReport.detected,
        snapshotId: snap.id,
        files: snapFiles,
      });
    }
  } catch {
    // Snapshot storage unavailable
  }

  // Priority 2: Local Git commits
  try {
    const initialized = await isRepositoryInitialized(projectId);
    if (initialized) {
      const commits = await getGitLog(projectId, 10);
      for (const commit of commits) {
        options.push({
          id: `git:${commit.sha}`,
          kind: 'git',
          priority: 3,
          label: `Git ${commit.shortSha}: ${commit.message.slice(0, 48)}`,
          detail: `Local Git commit (${new Date(commit.timestamp).toLocaleString()})`,
          timestamp: commit.timestamp,
          commitSha: commit.sha,
        });
      }
    }
  } catch {
    // Local Git unavailable
  }

  return options.sort((a, b) => {
    if (a.isCleanCandidate !== b.isCleanCandidate) {
      return a.isCleanCandidate ? -1 : 1;
    }
    if (a.priority !== b.priority) return a.priority - b.priority;
    return (b.timestamp ?? 0) - (a.timestamp ?? 0);
  });
};

export const loadRecoverySourceFiles = async (
  projectId: string,
  source: RecoverySourceOption,
): Promise<ProjectFile[]> => {
  if (source.files && source.files.length > 0) return source.files;
  if (source.kind === 'checkpoint' && source.checkpointId) {
    return checkpointStore.readCheckpointFiles(projectId, source.checkpointId);
  }
  if (source.kind === 'git' && source.commitSha) {
    return readFilesAtCommit(projectId, source.commitSha);
  }
  return [];
};

/**
 * Loads a user-selected local folder FileList through the standard import engine
 * (single outer prefix stripped, skipped dirs excluded, nested paths preserved).
 */
export const loadRecoverySourceFromFolder = async (
  fileList: FileList | File[],
): Promise<RecoverySourceOption> => {
  const files = Array.from(fileList);
  if (files.length === 0) {
    throw new Error('No files were selected from the folder.');
  }
  const plan = await buildImportPlan({ files });
  if (plan.result.files.length === 0) {
    throw new Error('Selected folder contained no readable source files.');
  }
  const folderReport = detectProjectContamination({
    projectType: plan.result.projectType,
    entry: plan.result.entry,
    files: plan.result.files,
  });
  return {
    id: `local-folder:${Date.now()}`,
    kind: 'local-folder',
    priority: 4,
    label: `Local folder: ${plan.sourceName}`,
    detail: `${plan.result.files.length} source files (${plan.skipped.reduce((n, g) => n + g.entries, 0)} skipped)`,
    timestamp: Date.now(),
    isCleanCandidate: !folderReport.detected,
    files: plan.result.files,
  };
};

/**
 * Loads a user-selected ZIP archive or JSON backup file without modifying storage.
 */
export const loadRecoverySourceFromBackupFile = async (
  file: File,
): Promise<RecoverySourceOption> => {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.json')) {
    const raw = await file.text();
    const parsed = JSON.parse(raw) as {
      currentSession?: { project?: { files?: ProjectFile[]; projectType?: ProjectType; entry?: string } };
      project?: { files?: ProjectFile[]; projectType?: ProjectType; entry?: string };
      files?: ProjectFile[];
    };
    const extracted =
      parsed.currentSession?.project?.files ??
      parsed.project?.files ??
      parsed.files;
    if (!Array.isArray(extracted) || extracted.length === 0) {
      throw new Error('Backup JSON does not contain a readable project file list.');
    }
    const cleanFiles: ProjectFile[] = extracted
      .filter((f): f is ProjectFile => Boolean(f && typeof f.path === 'string' && typeof f.content === 'string'))
      .map((f) => ({
        path: normalizeRecoveryPath(f.path),
        content: f.content,
        language: f.language ?? languageForPath(f.path),
        encoding: f.encoding,
      }));
    const report = detectProjectContamination({
      projectType: parsed.currentSession?.project?.projectType ?? parsed.project?.projectType ?? 'plain',
      entry: parsed.currentSession?.project?.entry ?? parsed.project?.entry,
      files: cleanFiles,
    });
    return {
      id: `backup-file:${Date.now()}`,
      kind: 'backup-file',
      priority: 5,
      label: `Backup JSON: ${file.name}`,
      detail: `${cleanFiles.length} files`,
      timestamp: file.lastModified || Date.now(),
      isCleanCandidate: !report.detected,
      files: cleanFiles,
    };
  }

  const plan = await buildImportPlan({ files: [file] });
  if (plan.result.files.length === 0) {
    throw new Error('Selected backup archive contained no readable source files.');
  }
  const report = detectProjectContamination({
    projectType: plan.result.projectType,
    entry: plan.result.entry,
    files: plan.result.files,
  });
  return {
    id: `backup-file:${Date.now()}`,
    kind: 'backup-file',
    priority: 5,
    label: `Backup archive: ${file.name}`,
    detail: `${plan.result.files.length} files`,
    timestamp: file.lastModified || Date.now(),
    isCleanCandidate: !report.detected,
    files: plan.result.files,
  };
};

/**
 * Compares current stored files against a recovery candidate by normalized
 * relative path and SHA-256 content hash. Preselects ONLY confidently
 * identified damaged or missing entry files so unrelated user edits survive.
 */
export const buildRecoveryComparisonPlan = async (
  currentFiles: ProjectFile[],
  candidateFiles: ProjectFile[],
  source: RecoverySourceOption,
  report: ContaminationReport,
): Promise<RecoveryComparisonPlan> => {
  const currentMap = new Map<string, ProjectFile>();
  for (const file of currentFiles) {
    currentMap.set(normalizeRecoveryPath(file.path), file);
  }
  const candidateMap = new Map<string, ProjectFile>();
  for (const file of candidateFiles) {
    candidateMap.set(normalizeRecoveryPath(file.path), file);
  }

  const allPaths = Array.from(new Set([...currentMap.keys(), ...candidateMap.keys()])).sort((a, b) =>
    a.localeCompare(b),
  );
  const suspectedByPath = new Map(
    report.suspectedInjectedFiles.map((s) => [normalizeRecoveryPath(s.path), s]),
  );
  const affectedSet = new Set(report.affectedPaths.map(normalizeRecoveryPath));

  const entries: RecoveryFileDiffEntry[] = [];
  const suspectedInjected: RecoveryFileDiffEntry[] = [];
  const baselineHashes: Record<string, string | null> = {};
  let overlapCount = 0;

  for (const path of allPaths) {
    const cur = currentMap.get(path) ?? null;
    const cand = candidateMap.get(path) ?? null;
    const curHash = cur ? await sha256Hex(cur.content) : null;
    const candHash = cand ? await sha256Hex(cand.content) : null;
    baselineHashes[path] = curHash;

    if (cur && cand) overlapCount += 1;

    if (cur && cand && curHash === candHash) {
      entries.push({
        path,
        status: 'unchanged',
        preselected: false,
        ambiguous: false,
        reason: 'Matches candidate content.',
        currentContent: cur.content,
        candidateContent: cand.content,
        currentHash: curHash,
        candidateHash: candHash,
        currentLanguage: cur.language,
        candidateLanguage: cand.language,
        isSuspectedRemoval: false,
      });
      continue;
    }

    if (cur && !cand) {
      const suspected = suspectedByPath.get(path);
      if (suspected) {
        suspectedInjected.push({
          path,
          status: 'suspected_injected_starter',
          preselected: false,
          ambiguous: false,
          reason: suspected.reason,
          currentContent: cur.content,
          candidateContent: null,
          currentHash: curHash,
          candidateHash: null,
          currentLanguage: cur.language,
          candidateLanguage: cur.language,
          isSuspectedRemoval: true,
        });
      } else {
        entries.push({
          path,
          status: 'current_only',
          preselected: false,
          ambiguous: false,
          reason: 'Exists only in current project; preserved by default.',
          currentContent: cur.content,
          candidateContent: null,
          currentHash: curHash,
          candidateHash: null,
          currentLanguage: cur.language,
          candidateLanguage: cur.language,
          isSuspectedRemoval: false,
        });
      }
      continue;
    }

    if (!cur && cand) {
      const isMissingEntry = affectedSet.has(path) || (path === PLAIN_HTML_PATH && report.detected);
      entries.push({
        path,
        status: isMissingEntry ? 'missing_entry' : 'candidate_only',
        preselected: isMissingEntry && matchesDefaultStarterHtml(cand.content) === 'none',
        ambiguous: isMissingEntry && matchesDefaultStarterHtml(cand.content) !== 'none',
        reason: isMissingEntry
          ? 'Missing entry file found in recovery source.'
          : 'Present in recovery source but missing in current project.',
        currentContent: null,
        candidateContent: cand.content,
        currentHash: null,
        candidateHash: candHash,
        currentLanguage: cand.language,
        candidateLanguage: cand.language,
        isSuspectedRemoval: false,
      });
      continue;
    }

    // Both exist and hashes differ
    if (cur && cand) {
      const isCurStarter =
        path === PLAIN_HTML_PATH && matchesDefaultStarterHtml(cur.content) !== 'none';
      const isCandStarter =
        path === PLAIN_HTML_PATH && matchesDefaultStarterHtml(cand.content) !== 'none';

      if (isCurStarter && !isCandStarter) {
        entries.push({
          path,
          status: 'damaged_match',
          preselected: true,
          ambiguous: false,
          reason: 'Current file matches default starter; candidate provides original project entry.',
          currentContent: cur.content,
          candidateContent: cand.content,
          currentHash: curHash,
          candidateHash: candHash,
          currentLanguage: cur.language,
          candidateLanguage: cand.language,
          isSuspectedRemoval: false,
        });
      } else if (isCandStarter) {
        entries.push({
          path,
          status: 'ambiguous_conflict',
          preselected: false,
          ambiguous: true,
          reason: 'Candidate file itself matches default starter template; skipped by default.',
          currentContent: cur.content,
          candidateContent: cand.content,
          currentHash: curHash,
          candidateHash: candHash,
          currentLanguage: cur.language,
          candidateLanguage: cand.language,
          isSuspectedRemoval: false,
        });
      } else if (affectedSet.has(path) && report.detected) {
        entries.push({
          path,
          status: 'damaged_match',
          preselected: true,
          ambiguous: false,
          reason: 'Flagged entry file differs from candidate.',
          currentContent: cur.content,
          candidateContent: cand.content,
          currentHash: curHash,
          candidateHash: candHash,
          currentLanguage: cur.language,
          candidateLanguage: cand.language,
          isSuspectedRemoval: false,
        });
      } else {
        entries.push({
          path,
          status: 'modified_user_file',
          preselected: false,
          ambiguous: false,
          reason: 'Differs from candidate; preserved by default to protect newer edits.',
          currentContent: cur.content,
          candidateContent: cand.content,
          currentHash: curHash,
          candidateHash: candHash,
          currentLanguage: cur.language,
          candidateLanguage: cand.language,
          isSuspectedRemoval: false,
        });
      }
    }
  }

  const denom = Math.max(1, Math.min(currentMap.size || 1, candidateMap.size || 1));
  const overlapRatio = overlapCount / denom;
  const lowOverlapWarning =
    overlapRatio < 0.25 && candidateMap.size > 0 && currentMap.size > 0
      ? `Only ${overlapCount} path(s) match between the current project (${currentMap.size} files) and this candidate (${candidateMap.size} files). Confirm you selected the matching project source before applying.`
      : null;

  const changedCount = entries.filter((e) => e.status !== 'unchanged').length;
  const damagedCount = entries.filter(
    (e) => e.status === 'damaged_match' || e.status === 'missing_entry',
  ).length;

  return {
    source,
    entries,
    suspectedInjected,
    overlapCount,
    overlapRatio,
    lowOverlapWarning,
    baselineHashes,
    changedCount,
    damagedCount,
  };
};

/**
 * Applies approved recovery changes atomically with:
 * 1. Fresh IndexedDB read and SHA-256 baseline revalidation (concurrent-edit safety)
 * 2. Mandatory verified pre-repair checkpoint (aborts safely if backup fails)
 * 3. Single-transaction IndexedDB commit via saveProjectFiles
 * 4. Readback SHA-256 verification and automatic rollback on mismatch
 */
export const applyProjectRecovery = async (options: {
  projectId: string;
  plan: RecoveryComparisonPlan;
  selectedPaths: string[];
  selectedRemovals?: string[];
  inferredProjectType?: ProjectType;
  inferredEntry?: string;
}): Promise<RecoveryApplyResult> => {
  const { projectId, plan } = options;
  const selectedRestoreSet = new Set(options.selectedPaths.map(normalizeRecoveryPath));
  const selectedRemovalSet = new Set((options.selectedRemovals ?? []).map(normalizeRecoveryPath));

  if (selectedRestoreSet.size === 0 && selectedRemovalSet.size === 0) {
    return { ok: false, error: 'Select at least one file to restore or remove.' };
  }

  // Only allow removals explicitly listed as suspected injected starter files.
  const allowedRemovalSet = new Set(plan.suspectedInjected.map((e) => e.path));
  for (const rem of selectedRemovalSet) {
    if (!allowedRemovalSet.has(rem)) {
      return { ok: false, error: `Removal blocked: "${rem}" is not a confirmed suspected starter file.` };
    }
  }

  // Step 1: Read latest stored files and verify no concurrent modifications occurred.
  const currentDbFiles = await readProjectFiles(projectId);
  const currentDbMap = new Map(
    currentDbFiles.map((f) => [normalizeRecoveryPath(f.path), f]),
  );

  const conflicts: string[] = [];
  const pathsToCheck = new Set([...selectedRestoreSet, ...selectedRemovalSet]);
  for (const path of pathsToCheck) {
    const expectedHash = plan.baselineHashes[path] ?? null;
    const actualFile = currentDbMap.get(path) ?? null;
    const actualHash = actualFile ? await sha256Hex(actualFile.content) : null;
    if (expectedHash !== actualHash) {
      conflicts.push(path);
    }
  }
  if (conflicts.length > 0) {
    return {
      ok: false,
      conflicts,
      error: `Recovery aborted: ${conflicts.join(', ')} changed since comparison. Refresh the comparison and review again.`,
    };
  }

  // Step 2: Create and verify restorable pre-repair checkpoint BEFORE any write.
  let checkpointId: string;
  try {
    const cpResult = await checkpointStore.createCheckpoint({
      projectId,
      name: `Pre-recovery backup (${new Date().toLocaleTimeString()})`,
      description: `Automatic verified backup before applying recovery from ${plan.source.label}.`,
      trigger: 'auto:pre-restore',
      excludeSensitive: false,
      skipIfUnchanged: false,
      protected: true,
      files: currentDbFiles.map((f) => ({
        path: f.path,
        content: f.content,
        encoding: f.encoding === 'base64' ? 'base64' : 'utf-8',
        language: f.language,
      })),
    });
    checkpointId = cpResult.checkpoint.id;

    // Verify checkpoint readback matches current IndexedDB bytes.
    const backupFiles = await checkpointStore.readCheckpointFiles(projectId, checkpointId);
    if (backupFiles.length !== currentDbFiles.length) {
      throw new Error(
        `Backup file count mismatch (expected ${currentDbFiles.length}, got ${backupFiles.length}).`,
      );
    }
    const backupMap = new Map(backupFiles.map((f) => [normalizeRecoveryPath(f.path), f]));
    for (const orig of currentDbFiles) {
      const norm = normalizeRecoveryPath(orig.path);
      const copy = backupMap.get(norm);
      if (!copy) throw new Error(`Backup missing file "${norm}".`);
      const origHash = await sha256Hex(orig.content);
      const copyHash = await sha256Hex(copy.content);
      if (origHash !== copyHash) {
        throw new Error(`Backup hash verification failed for "${norm}".`);
      }
    }
  } catch (err) {
    return {
      ok: false,
      error: `Recovery aborted because pre-repair checkpoint verification failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // Step 3: Build next file set preserving all unselected files verbatim.
  const entryMap = new Map(plan.entries.map((e) => [e.path, e]));
  const nextMap = new Map(currentDbMap);
  const updatedPaths: string[] = [];
  const removedPaths: string[] = [];

  for (const path of selectedRestoreSet) {
    const diffEntry = entryMap.get(path);
    if (!diffEntry || diffEntry.candidateContent === null) continue;
    const existing = nextMap.get(path);
    nextMap.set(path, {
      path,
      content: diffEntry.candidateContent,
      language: existing?.language ?? diffEntry.candidateLanguage ?? languageForPath(path),
      encoding: existing?.encoding,
    });
    updatedPaths.push(path);
  }

  for (const rem of selectedRemovalSet) {
    if (nextMap.delete(rem)) {
      removedPaths.push(rem);
    }
  }

  const nextFiles = Array.from(nextMap.values());
  const baselineSnapshot = snapshotOf(currentDbFiles);

  // Step 4: Atomic IndexedDB commit via saveProjectFiles.
  const saveRes = await saveProjectFiles(projectId, nextFiles, baselineSnapshot);
  if (!saveRes.persisted) {
    return {
      ok: false,
      checkpointId,
      conflicts: saveRes.conflicts,
      error:
        saveRes.conflicts && saveRes.conflicts.length > 0
          ? `Recovery blocked by concurrent edits: ${saveRes.conflicts.join(', ')}.`
          : saveRes.projectMissing
            ? 'Recovery blocked: project no longer exists in storage.'
            : 'Recovery write failed; original project files remain unchanged.',
    };
  }

  // Step 5: Verify readback hashes; rollback from original snapshot on mismatch.
  try {
    const afterFiles = await readProjectFiles(projectId);
    const afterMap = new Map(afterFiles.map((f) => [normalizeRecoveryPath(f.path), f]));
    for (const path of updatedPaths) {
      const expected = nextMap.get(path);
      const actual = afterMap.get(path);
      if (!expected || !actual) {
        throw new Error(`Readback missing restored file "${path}".`);
      }
      const expHash = await sha256Hex(expected.content);
      const actHash = await sha256Hex(actual.content);
      if (expHash !== actHash) {
        throw new Error(`Readback hash mismatch for "${path}".`);
      }
    }
    for (const rem of removedPaths) {
      if (afterMap.has(rem)) {
        throw new Error(`Removed file "${rem}" still present after write.`);
      }
    }
  } catch (err) {
    await saveProjectFiles(projectId, currentDbFiles, snapshotOf(nextFiles)).catch(() => {});
    return {
      ok: false,
      checkpointId,
      error: `Recovery readback verification failed and changes were rolled back: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // Step 6: Promote stored projectType/entry only if upgrading plain -> framework safely.
  let updatedRecord: ProjectRecord | null = null;
  try {
    const existingRecord = await getProject(projectId);
    if (
      existingRecord &&
      options.inferredProjectType &&
      existingRecord.projectType === 'plain' &&
      options.inferredProjectType !== 'plain'
    ) {
      updatedRecord = await updateProject(projectId, {
        projectType: options.inferredProjectType,
        ...(options.inferredEntry ? { entry: options.inferredEntry } : {}),
      });
    } else {
      updatedRecord = existingRecord;
    }
  } catch {
    // Non-fatal metadata refresh
  }

  return {
    ok: true,
    checkpointId,
    updatedPaths,
    removedPaths,
    nextFiles,
    updatedRecord,
  };
};

/**
 * Restores a project back to a verified pre-repair recovery checkpoint.
 */
export const rollbackProjectRecovery = async (
  projectId: string,
  checkpointId: string,
): Promise<{ ok: boolean; error?: string; files?: ProjectFile[] }> => {
  try {
    const checkpointFiles = await checkpointStore.readCheckpointFiles(projectId, checkpointId);
    if (checkpointFiles.length === 0) {
      return { ok: false, error: 'Pre-recovery checkpoint contains no files.' };
    }
    const currentFiles = await readProjectFiles(projectId);
    const saveRes = await saveProjectFiles(
      projectId,
      checkpointFiles,
      snapshotOf(currentFiles),
    );
    if (!saveRes.persisted) {
      return {
        ok: false,
        error:
          saveRes.conflicts && saveRes.conflicts.length > 0
            ? `Rollback blocked by concurrent edits: ${saveRes.conflicts.join(', ')}.`
            : 'Rollback write failed.',
      };
    }
    const verified = await readProjectFiles(projectId);
    if (verified.length !== checkpointFiles.length) {
      return { ok: false, error: 'Rollback readback file count mismatch.' };
    }
    return { ok: true, files: verified };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Rollback failed.',
    };
  }
};
