/**
 * Non-destructive Legacy Project Migration System (Phase 04).
 *
 * Handles existing `editorStyle === 'plain'` projects in `gb-coder-projects-db`
 * and cloud records safely as GB Coder transitions to a single VS Code IDE:
 * - Detects legacy plain projects without altering user data automatically.
 * - Converts legacy 3-buffer HTML/CSS/JS workspaces (including template HTML
 *   fragments) into self-contained HTML5 file workspaces while preserving all
 *   extra files, binary assets, names, metadata, snapshots, and timestamps.
 * - Stores pre-migration rollback backups so conversions are recoverable.
 * - Exports ZIP archives and portable JSON backups compatible with Standalone
 *   Static Editor's import flows.
 */

import {
  PLAIN_CSS_PATH,
  PLAIN_HTML_PATH,
  PLAIN_JS_PATH,
  ProjectFile,
  ProjectType,
  languageForPath,
} from '../../types/files';
import { Snapshot, snapshotService } from '../snapshotService';
import {
  ProjectRecord,
  getProject,
  migrateProjectRecordToVSCode,
  readProjectFiles,
  restoreProject,
  saveProjectFiles,
} from './projectDatabase';

export const LEGACY_MIGRATION_BACKUP_KEY = 'gb-coder-legacy-migration-backups';
const MAX_ROLLBACK_ENTRIES = 10;

export interface LegacyMigrationRollbackEntry {
  projectId: string;
  migratedAt: string;
  originalRecord: ProjectRecord;
  originalFiles: ProjectFile[];
}

export interface LegacyMigrationResult {
  ok: boolean;
  status: 'migrated' | 'already_vscode' | 'incompatible' | 'failed';
  record?: ProjectRecord;
  files?: ProjectFile[];
  converted?: boolean;
  reason?: string;
}

export interface PortableStaticEditorBackup {
  version: 1;
  exportDate: string;
  source: 'gb-coder-legacy-migration';
  projectMetadata: {
    id: string;
    name: string;
    projectType: ProjectType;
    editorStyle: ProjectRecord['editorStyle'];
    entry?: string;
    createdAt: number;
    lastOpenedAt: number;
  };
  currentSession: {
    project: {
      projectType: ProjectType;
      entry?: string;
      files: ProjectFile[];
    };
    openPaths: string[];
    activePath: string | null;
    externalLibraries: unknown[];
  };
  snapshots: Snapshot[];
}

export const isLegacyPlainProject = (record: Pick<ProjectRecord, 'editorStyle'>): boolean =>
  record.editorStyle === 'plain';

export const detectLegacyPlainProjects = (records: ProjectRecord[]): ProjectRecord[] =>
  records.filter(isLegacyPlainProject);

const hasDangerousPath = (path: string): boolean => {
  const normalized = path.replace(/\\/g, '/').trim();
  if (!normalized || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    return true;
  }
  return normalized.split('/').some((seg) => seg === '..');
};

export const isCompatibleLegacyProject = (
  record: ProjectRecord | null,
  files: ProjectFile[],
): { compatible: boolean; reason?: string } => {
  if (!record) {
    return { compatible: false, reason: 'Project record was not found in local storage.' };
  }
  const type = record.projectType;
  if (type !== 'plain' && type !== 'react' && type !== 'vue') {
    return { compatible: false, reason: `Unsupported project type "${String(type)}".` };
  }
  for (const file of files) {
    if (!file || typeof file.path !== 'string' || typeof file.content !== 'string') {
      return { compatible: false, reason: 'One or more project file records are corrupted.' };
    }
    if (hasDangerousPath(file.path)) {
      return { compatible: false, reason: `Unsafe file path "${file.path}" blocks automatic conversion.` };
    }
  }
  return { compatible: true };
};

const escapeHtmlText = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const linksAsset = (html: string, filename: string, kind: 'css' | 'js'): boolean => {
  const escaped = filename.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (kind === 'css') {
    return new RegExp(`<link\\b[^>]*href=["'](?:\\.\\/)?${escaped}["']`, 'i').test(html);
  }
  return new RegExp(`<script\\b[^>]*src=["'](?:\\.\\/)?${escaped}["']`, 'i').test(html);
};

