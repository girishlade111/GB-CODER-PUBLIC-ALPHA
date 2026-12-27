/**
 * Actual Project Storage Inspection, Selected-Record Export & Scoped Clearing
 * (Issue #69 / Phase 11B-FOLLOWUP).
 *
 * Original handoff scope (GB-Coder-Agent-Handoff.pdf, page 7):
 *   "Inspect permitted project storage by scope. Export selected records and
 *    confirm clearing. Verify another project's data stays intact."
 *
 * Design invariants:
 * - Explicit allowlist of typed domain-service adapters ONLY. Never enumerates
 *   arbitrary origin `localStorage` keys, IndexedDB databases, or CacheStorage.
 * - Strictly enforces `projectId` ownership at the service boundary and rejects
 *   guest-session IDs (`isGuestProjectId`) from all permanent storage scopes.
 * - Never exposes BYOK keys, auth/Supabase tokens, GitHub tokens, project env
 *   variables, or database credentials.
 * - Reuses `detectPotentialSecrets()` before exporting any record payload and
 *   excludes flagged or protected records transparently.
 * - Protected records (`project-files`, protected checkpoints, sensitive paths)
 *   cannot be exported or cleared through this tool.
 * - Never calls `localStorage.clear()` or broad database deletions.
 * - Verifies post-mutation persistence and reports exact removed/failed IDs.
 */
import { isGuestProjectId } from '../guest/guestIdentity.ts';
import { getProject, readProjectFiles, updateProject } from '../projects/projectDatabase.ts';
import { checkpointStore } from '../checkpoints/checkpointStore.ts';
import {
  clearProjectAuditHistory,
  deleteProjectAuditRun,
  listProjectAuditHistory,
} from '../audit/auditHistoryStore.ts';
import {
  deleteAiOperationsByIds,
  loadAiOperationHistory,
} from '../ai/aiOperationHistoryStore.ts';
import {
  clearProjectTabViewState,
  readProjectTabViewState,
} from '../workspace/multiProjectWorkspaceStore.ts';
import {
  listLabEntries,
  removeLabEntry,
} from './storageStateLabStore.ts';
import { detectPotentialSecrets } from '../shareExportService.ts';

export const ACTUAL_STORAGE_EXPORT_SCHEMA_VERSION = 1;

export type ActualStorageScopeId =
  | 'checkpoints'
  | 'audit-history'
  | 'ai-operations'
  | 'external-libraries'
  | 'workspace-tab-state'
  | 'lab-persisted'
  | 'project-files';

export interface ActualStorageScopeDescriptor {
  id: ActualStorageScopeId;
  label: string;
  backend: 'IndexedDB' | 'localStorage';
  storeName: string;
  description: string;
  inspectable: boolean;
  valueMode: 'metadata-only' | 'safe-preview';
  exportable: boolean;
  clearable: boolean;
  reversible: boolean;
  offlineAvailable: boolean;
  guestSupported: false;
  protectedScope?: boolean;
  protectionReason?: string;
}

export interface ActualStorageRecord {
  recordId: string;
  scopeId: ActualStorageScopeId;
  projectId: string;
  displayName: string;
  summary: string;
  backend: 'IndexedDB' | 'localStorage';
  sizeBytes: number | null;
  sizeKind: 'exact' | 'estimated' | 'unknown';
  updatedAt: number | null;
  protected: boolean;
  sensitive: boolean;
  protectionReason?: string;
  exportable: boolean;
  clearable: boolean;
  /** Safe structured payload rendered inertly as text and validated before export. */
  safeData: Record<string, unknown>;
}

export interface ActualStorageInspectResult {
  ok: boolean;
  scopeId: ActualStorageScopeId;
  projectId: string;
  records: ActualStorageRecord[];
  error?: string;
  unavailableReason?: string;
  inspectedAt: number;
  stale?: boolean;
}

