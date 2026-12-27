/**
 * Project Productivity, Local Files, Patches & Security Tools Modal (Batch 03).
 *
 * Single lazy-loaded modal housing:
 * - #113 Paste Image as Asset
 * - #108 Project Dependency Graph
 * - #102 Local Folder Editing
 * - #100 Patch Studio
 * - #88  Workspace Secret Scanner
 * - #95  Project Walkthrough
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  GitBranch,
  GitCompare,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  Save,
  ShieldAlert,
  Trash2,
  Undo2,
  Unlink,
  Upload,
  X,
} from 'lucide-react';
import type { ProjectFile } from '../../types/files';
import { isGuestProjectId } from '../../services/guest/guestIdentity';
import { VscBadge, VscButton, VscSelect } from '../ui/vscPrimitives';
import {
  buildRelativeAssetPath,
  extractClipboardImageFile,
  formatAssetReference,
  normalizeAssetFolder,
  resolveUniqueAssetPath,
  sanitizeAssetFilename,
  validateImageAssetInput,
} from '../../services/projectTools/assetPaste';
import {
  buildProjectDependencyGraph,
  filterGraphByDepth,
} from '../../services/projectTools/dependencyGraph';
import {
  connectLocalFolder,
  detectExternalChanges,
  disconnectLocalFolder,
  getLocalFolderSession,
  isFileSystemAccessSupported,
  reauthorizeLocalFolder,
  writeFileToLocalFolder,
  type ExternalChangeItem,
} from '../../services/projectTools/localFolderService';
import {
  evaluateAndApplyPatch,
  parseUnifiedDiff,
} from '../../services/projectTools/patchStudio';
import {
  buildMaskedSecretReport,
  scanWorkspaceForSecrets,
  type WorkspaceSecretScanResult,
} from '../../services/projectTools/secretScanner';
import {
  addSecretExclusion,
  addWalkthroughStep,
  createWalkthrough,
  deleteWalkthrough,
  getProjectToolsState,
  hydrateProjectToolsState,
  removeSecretExclusion,
  removeWalkthroughStep,
  reorderWalkthroughSteps,
  setWalkthroughActiveStep,
  updateWalkthroughStep,
  validateWalkthroughSteps,
  type ProjectToolsState,
} from '../../services/projectTools/projectToolsStore';

export type ProjectToolsTab = 'asset' | 'graph' | 'folder' | 'patch' | 'secrets' | 'walkthrough';

export interface ProjectToolsModalProps {
  isOpen: boolean;
  initialTab?: ProjectToolsTab;
  pendingImageFile?: File | null;
  projectId: string;
  projectName: string;
  projectFiles: ProjectFile[];
  activeFilePath: string | null;
  latestBuffers?: Record<string, string>;
  onCreateAssetFile: (path: string, content: string) => boolean;
  onUpdateProjectFile: (path: string, content: string) => void;
  onInsertEditorSnippet: (snippet: string) => void;
  onNavigateToLocation: (filePath: string, line?: number, column?: number) => void;
  onExportZipFallback?: () => void;
  onClose: () => void;
  onRestoreFocus?: () => void;
}

const TAB_ITEMS: Array<{ id: ProjectToolsTab; label: string; icon: React.ReactNode }> = [
  { id: 'asset', label: 'Paste Asset #113', icon: <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" /> },
  { id: 'graph', label: 'Dep Graph #108', icon: <GitBranch className="h-3.5 w-3.5" aria-hidden="true" /> },
  { id: 'folder', label: 'Local Folder #102', icon: <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" /> },
  { id: 'patch', label: 'Patch Studio #100', icon: <GitCompare className="h-3.5 w-3.5" aria-hidden="true" /> },
  { id: 'secrets', label: 'Secret Scan #88', icon: <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" /> },
  { id: 'walkthrough', label: 'Walkthrough #95', icon: <BookOpen className="h-3.5 w-3.5" aria-hidden="true" /> },
];

export const ProjectToolsModal: React.FC<ProjectToolsModalProps> = ({
  isOpen,
  initialTab = 'asset',
  pendingImageFile = null,
  projectId,
  projectName,
  projectFiles,
  activeFilePath,
  latestBuffers = {},
  onCreateAssetFile,
  onUpdateProjectFile,
  onInsertEditorSnippet,
  onNavigateToLocation,
  onExportZipFallback,
  onClose,
  onRestoreFocus,
}) => {
  const isGuest = isGuestProjectId(projectId);
  const [activeTab, setActiveTab] = useState<ProjectToolsTab>(initialTab);
  const [storeState, setStoreState] = useState<ProjectToolsState>(() => getProjectToolsState(projectId));
  const [statusBanner, setStatusBanner] = useState<{ tone: 'info' | 'ok' | 'err'; text: string } | null>(null);

  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const closeAndRestore = useCallback(() => {
    onClose();
    window.requestAnimationFrame(() => onRestoreFocus?.());
  }, [onClose, onRestoreFocus]);

  useEffect(() => {
    if (isOpen) {
      setActiveTab(initialTab);
      window.requestAnimationFrame(() => closeBtnRef.current?.focus());
    }
  }, [isOpen, initialTab]);

  useEffect(() => {
    let active = true;
    void hydrateProjectToolsState(projectId).then((loaded) => {
      if (active) setStoreState({ ...loaded });
    });
    return () => {
      active = false;
    };
  }, [projectId]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        closeAndRestore();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, closeAndRestore]);

  /* ---------------- #113 Paste Image as Asset ---------------- */
  const [assetDataUrl, setAssetDataUrl] = useState<string>('');
  const [assetMime, setAssetMime] = useState<string>('');
  const [assetSize, setAssetSize] = useState<number>(0);
  const [assetFolder, setAssetFolder] = useState<string>('assets');
  const [assetFilename, setAssetFilename] = useState<string>('pasted-image.png');
  const [assetAltText, setAssetAltText] = useState<string>('Pasted image');
  const [assetError, setAssetError] = useState<string | null>(null);
  const assetInputRef = useRef<HTMLInputElement>(null);

  const ingestImageFile = useCallback((file: File | null) => {
    if (!file) return;
    setAssetError(null);
    const check = validateImageAssetInput({ mimeType: file.type, sizeBytes: file.size });
    if (!check.ok) {
      setAssetError(check.error ?? 'Invalid image file.');
      setAssetDataUrl('');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      setAssetDataUrl(result);
      setAssetMime(file.type);
      setAssetSize(file.size);
      const sane = sanitizeAssetFilename(file.name || `pasted-image.${check.extension}`, file.type);
      if (sane.ok) setAssetFilename(sane.filename);
    };
    reader.onerror = () => setAssetError('Failed to read image data.');
    reader.readAsDataURL(file);
  }, []);

  useEffect(() => {
    if (pendingImageFile) ingestImageFile(pendingImageFile);
  }, [pendingImageFile, ingestImageFile]);

  const assetPreview = useMemo(() => {
    const folderCheck = normalizeAssetFolder(assetFolder);
    if (!folderCheck.ok) return { ok: false as const, error: folderCheck.error! };
    const nameCheck = sanitizeAssetFilename(assetFilename, assetMime || 'image/png');
    if (!nameCheck.ok) return { ok: false as const, error: nameCheck.error! };
    const resolved = resolveUniqueAssetPath(
      folderCheck.folder,
      nameCheck.filename,
      projectFiles.map((f) => f.path),
    );
    const targetDoc = activeFilePath || 'index.html';
    const rel = buildRelativeAssetPath(targetDoc, resolved.path);
    const formatted = formatAssetReference(targetDoc, rel, assetAltText);
    return { ok: true as const, ...resolved, rel, formatted };
  }, [assetFolder, assetFilename, assetMime, projectFiles, activeFilePath, assetAltText]);

  const handleConfirmAsset = useCallback(() => {
    if (!assetDataUrl) {
      setAssetError('Paste or choose an image first.');
      return;
    }
    if (!assetPreview.ok) {
      setAssetError(assetPreview.error);
      return;
    }
    const created = onCreateAssetFile(assetPreview.path, assetDataUrl);
    if (!created) {
      setAssetError(`Could not create asset "${assetPreview.path}".`);
      return;
    }
    if (assetPreview.formatted.mode !== 'path-only') {
      onInsertEditorSnippet(assetPreview.formatted.snippet);
    } else if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(assetPreview.formatted.snippet).catch(() => {});
    }
    setStatusBanner({
      tone: 'ok',
      text: `Created "${assetPreview.path}"${assetPreview.deduplicated ? ' (auto-renamed to avoid overwrite)' : ''}.`,
    });
    setAssetDataUrl('');
    setAssetError(null);
  }, [assetDataUrl, assetPreview, onCreateAssetFile, onInsertEditorSnippet]);

  /* ---------------- #108 Project Dependency Graph ---------------- */
  const [graphRefreshTick, setGraphRefreshTick] = useState(0);
  const [graphSearch, setGraphSearch] = useState('');
  const [graphRoot, setGraphRoot] = useState<string>('');
  const [graphDepth, setGraphDepth] = useState<string>('2');
  const [graphDirection, setGraphDirection] = useState<'both' | 'out' | 'in'>('both');

  const mergedGraphFiles = useMemo(() => {
    void graphRefreshTick;
    return projectFiles.map((f) =>
      Object.prototype.hasOwnProperty.call(latestBuffers, f.path)
        ? { ...f, content: latestBuffers[f.path] }
        : f,
    );
  }, [projectFiles, latestBuffers, graphRefreshTick]);

  const depGraph = useMemo(() => buildProjectDependencyGraph(mergedGraphFiles), [mergedGraphFiles]);
  const effectiveGraphRoot = graphRoot && depGraph.nodes.some((n) => n.id === graphRoot)
    ? graphRoot
    : activeFilePath && depGraph.nodes.some((n) => n.id === activeFilePath)
      ? activeFilePath
      : depGraph.nodes.find((n) => n.kind === 'file')?.id ?? '';

  const filteredGraph = useMemo(() => {
    const q = graphSearch.trim().toLowerCase();
    const depthFiltered = effectiveGraphRoot
      ? filterGraphByDepth(depGraph, effectiveGraphRoot, Number(graphDepth) || 2, graphDirection)
      : { nodeIds: new Set(depGraph.nodes.map((n) => n.id)), edges: depGraph.edges };
    const edges = depthFiltered.edges.filter((e) => {
      if (!q) return true;
      return (
        e.from.toLowerCase().includes(q) ||
        e.to.toLowerCase().includes(q) ||
        e.specifier.toLowerCase().includes(q)
      );
    });
    const nodes = depGraph.nodes.filter((n) => {
      if (!depthFiltered.nodeIds.has(n.id)) return false;
      if (!q) return true;
      return n.id.toLowerCase().includes(q) || edges.some((e) => e.from === n.id || e.to === n.id);
    });
    return { nodes, edges };
  }, [depGraph, effectiveGraphRoot, graphDepth, graphDirection, graphSearch]);

  /* ---------------- #102 Local Folder Editing ---------------- */
  const fsSupported = isFileSystemAccessSupported();
  const [folderTick, setFolderTick] = useState(0);
  const [folderChanges, setFolderChanges] = useState<ExternalChangeItem[]>([]);
  const folderSession = useMemo(() => {
    void folderTick;
    return getLocalFolderSession(projectId);
  }, [projectId, folderTick]);

  const handleConnectFolder = useCallback(async () => {
    const res = await connectLocalFolder(projectId);
    setFolderTick((n) => n + 1);
    if (!res.ok) {
      setStatusBanner({ tone: 'err', text: res.error ?? 'Folder connection failed.' });
      return;
    }
    setStatusBanner({
      tone: 'ok',
      text: `Connected "${res.session?.folderName}" (${res.importedFiles?.length ?? 0} supported file(s) tracked in memory).`,
    });
    setFolderChanges([]);
  }, [projectId]);

  const handleCheckExternalChanges = useCallback(async () => {
    const changes = await detectExternalChanges(projectId);
    setFolderChanges(changes);
    setFolderTick((n) => n + 1);
    setStatusBanner({
      tone: changes.length > 0 ? 'err' : 'ok',
      text: changes.length > 0 ? `Detected ${changes.length} external change(s) or permission issue(s).` : 'No external modifications detected.',
    });
  }, [projectId]);

  const handleSaveActiveToFolder = useCallback(async (forceOverwrite = false) => {
    if (!activeFilePath) {
      setStatusBanner({ tone: 'err', text: 'Select an active file to save to the connected folder.' });
      return;
    }
    const content = Object.prototype.hasOwnProperty.call(latestBuffers, activeFilePath)
      ? latestBuffers[activeFilePath]
      : projectFiles.find((f) => f.path === activeFilePath)?.content ?? '';
    const res = await writeFileToLocalFolder({ projectId, path: activeFilePath, content, forceOverwrite });
    setFolderTick((n) => n + 1);
    if (!res.ok) {
      setStatusBanner({ tone: 'err', text: res.error ?? 'Write blocked.' });
      if (res.conflict && res.externalContent !== undefined) {
        setFolderChanges([{ path: activeFilePath, status: 'modified-externally', externalContent: res.externalContent }]);
      }
      return;
    }
    setFolderChanges((prev) => prev.filter((c) => c.path !== activeFilePath));
    setStatusBanner({ tone: 'ok', text: `Saved "${activeFilePath}" to connected local folder.` });
  }, [activeFilePath, latestBuffers, projectFiles, projectId]);

  /* ---------------- #100 Patch Studio ---------------- */
  const [patchText, setPatchText] = useState('');
  const [selectedHunkIds, setSelectedHunkIds] = useState<string[]>([]);
  const [undoSnapshot, setUndoSnapshot] = useState<Record<string, string | null> | null>(null);
  const parsedPatch = useMemo(() => (patchText.trim() ? parseUnifiedDiff(patchText) : null), [patchText]);

  useEffect(() => {
    if (!parsedPatch) {
      setSelectedHunkIds([]);
      return;
    }
    setSelectedHunkIds(parsedPatch.files.flatMap((f) => f.hunks.map((h) => h.id)));
  }, [parsedPatch]);

  const patchPreview = useMemo(() => {
    if (!parsedPatch || parsedPatch.files.length === 0) return null;
    return evaluateAndApplyPatch({
      persistedFiles: projectFiles.map((f) => ({ path: f.path, content: f.content })),
      latestBuffers,
      parsedFiles: parsedPatch.files,
      selectedHunkIds: new Set(selectedHunkIds),
      dryRun: true,
    });
  }, [parsedPatch, projectFiles, latestBuffers, selectedHunkIds]);

  const handleApplyPatch = useCallback(async () => {
    if (!parsedPatch) return;
    const res = evaluateAndApplyPatch({
      persistedFiles: projectFiles.map((f) => ({ path: f.path, content: f.content })),
      latestBuffers,
      parsedFiles: parsedPatch.files,
      selectedHunkIds: new Set(selectedHunkIds),
      dryRun: false,
    });
    if (!res.ok) {
      setStatusBanner({ tone: 'err', text: `Patch blocked: ${res.conflicts[0]?.reason ?? 'Conflict detected.'}` });
      return;
    }
    if (res.appliedCount === 0) {
      setStatusBanner({ tone: 'info', text: 'Select at least one hunk to apply.' });
      return;
    }
    // Create recovery checkpoint on non-guest projects before applying
    if (!isGuest) {
      try {
        const { checkpointStore } = await import('../../services/checkpoints/checkpointStore');
        await checkpointStore.createCheckpoint({
          projectId,
          name: 'Pre-Patch Studio Recovery',
          trigger: 'manual',
          files: projectFiles.map((f) => ({ path: f.path, content: f.content, language: f.language })),
        });
      } catch {
        // Undo snapshot remains available even if checkpoint store unavailable
      }
    }
    setUndoSnapshot(res.undoSnapshot);
    for (const [filePath, nextContent] of Object.entries(res.updatedFiles)) {
      if (projectFiles.some((f) => f.path === filePath)) {
        onUpdateProjectFile(filePath, nextContent);
      } else {
        onCreateAssetFile(filePath, nextContent);
      }
    }
    setStatusBanner({ tone: 'ok', text: `Applied ${res.appliedCount} hunk(s) across ${Object.keys(res.updatedFiles).length} file(s).` });
  }, [parsedPatch, projectFiles, latestBuffers, selectedHunkIds, isGuest, projectId, onUpdateProjectFile, onCreateAssetFile]);

  const handleUndoPatch = useCallback(() => {
    if (!undoSnapshot) return;
    for (const [filePath, orig] of Object.entries(undoSnapshot)) {
      if (orig !== null) {
        onUpdateProjectFile(filePath, orig);
      }
    }
    setUndoSnapshot(null);
    setStatusBanner({ tone: 'ok', text: 'Restored source files from patch undo snapshot.' });
  }, [undoSnapshot, onUpdateProjectFile]);

  /* ---------------- #88 Workspace Secret Scanner ---------------- */
  const [scanResult, setScanResult] = useState<WorkspaceSecretScanResult | null>(null);
  const runSecretScan = useCallback((exclusionsOverride = storeState.secretExclusions) => {
    const merged = projectFiles.map((f) =>
      Object.prototype.hasOwnProperty.call(latestBuffers, f.path)
        ? { ...f, content: latestBuffers[f.path] }
        : f,
    );
    const res = scanWorkspaceForSecrets(merged, exclusionsOverride, projectId);
    setScanResult(res);
    setStatusBanner({
      tone: res.activeCount > 0 ? 'err' : 'ok',
      text: `Scanned ${res.scannedFiles} file(s): ${res.activeCount} active finding(s), ${res.excludedCount} excluded (masked).`,
    });
  }, [projectFiles, latestBuffers, storeState.secretExclusions, projectId]);

  const handleDownloadMaskedReport = useCallback(() => {
    if (!scanResult) return;
    const blob = new Blob([buildMaskedSecretReport(scanResult)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `secret-scan-masked-${projectName.replace(/[^a-zA-Z0-9_-]/g, '_') || 'project'}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [scanResult, projectName]);

  /* ---------------- #95 Project Walkthrough ---------------- */
  const [newWtName, setNewWtName] = useState('');
  const [selectedWtId, setSelectedWtId] = useState<string>('');
  const [stepTitle, setStepTitle] = useState('');
  const [stepDesc, setStepDesc] = useState('');
  const [stepFile, setStepFile] = useState(activeFilePath || projectFiles[0]?.path || '');
  const [stepStart, setStepStart] = useState('1');
  const [stepEnd, setStepEnd] = useState('1');
  const [repairTargetByStep, setRepairTargetByStep] = useState<Record<string, string>>({});

  const activeWalkthrough = storeState.walkthroughs.find((w) => w.id === selectedWtId) ?? storeState.walkthroughs[0] ?? null;
  const stepValidations = useMemo(() => {
    if (!activeWalkthrough) return new Map<string, { status: 'valid' | 'missing-file' | 'invalid-range'; reason?: string }>();
    const map = new Map<string, { status: 'valid' | 'missing-file' | 'invalid-range'; reason?: string }>();
    for (const v of validateWalkthroughSteps(activeWalkthrough.steps, mergedGraphFiles)) {
      map.set(v.stepId, { status: v.status, reason: v.reason });
    }
    return map;
  }, [activeWalkthrough, mergedGraphFiles]);

  const refreshStore = useCallback(() => {
    setStoreState({ ...getProjectToolsState(projectId) });
  }, [projectId]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label="Project Tools"
      data-testid="project-tools-modal"
    >
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-stroke-dark bg-product text-content-primary shadow-2xl">
        <header className="flex shrink-0 items-center justify-between border-b border-stroke-dark bg-card px-4 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-sm font-semibold text-content-primary">Project Tools</h2>
              <VscBadge tone={isGuest ? 'warning' : 'accent'}>
                {isGuest ? 'GUEST MEMORY ONLY' : 'LOCAL INDEXEDDB'}
              </VscBadge>
            </div>
            <p className="mt-0.5 text-xs text-content-secondary">
              {isGuest ? 'Guest Session' : 'Project'}: {projectName} | Assets, dependency graph, local folders, patches, secret scan, and walkthroughs.
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={closeAndRestore}
            aria-label="Close Project Tools"
            data-testid="pt-close-btn"
            className="rounded p-1.5 text-content-secondary hover:bg-muted hover:text-content-primary"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>

        <div
          role="tablist"
          aria-label="Project tools sections"
          className="flex shrink-0 gap-1 overflow-x-auto border-b border-stroke-dark bg-card/60 px-3 py-2"
        >
          {TAB_ITEMS.map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                data-testid={`pt-tab-${tab.id}`}
                onClick={() => {
                  setActiveTab(tab.id);
                  setStatusBanner(null);
                }}
                className={`flex shrink-0 items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  selected
                    ? 'bg-[#0078d4] text-white'
                    : 'text-content-secondary hover:bg-muted hover:text-content-primary'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {statusBanner && (
          <div
            data-testid="pt-status-banner"
            className={`mx-4 mt-3 flex items-center gap-2 rounded border px-3 py-2 text-xs ${
              statusBanner.tone === 'ok'
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                : statusBanner.tone === 'err'
                  ? 'border-rose-500/40 bg-rose-500/10 text-rose-300'
                  : 'border-sky-500/40 bg-sky-500/10 text-sky-300'
            }`}
          >
            {statusBanner.tone === 'ok' ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span>{statusBanner.text}</span>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {/* ---------------- #113 PASTE IMAGE AS ASSET ---------------- */}
          {activeTab === 'asset' && (
            <div role="tabpanel" aria-label="Paste Image as Asset" className="space-y-4">
              <div
                onPaste={(ev) => {
                  const file = extractClipboardImageFile(ev.clipboardData);
                  if (file) {
                    ev.preventDefault();
                    ingestImageFile(file);
                  }
                }}
                tabIndex={0}
                className="flex flex-col items-center justify-center gap-2 rounded border border-dashed border-stroke-dark bg-card/40 p-5 text-center text-xs focus:border-sky-400 focus:outline-none"
                data-testid="pt-asset-dropzone"
              >
                {assetDataUrl ? (
                  <img
                    src={assetDataUrl}
                    alt="Asset preview"
                    data-testid="pt-asset-preview-img"
                    className="max-h-40 max-w-full rounded border border-stroke-dark object-contain"
                  />
                ) : (
                  <ImageIcon className="h-8 w-8 text-content-secondary" aria-hidden="true" />
                )}
                <p className="text-content-secondary">
                  {assetDataUrl
                    ? `${assetMime} (${Math.round(assetSize / 1024)} KB) ready to save.`
                    : 'Paste an image here (Ctrl+V) or select a PNG, JPEG, GIF, WebP, or SVG file (max 2 MB).'}
                </p>
                <div className="flex flex-wrap gap-2">
                  <input
                    ref={assetInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
                    className="sr-only"
                    data-testid="pt-asset-file-input"
                    onChange={(ev) => ingestImageFile(ev.target.files?.[0] ?? null)}
                  />
                  <VscButton
                    variant="secondary"
                    size="sm"
                    icon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}
                    onClick={() => assetInputRef.current?.click()}
                  >
                    Choose Image
                  </VscButton>
                  {assetDataUrl && (
                    <VscButton variant="secondary" size="sm" onClick={() => { setAssetDataUrl(''); setAssetError(null); }}>
                      Cancel Image
                    </VscButton>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="block text-xs">
                  <span className="mb-1 block text-content-secondary">Destination Folder</span>
                  <input
                    type="text"
                    value={assetFolder}
                    onChange={(ev) => setAssetFolder(ev.target.value)}
                    data-testid="pt-asset-folder-input"
                    className="w-full rounded border border-stroke-dark bg-card px-2.5 py-1.5 text-xs text-content-primary"
                  />
                </label>
                <label className="block text-xs">
                  <span className="mb-1 block text-content-secondary">Filename</span>
                  <input
                    type="text"
                    value={assetFilename}
                    onChange={(ev) => setAssetFilename(ev.target.value)}
                    data-testid="pt-asset-filename-input"
                    className="w-full rounded border border-stroke-dark bg-card px-2.5 py-1.5 text-xs text-content-primary"
                  />
                </label>
                <label className="block text-xs">
                  <span className="mb-1 block text-content-secondary">Alt Text</span>
                  <input
                    type="text"
                    value={assetAltText}
                    onChange={(ev) => setAssetAltText(ev.target.value)}
                    data-testid="pt-asset-alt-input"
                    className="w-full rounded border border-stroke-dark bg-card px-2.5 py-1.5 text-xs text-content-primary"
                  />
                </label>
              </div>

              <div className="rounded border border-stroke-dark bg-card/50 p-3 text-xs">
                {assetPreview.ok ? (
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-content-secondary">Target path:</span>
                      <code data-testid="pt-asset-target-path" className="rounded bg-product px-1.5 py-0.5 text-sky-300">
                        {assetPreview.path}
                      </code>
                      {assetPreview.deduplicated && (
                        <VscBadge tone="warning" testId="pt-asset-dedup-badge">AUTO-RENAMED</VscBadge>
                      )}
                    </div>
                    <div>
                      <span className="text-content-secondary">Snippet for {activeFilePath || 'index.html'}: </span>
                      <code data-testid="pt-asset-snippet" className="text-emerald-300">
                        {assetPreview.formatted.snippet}
                      </code>
                    </div>
                    {assetPreview.formatted.note && (
                      <p className="text-amber-300">{assetPreview.formatted.note}</p>
                    )}
                  </div>
                ) : (
                  <p data-testid="pt-asset-preview-error" className="text-rose-300">{assetPreview.error}</p>
                )}
              </div>

              {assetError && (
                <p data-testid="pt-asset-error" className="text-xs text-rose-300">{assetError}</p>
              )}

              <div className="flex items-center justify-end gap-2">
                <VscButton variant="secondary" size="sm" onClick={closeAndRestore}>Cancel</VscButton>
                <VscButton
                  variant="primary"
                  size="sm"
                  data-testid="pt-asset-confirm-btn"
                  disabled={!assetDataUrl || !assetPreview.ok}
                  onClick={handleConfirmAsset}
                >
                  Save Asset &amp; Insert Reference
                </VscButton>
              </div>
            </div>
          )}

          {/* ---------------- #108 PROJECT DEPENDENCY GRAPH ---------------- */}
          {activeTab === 'graph' && (
            <div role="tabpanel" aria-label="Project Dependency Graph" className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <VscBadge tone="neutral">Files: {depGraph.summary.fileCount}</VscBadge>
                <VscBadge tone="accent">Edges: {depGraph.summary.edgeCount}</VscBadge>
                <VscBadge tone={depGraph.summary.missingCount > 0 ? 'danger' : 'neutral'} testId="pt-graph-missing-badge">
                  Missing: {depGraph.summary.missingCount}
                </VscBadge>
                <VscBadge tone={depGraph.summary.cycleCount > 0 ? 'warning' : 'neutral'} testId="pt-graph-cycle-badge">
                  Cycles: {depGraph.summary.cycleCount}
                </VscBadge>
                <VscBadge tone="neutral">External: {depGraph.summary.externalCount}</VscBadge>
                <VscButton
                  variant="secondary"
                  size="sm"
                  icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                  data-testid="pt-graph-refresh-btn"
                  onClick={() => setGraphRefreshTick((n) => n + 1)}
                >
                  Refresh
                </VscButton>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                <VscSelect
                  label="Root File"
                  value={effectiveGraphRoot}
                  onChange={setGraphRoot}
                  ariaLabel="Graph root file"
                  testId="pt-graph-root-select"
                  options={depGraph.nodes.filter((n) => n.kind === 'file').map((n) => ({ value: n.id, label: n.id }))}
                />
                <VscSelect
                  label="Depth"
                  value={graphDepth}
                  onChange={setGraphDepth}
                  ariaLabel="Graph depth"
                  testId="pt-graph-depth-select"
                  options={[
                    { value: '1', label: 'Depth 1' },
                    { value: '2', label: 'Depth 2' },
                    { value: '3', label: 'Depth 3' },
                    { value: '5', label: 'Depth 5' },
                  ]}
                />
                <VscSelect
                  label="Direction"
                  value={graphDirection}
                  onChange={(v) => setGraphDirection(v as 'both' | 'out' | 'in')}
                  ariaLabel="Graph direction"
                  testId="pt-graph-dir-select"
                  options={[
                    { value: 'both', label: 'Incoming & Outgoing' },
                    { value: 'out', label: 'Outgoing Imports' },
                    { value: 'in', label: 'Reverse References' },
                  ]}
                />
                <label className="block text-xs">
                  <span className="mb-1 block text-content-secondary">Filter</span>
                  <input
                    type="search"
                    value={graphSearch}
                    onChange={(ev) => setGraphSearch(ev.target.value)}
                    placeholder="Filter path or module"
                    data-testid="pt-graph-search"
                    className="w-full rounded border border-stroke-dark bg-card px-2 py-1.5 text-xs text-content-primary"
                  />
                </label>
              </div>

              {depGraph.cycles.length > 0 && (
                <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-200" data-testid="pt-graph-cycles">
                  <strong>Circular dependencies detected:</strong>{' '}
                  {depGraph.cycles.map((c) => c.join(' -> ')).join(' | ')}
                </div>
              )}

              <div className="rounded border border-stroke-dark bg-card/40">
                <div className="border-b border-stroke-dark px-3 py-2 text-xs font-medium text-content-secondary">
                  Dependency Edges ({filteredGraph.edges.length}) — click any edge to open source location
                </div>
                <ul className="max-h-64 divide-y divide-stroke-dark overflow-y-auto text-xs">
                  {filteredGraph.edges.map((edge) => (
                    <li key={edge.id}>
                      <button
                        type="button"
                        data-testid="pt-graph-edge-row"
                        onClick={() => {
                          onNavigateToLocation(edge.from, edge.line, edge.column);
                          closeAndRestore();
                        }}
                        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-muted"
                      >
                        <span className="min-w-0 truncate">
                          <code className="text-sky-300">{edge.from}:{edge.line}</code>
                          <span className="mx-1.5 text-content-secondary">-&gt;</span>
                          <code className={edge.status === 'missing' ? 'text-rose-300' : edge.status === 'external' ? 'text-amber-300' : 'text-emerald-300'}>
                            {edge.specifier}
                          </code>
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          {edge.inCycle && <VscBadge tone="warning">CYCLE</VscBadge>}
                          <VscBadge tone={edge.status === 'missing' ? 'danger' : edge.status === 'external' ? 'warning' : 'neutral'}>
                            {edge.status.toUpperCase()}
                          </VscBadge>
                          <ExternalLink className="h-3 w-3 text-content-secondary" aria-hidden="true" />
                        </span>
                      </button>
                    </li>
                  ))}
                  {filteredGraph.edges.length === 0 && (
                    <li className="px-3 py-4 text-center text-content-secondary">No dependency edges matched the current filter.</li>
                  )}
                </ul>
              </div>

              {depGraph.dynamicImports.length > 0 && (
                <p className="text-xs text-content-secondary">
                  Unsupported dynamic imports detected (not resolved statically):{' '}
                  {depGraph.dynamicImports.map((d) => `${d.file}:${d.line}`).join(', ')}
                </p>
              )}
            </div>
          )}

          {/* ---------------- #102 LOCAL FOLDER EDITING ---------------- */}
          {activeTab === 'folder' && (
            <div role="tabpanel" aria-label="Local Folder Editing" className="space-y-4 text-xs">
              <div className="rounded border border-stroke-dark bg-card/50 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">File System Access API:</span>
                    <VscBadge tone={fsSupported ? 'success' : 'warning'} testId="pt-folder-support-badge">
                      {fsSupported ? 'SUPPORTED' : 'UNSUPPORTED — USE ZIP FALLBACK'}
                    </VscBadge>
                    {folderSession && (
                      <VscBadge tone={folderSession.permissionRevoked ? 'danger' : 'accent'}>
                        {folderSession.permissionRevoked ? 'PERMISSION REVOKED' : `CONNECTED: ${folderSession.folderName}`}
                      </VscBadge>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {!folderSession ? (
                      <VscButton
                        variant="primary"
                        size="sm"
                        icon={<FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />}
                        data-testid="pt-folder-connect-btn"
                        disabled={!fsSupported}
                        onClick={() => void handleConnectFolder()}
                      >
                        Open Local Folder
                      </VscButton>
                    ) : (
                      <>
                        <VscButton
                          variant="secondary"
                          size="sm"
                          icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                          onClick={() => void handleCheckExternalChanges()}
                        >
                          Detect External Changes
                        </VscButton>
                        <VscButton
                          variant="primary"
                          size="sm"
                          icon={<Save className="h-3.5 w-3.5" aria-hidden="true" />}
                          onClick={() => void handleSaveActiveToFolder(false)}
                        >
                          Save Active File
                        </VscButton>
                        {folderSession.permissionRevoked && (
                          <VscButton
                            variant="secondary"
                            size="sm"
                            onClick={() => void reauthorizeLocalFolder(projectId).then(() => setFolderTick((n) => n + 1))}
                          >
                            Reauthorize
                          </VscButton>
                        )}
                        <VscButton
                          variant="secondary"
                          size="sm"
                          icon={<Unlink className="h-3.5 w-3.5" aria-hidden="true" />}
                          data-testid="pt-folder-disconnect-btn"
                          onClick={() => {
                            disconnectLocalFolder(projectId);
                            setFolderChanges([]);
                            setFolderTick((n) => n + 1);
                            setStatusBanner({ tone: 'info', text: 'Disconnected local folder. Unsaved editor buffers preserved.' });
                          }}
                        >
                          Disconnect
                        </VscButton>
                      </>
                    )}
                    {onExportZipFallback && (
                      <VscButton
                        variant="secondary"
                        size="sm"
                        icon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                        data-testid="pt-folder-zip-fallback-btn"
                        onClick={onExportZipFallback}
                      >
                        Export ZIP Fallback
                      </VscButton>
                    )}
                  </div>
                </div>
                <p className="mt-2 text-content-secondary">
                  Direct folder handles stay strictly in memory (never persisted for guest sessions). Silent overwrites are blocked whenever disk content changes externally.
                </p>
              </div>

              {folderChanges.length > 0 && (
                <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 space-y-2">
                  <div className="font-medium text-rose-200">External Changes / Conflicts Detected</div>
                  {folderChanges.map((item) => (
                    <div key={item.path} className="flex flex-wrap items-center justify-between gap-2 rounded border border-stroke-dark bg-product/70 px-2.5 py-2">
                      <span>
                        <code>{item.path}</code> ({item.status})
                      </span>
                      <div className="flex gap-2">
                        {item.externalContent !== undefined && (
                          <VscButton
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                              onUpdateProjectFile(item.path, item.externalContent!);
                              setFolderChanges((prev) => prev.filter((c) => c.path !== item.path));
                              setStatusBanner({ tone: 'info', text: `Reloaded "${item.path}" from disk.` });
                            }}
                          >
                            Reload From Disk
                          </VscButton>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ---------------- #100 PATCH STUDIO ---------------- */}
          {activeTab === 'patch' && (
            <div role="tabpanel" aria-label="Patch Studio" className="space-y-3 text-xs">
              <label className="block">
                <span className="mb-1 block text-content-secondary">Paste unified diff (`--- a/...`, `+++ b/...`, `@@ -l,c +l,c @@`)</span>
                <textarea
                  value={patchText}
                  onChange={(ev) => setPatchText(ev.target.value)}
                  rows={6}
                  data-testid="pt-patch-input"
                  placeholder={'--- a/index.html\n+++ b/index.html\n@@ -1,3 +1,3 @@\n-<h1>Old</h1>\n+<h1>New</h1>'}
                  className="w-full rounded border border-stroke-dark bg-card p-2.5 font-mono text-xs text-content-primary"
                />
              </label>

              {parsedPatch && parsedPatch.errors.length > 0 && (
                <div className="rounded border border-rose-500/40 bg-rose-500/10 p-2.5 text-rose-200" data-testid="pt-patch-errors">
                  {parsedPatch.errors.map((err, i) => <div key={i}>{err}</div>)}
                </div>
              )}

              {parsedPatch && parsedPatch.files.length > 0 && (
                <div className="space-y-2">
                  {parsedPatch.files.map((pf) => (
                    <div key={pf.id} className="rounded border border-stroke-dark bg-card/40 p-2.5">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <code className="text-sky-300">{pf.targetPath}</code>
                        {pf.validationError && <VscBadge tone="danger">{pf.validationError}</VscBadge>}
                      </div>
                      <div className="space-y-2">
                        {pf.hunks.map((h) => {
                          const checked = selectedHunkIds.includes(h.id);
                          const chk = patchPreview?.hunkChecks.find((c) => c.hunkId === h.id);
                          return (
                            <div key={h.id} className="rounded border border-stroke-dark bg-product/70 p-2">
                              <div className="mb-1 flex items-center justify-between gap-2">
                                <label className="flex items-center gap-2">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    data-testid={`pt-patch-hunk-${h.id}`}
                                    onChange={(ev) => {
                                      setSelectedHunkIds((prev) =>
                                        ev.target.checked ? [...prev, h.id] : prev.filter((id) => id !== h.id),
                                      );
                                    }}
                                  />
                                  <code className="text-content-secondary">{h.header}</code>
                                </label>
                                {chk && (
                                  <VscBadge tone={chk.status === 'clean' ? 'success' : chk.status === 'conflict' ? 'danger' : 'neutral'}>
                                    {chk.status.toUpperCase()}
                                  </VscBadge>
                                )}
                              </div>
                              {chk?.reason && <p className="mb-1 text-rose-300">{chk.reason}</p>}
                              <pre className="max-h-28 overflow-auto font-mono text-[11px] leading-4">
                                {h.lines.map((l, idx) => (
                                  <div
                                    key={idx}
                                    className={
                                      l.kind === 'add'
                                        ? 'text-emerald-300'
                                        : l.kind === 'remove'
                                          ? 'text-rose-300'
                                          : 'text-content-secondary'
                                    }
                                  >
                                    {l.kind === 'add' ? '+' : l.kind === 'remove' ? '-' : ' '}
                                    {l.text}
                                  </div>
                                ))}
                              </pre>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2">
                {undoSnapshot && (
                  <VscButton
                    variant="secondary"
                    size="sm"
                    icon={<Undo2 className="h-3.5 w-3.5" aria-hidden="true" />}
                    data-testid="pt-patch-undo-btn"
                    onClick={handleUndoPatch}
                  >
                    Undo Last Patch
                  </VscButton>
                )}
                <VscButton
                  variant="primary"
                  size="sm"
                  data-testid="pt-patch-apply-btn"
                  disabled={!parsedPatch || selectedHunkIds.length === 0}
                  onClick={() => void handleApplyPatch()}
                >
                  Apply Selected Hunks
                </VscButton>
              </div>
            </div>
          )}

          {/* ---------------- #88 WORKSPACE SECRET SCANNER ---------------- */}
          {activeTab === 'secrets' && (
            <div role="tabpanel" aria-label="Workspace Secret Scanner" className="space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <VscButton
                    variant="primary"
                    size="sm"
                    data-testid="pt-secret-scan-btn"
                    onClick={() => runSecretScan()}
                  >
                    Scan Workspace Now
                  </VscButton>
                  {scanResult && (
                    <>
                      <VscBadge tone={scanResult.activeCount > 0 ? 'danger' : 'success'} testId="pt-secret-active-badge">
                        Active: {scanResult.activeCount}
                      </VscBadge>
                      <VscBadge tone="neutral" testId="pt-secret-excluded-badge">
                        Excluded: {scanResult.excludedCount}
                      </VscBadge>
                      <VscBadge tone="warning">Confirmed: {scanResult.confirmedCount}</VscBadge>
                      <VscBadge tone="neutral">Suspected: {scanResult.suspectedCount}</VscBadge>
                    </>
                  )}
                </div>
                {scanResult && (
                  <VscButton
                    variant="secondary"
                    size="sm"
                    icon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                    data-testid="pt-secret-export-btn"
                    onClick={handleDownloadMaskedReport}
                  >
                    Export Masked Summary
                  </VscButton>
                )}
              </div>

              <p className="text-content-secondary">
                All findings are strictly masked locally. Raw secret values are never stored, logged, or exported.
              </p>

              {scanResult && (
                <ul className="max-h-64 divide-y divide-stroke-dark rounded border border-stroke-dark bg-card/40 overflow-y-auto">
                  {scanResult.findings.map((f) => (
                    <li key={f.id} data-testid="pt-secret-finding-row" className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <code className="text-sky-300">{f.filePath}:{f.line}:{f.column}</code>
                          <VscBadge tone={f.confidence === 'confirmed-format' ? 'danger' : 'warning'}>{f.confidence}</VscBadge>
                          {f.excluded && <VscBadge tone="neutral">EXCLUDED</VscBadge>}
                        </div>
                        <div className="text-content-secondary">
                          {f.category} | Masked: <code className="text-amber-300">{f.maskedPreview}</code>
                        </div>
                      </div>
                      <div className="flex gap-1.5">
                        <VscButton
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            onNavigateToLocation(f.filePath, f.line, f.column);
                            closeAndRestore();
                          }}
                        >
                          Open
                        </VscButton>
                        {!f.excluded ? (
                          <VscButton
                            variant="secondary"
                            size="sm"
                            data-testid="pt-secret-exclude-btn"
                            onClick={() => {
                              addSecretExclusion(projectId, {
                                path: f.filePath,
                                ruleId: f.ruleId,
                                reason: 'Scoped exclusion added in Secret Scanner',
                              });
                              refreshStore();
                              runSecretScan(getProjectToolsState(projectId).secretExclusions);
                            }}
                          >
                            Exclude File+Rule
                          </VscButton>
                        ) : f.exclusionId ? (
                          <VscButton
                            variant="secondary"
                            size="sm"
                            data-testid="pt-secret-unexclude-btn"
                            onClick={() => {
                              removeSecretExclusion(projectId, f.exclusionId!);
                              refreshStore();
                              runSecretScan(getProjectToolsState(projectId).secretExclusions);
                            }}
                          >
                            Remove Exclusion
                          </VscButton>
                        ) : null}
                      </div>
                    </li>
                  ))}
                  {scanResult.findings.length === 0 && (
                    <li className="px-3 py-4 text-center text-emerald-300">No supported secret patterns detected.</li>
                  )}
                </ul>
              )}
            </div>
          )}

          {/* ---------------- #95 PROJECT WALKTHROUGH ---------------- */}
          {activeTab === 'walkthrough' && (
            <div role="tabpanel" aria-label="Project Walkthrough" className="space-y-4 text-xs">
              <div className="flex flex-wrap items-end gap-2">
                <label className="min-w-[180px] flex-1">
                  <span className="mb-1 block text-content-secondary">New Walkthrough Name</span>
                  <input
                    type="text"
                    value={newWtName}
                    onChange={(ev) => setNewWtName(ev.target.value)}
                    placeholder="e.g. Onboarding Tour"
                    data-testid="pt-wt-name-input"
                    className="w-full rounded border border-stroke-dark bg-card px-2.5 py-1.5 text-xs text-content-primary"
                  />
                </label>
                <VscButton
                  variant="primary"
                  size="sm"
                  icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                  data-testid="pt-wt-create-btn"
                  onClick={() => {
                    const wt = createWalkthrough(projectId, newWtName || 'Project Walkthrough');
                    setSelectedWtId(wt.id);
                    setNewWtName('');
                    refreshStore();
                  }}
                >
                  Create Walkthrough
                </VscButton>
                {storeState.walkthroughs.length > 0 && (
                  <div className="min-w-[200px]">
                    <VscSelect
                      label="Active Walkthrough"
                      value={activeWalkthrough?.id ?? ''}
                      onChange={setSelectedWtId}
                      ariaLabel="Select walkthrough"
                      testId="pt-wt-select"
                      options={storeState.walkthroughs.map((w) => ({ value: w.id, label: `${w.name} (${w.steps.length})` }))}
                    />
                  </div>
                )}
              </div>

              {activeWalkthrough && (
                <div className="space-y-3 rounded border border-stroke-dark bg-card/40 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold">{activeWalkthrough.name}</div>
                    <div className="flex gap-2">
                      <VscButton
                        variant="secondary"
                        size="sm"
                        disabled={activeWalkthrough.steps.length === 0 || activeWalkthrough.activeStepIndex <= 0}
                        onClick={() => {
                          setWalkthroughActiveStep(projectId, activeWalkthrough.id, activeWalkthrough.activeStepIndex - 1);
                          refreshStore();
                        }}
                      >
                        Prev
                      </VscButton>
                      <VscButton
                        variant="secondary"
                        size="sm"
                        disabled={
                          activeWalkthrough.steps.length === 0 ||
                          activeWalkthrough.activeStepIndex >= activeWalkthrough.steps.length - 1
                        }
                        onClick={() => {
                          setWalkthroughActiveStep(projectId, activeWalkthrough.id, activeWalkthrough.activeStepIndex + 1);
                          refreshStore();
                        }}
                      >
                        Next
                      </VscButton>
                      <VscButton
                        variant="secondary"
                        size="sm"
                        icon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                        onClick={() => {
                          deleteWalkthrough(projectId, activeWalkthrough.id);
                          setSelectedWtId('');
                          refreshStore();
                        }}
                      >
                        Delete
                      </VscButton>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
                    <input
                      type="text"
                      value={stepTitle}
                      onChange={(ev) => setStepTitle(ev.target.value)}
                      placeholder="Step title"
                      data-testid="pt-wt-step-title"
                      className="rounded border border-stroke-dark bg-product px-2 py-1.5 text-xs text-content-primary"
                    />
                    <input
                      type="text"
                      value={stepDesc}
                      onChange={(ev) => setStepDesc(ev.target.value)}
                      placeholder="Explanation"
                      data-testid="pt-wt-step-desc"
                      className="rounded border border-stroke-dark bg-product px-2 py-1.5 text-xs text-content-primary"
                    />
                    <VscSelect
                      label=""
                      value={stepFile}
                      onChange={setStepFile}
                      ariaLabel="Step target file"
                      testId="pt-wt-step-file"
                      options={projectFiles.map((f) => ({ value: f.path, label: f.path }))}
                    />
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min={1}
                        value={stepStart}
                        onChange={(ev) => setStepStart(ev.target.value)}
                        aria-label="Start line"
                        className="w-16 rounded border border-stroke-dark bg-product px-2 py-1.5 text-xs text-content-primary"
                      />
                      <span>-</span>
                      <input
                        type="number"
                        min={1}
                        value={stepEnd}
                        onChange={(ev) => setStepEnd(ev.target.value)}
                        aria-label="End line"
                        className="w-16 rounded border border-stroke-dark bg-product px-2 py-1.5 text-xs text-content-primary"
                      />
                    </div>
                    <VscButton
                      variant="primary"
                      size="sm"
                      data-testid="pt-wt-add-step-btn"
                      onClick={() => {
                        if (!stepFile) return;
                        addWalkthroughStep(projectId, activeWalkthrough.id, {
                          title: stepTitle || 'Step',
                          description: stepDesc,
                          filePath: stepFile,
                          startLine: Number(stepStart) || 1,
                          endLine: Number(stepEnd) || Number(stepStart) || 1,
                        });
                        setStepTitle('');
                        setStepDesc('');
                        refreshStore();
                      }}
                    >
                      Add Step
                    </VscButton>
                  </div>

                  <ul className="space-y-2">
                    {activeWalkthrough.steps.map((step, idx) => {
                      const val = stepValidations.get(step.id);
                      const isBroken = val && val.status !== 'valid';
                      const isCurrent = idx === activeWalkthrough.activeStepIndex;
                      return (
                        <li
                          key={step.id}
                          data-testid="pt-wt-step-row"
                          className={`rounded border p-2.5 ${
                            isCurrent ? 'border-sky-400 bg-sky-500/10' : 'border-stroke-dark bg-product/60'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-semibold">
                                  {idx + 1}. {step.title}
                                </span>
                                <code className={isBroken ? 'text-rose-300' : 'text-emerald-300'}>
                                  {step.filePath}:{step.startLine}-{step.endLine}
                                </code>
                                {isBroken && (
                                  <VscBadge tone="danger" testId="pt-wt-broken-badge">BROKEN REF</VscBadge>
                                )}
                              </div>
                              {step.description && <p className="mt-0.5 text-content-secondary">{step.description}</p>}
                              {isBroken && val?.reason && <p className="mt-0.5 text-rose-300">{val.reason}</p>}
                            </div>
                            <div className="flex flex-wrap items-center gap-1">
                              <VscButton
                                variant="secondary"
                                size="sm"
                                disabled={isBroken}
                                onClick={() => {
                                  setWalkthroughActiveStep(projectId, activeWalkthrough.id, idx);
                                  onNavigateToLocation(step.filePath, step.startLine, 1);
                                  closeAndRestore();
                                }}
                              >
                                Open
                              </VscButton>
                              <button
                                type="button"
                                aria-label="Move step up"
                                disabled={idx === 0}
                                data-testid={`pt-wt-up-${idx}`}
                                onClick={() => {
                                  reorderWalkthroughSteps(projectId, activeWalkthrough.id, idx, idx - 1);
                                  refreshStore();
                                }}
                                className="rounded p-1 hover:bg-muted disabled:opacity-40"
                              >
                                <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                aria-label="Move step down"
                                disabled={idx === activeWalkthrough.steps.length - 1}
                                data-testid={`pt-wt-down-${idx}`}
                                onClick={() => {
                                  reorderWalkthroughSteps(projectId, activeWalkthrough.id, idx, idx + 1);
                                  refreshStore();
                                }}
                                className="rounded p-1 hover:bg-muted disabled:opacity-40"
                              >
                                <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                aria-label="Remove step"
                                onClick={() => {
                                  removeWalkthroughStep(projectId, activeWalkthrough.id, step.id);
                                  refreshStore();
                                }}
                                className="rounded p-1 text-rose-300 hover:bg-muted"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                          {isBroken && (
                            <div className="mt-2 flex flex-wrap items-end gap-2 border-t border-stroke-dark pt-2">
                              <div className="min-w-[180px]">
                                <VscSelect
                                  label="Repair target file"
                                  value={repairTargetByStep[step.id] ?? projectFiles[0]?.path ?? ''}
                                  onChange={(v) => setRepairTargetByStep((prev) => ({ ...prev, [step.id]: v }))}
                                  ariaLabel="Repair broken reference file"
                                  testId={`pt-wt-repair-select-${idx}`}
                                  options={projectFiles.map((f) => ({ value: f.path, label: f.path }))}
                                />
                              </div>
                              <VscButton
                                variant="primary"
                                size="sm"
                                data-testid={`pt-wt-repair-btn-${idx}`}
                                onClick={() => {
                                  const nextFile = repairTargetByStep[step.id] ?? projectFiles[0]?.path;
                                  if (!nextFile) return;
                                  updateWalkthroughStep(projectId, activeWalkthrough.id, step.id, { filePath: nextFile });
                                  refreshStore();
                                  setStatusBanner({ tone: 'ok', text: `Repaired step "${step.title}" -> "${nextFile}".` });
                                }}
                              >
                                Repair Reference
                              </VscButton>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default ProjectToolsModal;