const injectTagIntoHead = (html: string, tag: string): string => {
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `  ${tag}\n</head>`);
  }
  if (/<body\b[^>]*>/i.test(html)) {
    return html.replace(/<body\b[^>]*>/i, (match) => `<head>\n  ${tag}\n</head>\n${match}`);
  }
  return `${tag}\n${html}`;
};

const injectTagIntoBodyEnd = (html: string, tag: string): string => {
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, `  ${tag}\n</body>`);
  }
  return `${html}\n${tag}`;
};

/**
 * Adapts plain HTML/CSS/JS buffers or legacy plain projects into a runnable
 * file-based static workspace without losing existing files or binary assets.
 */
export const convertLegacyPlainFilesToWorkspace = (
  files: ProjectFile[],
  options?: { projectName?: string; projectType?: ProjectType },
): { files: ProjectFile[]; converted: boolean; summary: string } => {
  const projectType = options?.projectType ?? 'plain';
  const copied = files.map((file) => ({
    ...file,
    path: file.path.replace(/\\/g, '/').replace(/^\/+/, ''),
    language: file.language || languageForPath(file.path),
  }));

  if (projectType === 'react' || projectType === 'vue') {
    return {
      files: copied,
      converted: false,
      summary: `Preserved ${projectType} workspace files.`,
    };
  }

  const hasManifest = copied.some((f) => f.path.toLowerCase() === 'package.json');
  if (hasManifest) {
    return {
      files: copied,
      converted: false,
      summary: 'Preserved existing package.json workspace.',
    };
  }

  if (copied.length === 0) {
    const title = escapeHtmlText(options?.projectName || 'GB Coder Project');
    return {
      files: [
        {
          path: PLAIN_HTML_PATH,
          language: 'html',
          content: `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <link rel="stylesheet" href="./${PLAIN_CSS_PATH}">
</head>
<body>
  <main>
    <h1>${title}</h1>
    <p>Start editing HTML, CSS, and JavaScript in the IDE.</p>
  </main>
  <script src="./${PLAIN_JS_PATH}"></script>
</body>
</html>
`,
        },
        {
          path: PLAIN_CSS_PATH,
          language: 'css',
          content: `body {\n  font-family: system-ui, -apple-system, sans-serif;\n  margin: 0;\n  padding: 2rem;\n}\n`,
        },
        {
          path: PLAIN_JS_PATH,
          language: 'javascript',
          content: `console.log('Static workspace ready');\n`,
        },
      ],
      converted: true,
      summary: 'Seeded runnable static files for empty legacy project.',
    };
  }

  const htmlIdx = copied.findIndex((f) => f.path.toLowerCase() === PLAIN_HTML_PATH);
  if (htmlIdx === -1) {
    return {
      files: copied,
      converted: false,
      summary: 'No index.html found; kept multi-file static assets unchanged.',
    };
  }

  const cssFile = copied.find((f) => f.path.toLowerCase() === PLAIN_CSS_PATH);
  const jsFile = copied.find((f) => f.path.toLowerCase() === PLAIN_JS_PATH);
  const originalHtml = copied[htmlIdx].content;
  const trimmed = originalHtml.trim();

  const needsCssLink = Boolean(cssFile && cssFile.content.trim().length > 0 && !linksAsset(originalHtml, cssFile.path, 'css'));
  const needsJsScript = Boolean(jsFile && jsFile.content.trim().length > 0 && !linksAsset(originalHtml, jsFile.path, 'js'));
  const isFullDocument = /^<!doctype\b/i.test(trimmed) || /<html\b/i.test(trimmed);

  let nextHtml = originalHtml;
  if (!isFullDocument) {
    const title = escapeHtmlText(options?.projectName || 'GB Coder Project');
    const cssTag = needsCssLink && cssFile ? `\n  <link rel="stylesheet" href="./${cssFile.path}">` : '';
    const jsTag = needsJsScript && jsFile ? `\n  <script src="./${jsFile.path}"></script>` : '';
    nextHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>${cssTag}
</head>
<body>
${originalHtml}${jsTag}
</body>
</html>
`;
  } else {
    if (needsCssLink && cssFile) {
      nextHtml = injectTagIntoHead(nextHtml, `<link rel="stylesheet" href="./${cssFile.path}">`);
    }
    if (needsJsScript && jsFile) {
      nextHtml = injectTagIntoBodyEnd(nextHtml, `<script src="./${jsFile.path}"></script>`);
    }
  }

  if (nextHtml === originalHtml) {
    return {
      files: copied,
      converted: false,
      summary: 'Static workspace is already runnable.',
    };
  }

  const nextFiles = copied.map((file, idx) =>
    idx === htmlIdx ? { ...file, content: nextHtml } : file,
  );
  return {
    files: nextFiles,
    converted: true,
    summary: 'Linked static assets into runnable HTML5 document.',
  };
};

/**
 * Verifies every original asset and path survived conversion safely before metadata updates.
 */
export const verifyConvertedWorkspace = (
  originalFiles: ProjectFile[],
  convertedFiles: ProjectFile[],
  projectType: ProjectType,
): boolean => {
  if (!Array.isArray(convertedFiles) || convertedFiles.length === 0) return false;

  const convertedByPath = new Map(
    convertedFiles.map((f) => [f.path.replace(/\\/g, '/').replace(/^\/+/, ''), f]),
  );

  for (const orig of originalFiles) {
    const key = orig.path.replace(/\\/g, '/').replace(/^\/+/, '');
    const next = convertedByPath.get(key);
    if (!next) return false;
    if (orig.encoding === 'base64') {
      if (next.encoding !== 'base64' || next.content !== orig.content) return false;
    }
    if (hasDangerousPath(next.path)) return false;
  }

  if (projectType === 'plain') {
    return convertedFiles.some((f) => /\.html?$/i.test(f.path) || f.path.toLowerCase() === 'package.json');
  }
  return true;
};

const readRollbackMap = (): Record<string, LegacyMigrationRollbackEntry> => {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(LEGACY_MIGRATION_BACKUP_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, LegacyMigrationRollbackEntry>;
  } catch {
    return {};
  }
};

const writeRollbackMap = (map: Record<string, LegacyMigrationRollbackEntry>): void => {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const entries = Object.values(map)
      .sort((a, b) => b.migratedAt.localeCompare(a.migratedAt))
      .slice(0, MAX_ROLLBACK_ENTRIES);
    const trimmed = Object.fromEntries(entries.map((entry) => [entry.projectId, entry]));
    window.localStorage.setItem(LEGACY_MIGRATION_BACKUP_KEY, JSON.stringify(trimmed));
  } catch {
    // Non-fatal: quota-constrained browsers keep IndexedDB as source of truth
  }
};

export const saveMigrationRollbackBackup = (
  originalRecord: ProjectRecord,
  originalFiles: ProjectFile[],
): void => {
  const map = readRollbackMap();
  if (!map[originalRecord.id]) {
    map[originalRecord.id] = {
      projectId: originalRecord.id,
      migratedAt: new Date().toISOString(),
      originalRecord: { ...originalRecord },
      originalFiles: originalFiles.map((file) => ({ ...file })),
    };
    writeRollbackMap(map);
  }
};

export const getMigrationRollbackBackup = (
  projectId: string,
): LegacyMigrationRollbackEntry | null => {
  const map = readRollbackMap();
  return map[projectId] ?? null;
};

/**
 * Safely converts and persists a legacy `editorStyle === 'plain'` IndexedDB project
 * to `'vscode'` in an idempotent, recoverable transaction.
 */
export const migrateLegacyProjectToVSCode = async (
  projectId: string,
): Promise<LegacyMigrationResult> => {
  const record = await getProject(projectId);
  if (!record) {
    return { ok: false, status: 'incompatible', reason: 'Project does not exist.' };
  }

  const originalFiles = await readProjectFiles(projectId);
  if (record.editorStyle === 'vscode') {
    return {
      ok: true,
      status: 'already_vscode',
      record,
      files: originalFiles,
      converted: false,
    };
  }

  const compatibility = isCompatibleLegacyProject(record, originalFiles);
  if (!compatibility.compatible) {
    return {
      ok: false,
      status: 'incompatible',
      record,
      files: originalFiles,
      reason: compatibility.reason,
    };
  }

  const conversion = convertLegacyPlainFilesToWorkspace(originalFiles, {
    projectName: record.name,
    projectType: record.projectType,
  });

  if (!verifyConvertedWorkspace(originalFiles, conversion.files, record.projectType)) {
    return {
      ok: false,
      status: 'failed',
      record,
      files: originalFiles,
      reason: 'Converted workspace failed integrity verification; original project unchanged.',
    };
  }

  saveMigrationRollbackBackup(record, originalFiles);

  const updatedRecord = await migrateProjectRecordToVSCode(record.id, conversion.files);
  if (!updatedRecord) {
    return {
      ok: false,
      status: 'failed',
      record,
      files: originalFiles,
      reason: 'IndexedDB migration transaction did not commit; original project unchanged.',
    };
  }

  return {
    ok: true,
    status: 'migrated',
    record: updatedRecord,
    files: conversion.files,
    converted: conversion.converted,
  };
};

/**
 * Restores a migrated project back to its recorded pre-migration `plain` state.
 */
export const rollbackLegacyProjectMigration = async (
  projectId: string,
): Promise<{ ok: boolean; record: ProjectRecord | null; files: ProjectFile[] }> => {
  const backup = getMigrationRollbackBackup(projectId);
  if (!backup) {
    return { ok: false, record: null, files: [] };
  }

  const currentFiles = await readProjectFiles(projectId);
  const restored = await restoreProject(backup.originalRecord, backup.originalFiles);
  if (!restored) {
    return { ok: false, record: null, files: [] };
  }

  // Prune any extra seeded files added solely during migration (for example empty drafts)
  const originalPaths = new Set(backup.originalFiles.map((f) => f.path));
  const extraPaths = currentFiles.some((f) => !originalPaths.has(f.path));
  if (extraPaths) {
    const prevSnapshot = new Map(currentFiles.map((f) => [f.path, f.content]));
    await saveProjectFiles(projectId, backup.originalFiles, prevSnapshot);
  }

  const map = readRollbackMap();
  delete map[projectId];
  writeRollbackMap(map);

  return { ok: true, record: restored, files: backup.originalFiles };
};

/**
 * Builds a portable JSON backup compatible with Standalone Static Editor's
 * Settings / Snapshot import flow while preserving existing snapshots.
 */
export const buildPortableStaticEditorBackup = (
  record: ProjectRecord,
  files: ProjectFile[],
  snapshots: Snapshot[] = snapshotService.getSnapshots(),
): PortableStaticEditorBackup => {
  const openPaths = files.slice(0, 5).map((f) => f.path);
  return {
    version: 1,
    exportDate: new Date().toISOString(),
    source: 'gb-coder-legacy-migration',
    projectMetadata: {
      id: record.id,
      name: record.name,
      projectType: record.projectType,
      editorStyle: record.editorStyle,
      ...(record.entry ? { entry: record.entry } : {}),
      createdAt: record.createdAt,
      lastOpenedAt: record.lastOpenedAt,
    },
    currentSession: {
      project: {
        projectType: record.projectType,
        ...(record.entry ? { entry: record.entry } : {}),
        files,
      },
      openPaths,
      activePath: openPaths[0] ?? null,
      externalLibraries: [],
    },
    snapshots,
  };
};

export const downloadPortableStaticEditorBackup = async (
  record: ProjectRecord,
  files: ProjectFile[],
): Promise<void> => {
  const { downloadBlob, sanitizeProjectName } = await import('../projectArchiveService');
  const payload = buildPortableStaticEditorBackup(record, files);
  const json = JSON.stringify(payload, null, 2);
  const baseName = sanitizeProjectName(record.name);
  downloadBlob(json, `${baseName}-static-backup.json`, 'application/json');
};

export const exportLegacyProjectZipBlob = async (
  record: ProjectRecord,
  files: ProjectFile[],
): Promise<Blob> => {
  const { createZipBlob } = await import('../projectArchiveService');
  return createZipBlob(
    {
      projectType: record.projectType,
      entry: record.entry,
      files,
    },
    { projectName: record.name },
  );
};

export const downloadLegacyProjectZip = async (
  record: ProjectRecord,
  files: ProjectFile[],
): Promise<void> => {
  const { downloadBlob, sanitizeProjectName } = await import('../projectArchiveService');
  const blob = await exportLegacyProjectZipBlob(record, files);
  const baseName = sanitizeProjectName(record.name);
  downloadBlob(blob, `${baseName}-static.zip`);
};