export interface ActualStorageExportPayload {
  schemaVersion: typeof ACTUAL_STORAGE_EXPORT_SCHEMA_VERSION;
  mode: 'actual-project-storage';
  scopeId: ActualStorageScopeId;
  scopeLabel: string;
  backend: 'IndexedDB' | 'localStorage';
  projectId: string;
  projectName: string;
  exportedAt: number;
  recordCount: number;
  records: Array<{
    recordId: string;
    displayName: string;
    summary: string;
    updatedAt: number | null;
    sizeBytes: number | null;
    sizeKind: 'exact' | 'estimated' | 'unknown';
    data: Record<string, unknown>;
  }>;
}

export interface ActualStorageExportResult {
  ok: boolean;
  json?: string;
  filename?: string;
  exportedCount: number;
  excludedIds: string[];
  excludedReasons: Record<string, string>;
  error?: string;
}

export interface ActualStorageClearResult {
  ok: boolean;
  partial?: boolean;
  removedIds: string[];
  failedIds: string[];
  failedReasons: Record<string, string>;
  remainingCount: number;
  error?: string;
}

export const ACTUAL_STORAGE_SCOPES: ReadonlyArray<ActualStorageScopeDescriptor> = [
  {
    id: 'checkpoints',
    label: 'Project Checkpoints',
    backend: 'IndexedDB',
    storeName: 'gb-coder-checkpoints',
    description: 'Time Machine checkpoint metadata owned by this project (protected checkpoints are locked).',
    inspectable: true,
    valueMode: 'metadata-only',
    exportable: true,
    clearable: true,
    reversible: false,
    offlineAvailable: true,
    guestSupported: false,
  },
  {
    id: 'audit-history',
    label: 'Quality Audit History',
    backend: 'localStorage',
    storeName: 'gb-coder-audit-history-v1',
    description: 'Website Quality Auditor run summaries saved for this project.',
    inspectable: true,
    valueMode: 'safe-preview',
    exportable: true,
    clearable: true,
    reversible: false,
    offlineAvailable: true,
    guestSupported: false,
  },
  {
    id: 'ai-operations',
    label: 'AI Operations Metadata',
    backend: 'localStorage',
    storeName: 'gb-coder-ai-ops-history-v1',
    description: 'Redacted AI execution metadata (never stores API keys, prompts, or responses).',
    inspectable: true,
    valueMode: 'metadata-only',
    exportable: true,
    clearable: true,
    reversible: false,
    offlineAvailable: true,
    guestSupported: false,
  },
  {
    id: 'external-libraries',
    label: 'External CDN Libraries',
    backend: 'IndexedDB',
    storeName: 'gb-coder-projects-db (externalLibraries)',
    description: 'Project-scoped HTTPS external CSS/JS library references.',
    inspectable: true,
    valueMode: 'safe-preview',
    exportable: true,
    clearable: true,
    reversible: false,
    offlineAvailable: true,
    guestSupported: false,
  },
  {
    id: 'workspace-tab-state',
    label: 'Workspace Tab Layout',
    backend: 'localStorage',
    storeName: 'gb-coder-multi-project-workspace-v1',
    description: 'Non-sensitive open file tabs and active tab paths for this project.',
    inspectable: true,
    valueMode: 'safe-preview',
    exportable: true,
    clearable: true,
    reversible: true,
    offlineAvailable: true,
    guestSupported: false,
  },
  {
    id: 'lab-persisted',
    label: 'Persisted Simulated Lab',
    backend: 'localStorage',
    storeName: 'gb-coder-storage-lab-v1:<projectId>',
    description: 'Real persisted virtual lab entries created in Simulated Storage for this project.',
    inspectable: true,
    valueMode: 'safe-preview',
    exportable: true,
    clearable: true,
    reversible: false,
    offlineAvailable: true,
    guestSupported: false,
  },
  {
    id: 'project-files',
    label: 'Project Source Files',
    backend: 'IndexedDB',
    storeName: 'gb-coder-projects-db (projectFiles)',
    description: 'Read-only metadata view of stored project files. Sensitive files are masked and all deletions are blocked.',
    inspectable: true,
    valueMode: 'metadata-only',
    exportable: false,
    clearable: false,
    reversible: false,
    offlineAvailable: true,
    guestSupported: false,
    protectedScope: true,
    protectionReason:
      'Project source files are protected in Storage State Lab. Use Export ZIP or Backup & Restore for source exports and the File Explorer for edits.',
  },
];

const SENSITIVE_PATH_PATTERN =
  /(^|\/)(\.env(\..+)?|credentials?|secrets?|id_rsa|id_ed25519|.*\.pem|.*\.key|.*\.p12|.*\.pfx)$/i;

const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function estimatedJsonBytes(val: unknown): number {
  try {
    const str = JSON.stringify(val);
    return textEncoder ? textEncoder.encode(str).byteLength : str.length;
  } catch {
    return 0;
  }
}

function exactUtf8Bytes(str: string): number {
  if (!str) return 0;
  return textEncoder ? textEncoder.encode(str).byteLength : str.length;
}

export function getActualStorageScope(
  scopeId: ActualStorageScopeId,
): ActualStorageScopeDescriptor | null {
  return ACTUAL_STORAGE_SCOPES.find((s) => s.id === scopeId) ?? null;
}

function validateOwnerProjectId(
  projectId: string | null | undefined,
  expectedProjectId?: string | null,
): { ok: boolean; error?: string } {
  const trimmed = typeof projectId === 'string' ? projectId.trim() : '';
  if (!trimmed) {
    return { ok: false, error: 'A valid active projectId is required.' };
  }
  if (isGuestProjectId(trimmed)) {
    return {
      ok: false,
      error: 'Permanent project storage is unavailable inside a disposable guest session.',
    };
  }
  if (expectedProjectId !== undefined && expectedProjectId !== null && expectedProjectId.trim() !== trimmed) {
    return {
      ok: false,
      error: 'Project ownership mismatch: operation rejected because the active project changed.',
    };
  }
  return { ok: true };
}

function containsSensitiveData(data: Record<string, unknown>): boolean {
  try {
    const serialized = JSON.stringify(data);
    return detectPotentialSecrets(serialized).length > 0;
  } catch {
    return true;
  }
}

/**
 * Loads real permitted project storage records through typed domain services.
 * Supports `signal` cancellation for rapid project switching.
 */
export async function inspectActualProjectStorage(
  projectId: string,
  scopeId: ActualStorageScopeId,
  options: { expectedProjectId?: string | null; signal?: AbortSignal } = {},
): Promise<ActualStorageInspectResult> {
  const now = Date.now();
  const scope = getActualStorageScope(scopeId);
  if (!scope) {
    return {
      ok: false,
      scopeId,
      projectId,
      records: [],
      error: `Unknown or disallowed storage scope "${String(scopeId)}".`,
      inspectedAt: now,
    };
  }

  const owner = validateOwnerProjectId(projectId, options.expectedProjectId);
  if (!owner.ok) {
    return {
      ok: false,
      scopeId,
      projectId,
      records: [],
      unavailableReason: owner.error,
      error: owner.error,
      inspectedAt: now,
    };
  }

  if (options.signal?.aborted) {
    return { ok: false, scopeId, projectId, records: [], stale: true, inspectedAt: now };
  }

  try {
    let records: ActualStorageRecord[] = [];

    if (scopeId === 'checkpoints') {
      const list = await checkpointStore.listCheckpoints(projectId);
      records = list
        .filter((cp) => cp.projectId === projectId)
        .map((cp) => {
          const fileCount = Array.isArray(cp.files) ? cp.files.length : 0;
          const totalLogicalBytes =
            typeof cp.totalLogicalBytes === 'number' ? cp.totalLogicalBytes : null;
          const safeData = {
            id: cp.id,
            projectId: cp.projectId,
            name: cp.name,
            trigger: cp.trigger,
            createdAt: cp.createdAt,
            fileCount,
            totalLogicalBytes,
            protected: Boolean(cp.protected),
          };
          const isProtected = Boolean(cp.protected);
          return {
            recordId: cp.id,
            scopeId,
            projectId,
            displayName: cp.name,
            summary: `${fileCount} file${fileCount === 1 ? '' : 's'} | ${cp.trigger}${isProtected ? ' | Protected' : ''}`,
            backend: 'IndexedDB',
            sizeBytes: totalLogicalBytes,
            sizeKind: totalLogicalBytes !== null ? 'exact' : 'unknown',
            updatedAt: cp.updatedAt ?? cp.createdAt ?? null,
            protected: isProtected,
            sensitive: false,
            ...(isProtected
              ? { protectionReason: 'Protected checkpoint cannot be exported or cleared here.' }
              : {}),
            exportable: !isProtected,
            clearable: !isProtected,
            safeData,
          };
        });
    } else if (scopeId === 'audit-history') {
      const runs = listProjectAuditHistory(projectId);
      records = runs
        .filter((run) => run.projectId === projectId)
        .map((run) => {
          const findingCount = Array.isArray(run.findings) ? run.findings.length : 0;
          const safeData = {
            runId: run.runId,
            projectId: run.projectId,
            projectName: run.projectName,
            mode: run.mode,
            viewport: run.viewport,
            timestamp: run.timestamp,
            findingCount,
          };
          const sensitive = containsSensitiveData(safeData);
          return {
            recordId: run.runId,
            scopeId,
            projectId,
            displayName: `Audit (${run.viewport?.label ?? run.mode})`,
            summary: `${findingCount} findings | ${run.mode}`,
            backend: 'localStorage',
            sizeBytes: estimatedJsonBytes(run),
            sizeKind: 'estimated',
            updatedAt: run.timestamp ?? null,
            protected: false,
            sensitive,
            ...(sensitive ? { protectionReason: 'Flagged by secret detection; export disabled.' } : {}),
            exportable: !sensitive,
            clearable: true,
            safeData,
          };
        });
    } else if (scopeId === 'ai-operations') {
      const loaded = loadAiOperationHistory(projectId);
      records = loaded.records
        .filter((rec) => rec.projectId === projectId)
        .map((rec) => {
          const safeData = {
            id: rec.id,
            projectId: rec.projectId,
            operationType: rec.operationType,
            status: rec.status,
            startedAt: rec.startedAt,
            completedAt: rec.completedAt ?? null,
            durationMs: rec.durationMs ?? null,
            providerName: rec.providerName ?? null,
            modelId: rec.modelId ?? null,
            summary: rec.summary,
          };
          const sensitive = containsSensitiveData(safeData);
          return {
            recordId: rec.id,
            scopeId,
            projectId,
            displayName: `${rec.operationType} (${rec.status})`,
            summary: rec.summary || `${rec.providerName ?? 'Local'} ${rec.modelId ?? ''}`.trim(),
            backend: 'localStorage',
            sizeBytes: estimatedJsonBytes(rec),
            sizeKind: 'estimated',
            updatedAt: rec.completedAt ?? rec.startedAt ?? null,
            protected: false,
            sensitive,
            ...(sensitive ? { protectionReason: 'Flagged by secret detection; export disabled.' } : {}),
            exportable: !sensitive,
            clearable: true,
            safeData,
          };
        });
    } else if (scopeId === 'external-libraries') {
      const project = await getProject(projectId);
      const libs = project && project.id === projectId && Array.isArray(project.externalLibraries)
        ? project.externalLibraries
        : [];
      records = libs.map((lib) => {
        const safeData = {
          id: lib.id,
          name: lib.name,
          type: lib.type,
          url: lib.url,
        };
        const sensitive = containsSensitiveData(safeData);
        return {
          recordId: lib.id,
          scopeId,
          projectId,
          displayName: lib.name || lib.url,
          summary: `${lib.type.toUpperCase()} | ${lib.url}`,
          backend: 'IndexedDB',
          sizeBytes: estimatedJsonBytes(lib),
          sizeKind: 'estimated',
          updatedAt: null,
          protected: false,
          sensitive,
          ...(sensitive ? { protectionReason: 'URL flagged by secret detection; export disabled.' } : {}),
          exportable: !sensitive,
          clearable: true,
          safeData,
        };
      });
    } else if (scopeId === 'workspace-tab-state') {
      const tabState = readProjectTabViewState(projectId);
      if (tabState) {
        const safeData = {
          projectId,
          openPaths: tabState.openPaths,
          activePath: tabState.activePath,
          splitOpenPaths: tabState.splitOpenPaths ?? [],
          splitActivePath: tabState.splitActivePath ?? null,
        };
        records = [
          {
            recordId: 'tab-layout',
            scopeId,
            projectId,
            displayName: 'Open Tab Layout',
            summary: `${tabState.openPaths.length} open tabs | Active: ${tabState.activePath ?? 'none'}`,
            backend: 'localStorage',
            sizeBytes: estimatedJsonBytes(tabState),
            sizeKind: 'estimated',
            updatedAt: null,
            protected: false,
            sensitive: false,
            exportable: true,
            clearable: true,
            safeData,
          },
        ];
      }
    } else if (scopeId === 'lab-persisted') {
      const lsEntries = listLabEntries(projectId, 'localStorage').entries.map((entry) => ({
        entry,
        subKind: 'localStorage' as const,
      }));
      const cookieEntries = listLabEntries(projectId, 'cookies')
        .entries.filter((entry) => entry.cookiePersistent !== false)
        .map((entry) => ({
          entry,
          subKind: 'cookies' as const,
        }));
      records = [...lsEntries, ...cookieEntries].map(({ entry, subKind }) => {
        const safeData = {
          storageKind: subKind,
          key: entry.key,
          value: entry.value,
          format: entry.format,
          updatedAt: entry.updatedAt,
          ...(subKind === 'cookies' ? { cookiePath: entry.cookiePath ?? '/' } : {}),
        };
        const sensitive = containsSensitiveData(safeData);
        return {
          recordId: `${subKind}:${entry.key}`,
          scopeId,
          projectId,
          displayName: `${entry.key} (${subKind})`,
          summary: sensitive ? '[REDACTED: potential secret detected]' : entry.value.slice(0, 120),
          backend: 'localStorage',
          sizeBytes: exactUtf8Bytes(entry.key) + exactUtf8Bytes(entry.value),
          sizeKind: 'exact',
          updatedAt: entry.updatedAt,
          protected: false,
          sensitive,
          ...(sensitive ? { protectionReason: 'Potential secret detected; value masked and export disabled.' } : {}),
          exportable: !sensitive,
          clearable: true,
          safeData: sensitive ? { storageKind: subKind, key: entry.key, redacted: true } : safeData,
        };
      });
    } else if (scopeId === 'project-files') {
      const files = await readProjectFiles(projectId);
      records = files.map((file) => {
        const isSensitive = SENSITIVE_PATH_PATTERN.test(file.path);
        const bytes = exactUtf8Bytes(file.content);
        return {
          recordId: file.path,
          scopeId,
          projectId,
          displayName: file.path,
          summary: `${file.language || 'plaintext'} | ${bytes} bytes${isSensitive ? ' | Sensitive path masked' : ' | Protected read-only'}`,
          backend: 'IndexedDB',
          sizeBytes: bytes,
          sizeKind: 'exact',
          updatedAt: null,
          protected: true,
          sensitive: isSensitive,
          protectionReason: isSensitive
            ? 'Sensitive file path detected; content masked, export and clearing blocked.'
            : 'Project source files are protected read-only in Storage State Lab.',
          exportable: false,
          clearable: false,
          safeData: {
            path: file.path,
            language: file.language || 'plaintext',
            sizeBytes: bytes,
            sensitive: isSensitive,
          },
        };
      });
    }

    if (options.signal?.aborted) {
      return { ok: false, scopeId, projectId, records: [], stale: true, inspectedAt: now };
    }

    return {
      ok: true,
      scopeId,
      projectId,
      records,
      inspectedAt: now,
    };
  } catch (err) {
    return {
      ok: false,
      scopeId,
      projectId,
      records: [],
      error: err instanceof Error ? err.message : 'Failed to inspect project storage.',
      inspectedAt: now,
    };
  }
}

/**
 * Exports ONLY explicitly selected permitted records for `projectId` and `scopeId`.
 * Re-reads storage to verify ownership and runs `detectPotentialSecrets()` before export.
 */
export async function exportSelectedActualRecords(options: {
  projectId: string;
  projectName: string;
  scopeId: ActualStorageScopeId;
  selectedIds: ReadonlyArray<string>;
  expectedProjectId?: string | null;
}): Promise<ActualStorageExportResult> {
  const scope = getActualStorageScope(options.scopeId);
  if (!scope) {
    return {
      ok: false,
      exportedCount: 0,
      excludedIds: [...options.selectedIds],
      excludedReasons: {},
      error: 'Unsupported storage scope.',
    };
  }
  if (!scope.exportable) {
    return {
      ok: false,
      exportedCount: 0,
      excludedIds: [...options.selectedIds],
      excludedReasons: {},
      error: scope.protectionReason ?? `Scope "${scope.label}" is protected and cannot be exported here.`,
    };
  }
  const owner = validateOwnerProjectId(options.projectId, options.expectedProjectId);
  if (!owner.ok) {
    return {
      ok: false,
      exportedCount: 0,
      excludedIds: [...options.selectedIds],
      excludedReasons: {},
      error: owner.error,
    };
  }
  if (!options.selectedIds || options.selectedIds.length === 0) {
    return {
      ok: false,
      exportedCount: 0,
      excludedIds: [],
      excludedReasons: {},
      error: 'Select at least one permitted record to export.',
    };
  }

  const inspected = await inspectActualProjectStorage(options.projectId, options.scopeId, {
    expectedProjectId: options.expectedProjectId,
  });
  if (!inspected.ok) {
    return {
      ok: false,
      exportedCount: 0,
      excludedIds: [...options.selectedIds],
      excludedReasons: {},
      error: inspected.error ?? 'Failed to revalidate records before export.',
    };
  }

  const byId = new Map(inspected.records.map((r) => [r.recordId, r]));
  const excludedIds: string[] = [];
  const excludedReasons: Record<string, string> = {};
  const exportedRecords: ActualStorageExportPayload['records'] = [];

  for (const id of Array.from(new Set(options.selectedIds))) {
    const rec = byId.get(id);
    if (!rec || rec.projectId !== options.projectId) {
      excludedIds.push(id);
      excludedReasons[id] = 'Record does not belong to the active project or no longer exists.';
      continue;
    }
    if (rec.protected || rec.sensitive || !rec.exportable || containsSensitiveData(rec.safeData)) {
      excludedIds.push(id);
      excludedReasons[id] =
        rec.protectionReason ?? 'Record is protected or flagged by secret detection.';
      continue;
    }
    exportedRecords.push({
      recordId: rec.recordId,
      displayName: rec.displayName,
      summary: rec.summary,
      updatedAt: rec.updatedAt,
      sizeBytes: rec.sizeBytes,
      sizeKind: rec.sizeKind,
      data: rec.safeData,
    });
  }

  if (exportedRecords.length === 0) {
    return {
      ok: false,
      exportedCount: 0,
      excludedIds,
      excludedReasons,
      error: 'No selected records are eligible for export (protected or flagged sensitive).',
    };
  }

  const payload: ActualStorageExportPayload = {
    schemaVersion: ACTUAL_STORAGE_EXPORT_SCHEMA_VERSION,
    mode: 'actual-project-storage',
    scopeId: scope.id,
    scopeLabel: scope.label,
    backend: scope.backend,
    projectId: options.projectId,
    projectName: options.projectName,
    exportedAt: Date.now(),
    recordCount: exportedRecords.length,
    records: exportedRecords,
  };

  const safeProject = options.projectName
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'project';
  const filename = `gb-coder-storage-${safeProject}-${scope.id}.json`;

  return {
    ok: true,
    json: JSON.stringify(payload, null, 2),
    filename,
    exportedCount: exportedRecords.length,
    excludedIds,
    excludedReasons,
  };
}

/**
 * Clears ONLY explicitly selected permitted records belonging to `projectId`.
 * Revalidates ownership, scope, and record existence before calling domain APIs.
 * Re-reads storage after mutation to verify exact persisted removal.
 */
export async function clearSelectedActualRecords(options: {
  projectId: string;
  scopeId: ActualStorageScopeId;
  selectedIds: ReadonlyArray<string>;
  expectedProjectId?: string | null;
}): Promise<ActualStorageClearResult> {
  const scope = getActualStorageScope(options.scopeId);
  if (!scope) {
    return {
      ok: false,
      removedIds: [],
      failedIds: [...options.selectedIds],
      failedReasons: {},
      remainingCount: 0,
      error: 'Unsupported storage scope.',
    };
  }
  if (!scope.clearable) {
    return {
      ok: false,
      removedIds: [],
      failedIds: [...options.selectedIds],
      failedReasons: {},
      remainingCount: 0,
      error: scope.protectionReason ?? `Scope "${scope.label}" is protected and cannot be cleared.`,
    };
  }
  const owner = validateOwnerProjectId(options.projectId, options.expectedProjectId);
  if (!owner.ok) {
    return {
      ok: false,
      removedIds: [],
      failedIds: [...options.selectedIds],
      failedReasons: {},
      remainingCount: 0,
      error: owner.error,
    };
  }

  const uniqueIds = Array.from(new Set(options.selectedIds));
  if (uniqueIds.length === 0) {
    return {
      ok: false,
      removedIds: [],
      failedIds: [],
      failedReasons: {},
      remainingCount: 0,
      error: 'Select at least one clearable record first.',
    };
  }

  const before = await inspectActualProjectStorage(options.projectId, options.scopeId, {
    expectedProjectId: options.expectedProjectId,
  });
  if (!before.ok) {
    return {
      ok: false,
      removedIds: [],
      failedIds: uniqueIds,
      failedReasons: {},
      remainingCount: 0,
      error: before.error ?? 'Failed to revalidate records before clearing.',
    };
  }

  const byId = new Map(before.records.map((r) => [r.recordId, r]));
  const removedIds: string[] = [];
  const failedIds: string[] = [];
  const failedReasons: Record<string, string> = {};

  const allowedIds: string[] = [];
  for (const id of uniqueIds) {
    const rec = byId.get(id);
    if (!rec || rec.projectId !== options.projectId) {
      failedIds.push(id);
      failedReasons[id] = 'Record does not belong to this project or no longer exists.';
      continue;
    }
    if (rec.protected || !rec.clearable) {
      failedIds.push(id);
      failedReasons[id] = rec.protectionReason ?? 'Protected record cannot be cleared.';
      continue;
    }
    allowedIds.push(id);
  }

  if (allowedIds.length > 0) {
    if (options.scopeId === 'checkpoints') {
      for (const id of allowedIds) {
        try {
          const res = await checkpointStore.deleteCheckpoint(options.projectId, id, {
            allowProtected: false,
          });
          if (res.deleted) removedIds.push(id);
          else {
            failedIds.push(id);
            failedReasons[id] = 'Checkpoint could not be deleted (missing or owned by another project).';
          }
        } catch (err) {
          failedIds.push(id);
          failedReasons[id] = err instanceof Error ? err.message : 'Checkpoint deletion failed.';
        }
      }
    } else if (options.scopeId === 'audit-history') {
      if (allowedIds.length === before.records.length) {
        const ok = clearProjectAuditHistory(options.projectId);
        if (ok) removedIds.push(...allowedIds);
        else {
          for (const id of allowedIds) {
            failedIds.push(id);
            failedReasons[id] = 'Failed to clear project audit history.';
          }
        }
      } else {
        for (const id of allowedIds) {
          if (deleteProjectAuditRun(options.projectId, id)) removedIds.push(id);
          else {
            failedIds.push(id);
            failedReasons[id] = 'Audit record could not be removed.';
          }
        }
      }
    } else if (options.scopeId === 'ai-operations') {
      const res = deleteAiOperationsByIds(options.projectId, allowedIds);
      if (res.ok) {
        removedIds.push(...res.removedIds);
        for (const fid of res.failedIds) {
          failedIds.push(fid);
          failedReasons[fid] = 'AI operation record no longer exists for this project.';
        }
      } else {
        for (const id of allowedIds) {
          failedIds.push(id);
          failedReasons[id] = res.error ?? 'Failed to remove AI operation records.';
        }
      }
    } else if (options.scopeId === 'external-libraries') {
      const proj = await getProject(options.projectId);
      if (!proj || proj.id !== options.projectId) {
        for (const id of allowedIds) {
          failedIds.push(id);
          failedReasons[id] = 'Project record unavailable.';
        }
      } else {
        const removeSet = new Set(allowedIds);
        const remaining = (proj.externalLibraries ?? []).filter((l) => !removeSet.has(l.id));
        const updated = await updateProject(options.projectId, { externalLibraries: remaining });
        if (updated) {
          removedIds.push(...allowedIds);
        } else {
          for (const id of allowedIds) {
            failedIds.push(id);
            failedReasons[id] = 'Failed to persist external library removal.';
          }
        }
      }
    } else if (options.scopeId === 'workspace-tab-state') {
      const res = clearProjectTabViewState(options.projectId);
      if (res.ok) removedIds.push(...allowedIds);
      else {
        for (const id of allowedIds) {
          failedIds.push(id);
          failedReasons[id] = res.error ?? 'Failed to clear tab layout state.';
        }
      }
    } else if (options.scopeId === 'lab-persisted') {
      for (const id of allowedIds) {
        const sep = id.indexOf(':');
        if (sep <= 0) {
          failedIds.push(id);
          failedReasons[id] = 'Malformed lab record identifier.';
          continue;
        }
        const subKind = id.slice(0, sep);
        const key = id.slice(sep + 1);
        if (subKind !== 'localStorage' && subKind !== 'cookies') {
          failedIds.push(id);
          failedReasons[id] = 'Unsupported lab sub-collection.';
          continue;
        }
        const res = removeLabEntry(options.projectId, subKind, key);
        if (res.ok) removedIds.push(id);
        else {
          failedIds.push(id);
          failedReasons[id] = res.error ?? 'Failed to remove persisted lab record.';
        }
      }
    }
  }

  // Verify actual post-mutation persistence.
  const after = await inspectActualProjectStorage(options.projectId, options.scopeId, {
    expectedProjectId: options.expectedProjectId,
  });
  const survivingSet = new Set(after.records.map((r) => r.recordId));
  const verifiedRemoved = removedIds.filter((id) => !survivingSet.has(id));
  const stillPresent = removedIds.filter((id) => survivingSet.has(id));
  for (const id of stillPresent) {
    failedIds.push(id);
    failedReasons[id] = 'Record still persisted after deletion verification check.';
  }

  const ok = verifiedRemoved.length > 0 && failedIds.length === 0;
  const partial = verifiedRemoved.length > 0 && failedIds.length > 0;
  return {
    ok,
    partial,
    removedIds: verifiedRemoved,
    failedIds,
    failedReasons,
    remainingCount: after.records.length,
    ...(failedIds.length > 0 && verifiedRemoved.length === 0
      ? { error: failedReasons[failedIds[0]] ?? 'No records could be cleared.' }
      : {}),
  };
}
