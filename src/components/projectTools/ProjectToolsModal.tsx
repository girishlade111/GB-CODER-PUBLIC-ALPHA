/**
 * Project Productivity, Local Files, Patches & Security Tools Modal (Batch 03 / EXTRA-03F).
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
  Copy,
  Download,
  Edit3,
  ExternalLink,
  FolderOpen,
  GitBranch,
  GitCompare,
  Image as ImageIcon,
  Maximize2,
  Plus,
  RefreshCw,
  Save,
  ShieldAlert,
  Trash2,
  Undo2,
  Unlink,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { ProjectFile } from '../../types/files';
import { isGuestProjectId } from '../../services/guest/guestIdentity';
import { readProjectFiles } from '../../services/projects/projectDatabase';
import { VscBadge, VscButton, VscSelect } from '../ui/vscPrimitives';
import {
  buildRelativeAssetPath,
  dataUrlToByteLength,
  extractClipboardImageFile,
  extractClipboardText,
  formatAssetReference,
  formatByteSize,
  normalizeAssetFolder,
  processImageExplicitly,
  resolveUniqueAssetPath,
  sanitizeAssetFilename,
  validateImageAssetInput,
  validateImageMagicBytes,
  type AssetSnippetMode,
} from '../../services/projectTools/assetPaste';
import {
  buildProjectDependencyGraph,
  exportDependencyGraphDot,
  exportDependencyGraphJson,
  filterGraphByDepth,
} from '../../services/projectTools/dependencyGraph';
import {
  acknowledgeDiskBaseline,
  connectLocalFolder,
  createFileInLocalFolder,
  detectExternalChanges,
  disconnectLocalFolder,
  getLocalFolderSession,
  isFileSystemAccessSupported,
  reauthorizeLocalFolder,
  rescanLocalFolder,
  writeFileToLocalFolder,
  type ExternalChangeItem,
} from '../../services/projectTools/localFolderService';
import {
  buildSelectedUnifiedDiff,
  computePatchBaseline,
  evaluateAndApplyPatch,
  parseUnifiedDiff,
} from '../../services/projectTools/patchStudio';
import {
  SECRET_SCAN_RULES,
  buildMaskedSecretReport,
  scanWorkspaceForSecrets,
  scanWorkspaceForSecretsAsync,
  type WorkspaceSecretScanResult,
} from '../../services/projectTools/secretScanner';
import {
  addSecretExclusion,
  addWalkthroughStep,
  clearLastProjectToolsPersistError,
  createWalkthrough,
  deleteWalkthrough,
  duplicateWalkthroughStep,
  exportWalkthroughJson,
  getLastProjectToolsPersistError,
  getProjectToolsState,
  hydrateProjectToolsState,
  importWalkthroughJson,
  removeSecretExclusion,
  removeWalkthroughStep,
  reorderWalkthroughSteps,
  setWalkthroughActiveStep,
  toggleWalkthroughStepCompleted,
  updateWalkthroughMeta,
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
  onDeleteProjectFile?: (path: string) => boolean | void;
  onRenameProjectFile?: (oldPath: string, newPath: string) => boolean | void;
  onApplyAtomicPatch?: (
    nextFiles: ProjectFile[],
    baseline: Map<string, string>,
    meta: { projectId: string },
  ) => Promise<{ ok: boolean; conflicts?: string[]; projectMissing?: boolean; error?: string }>;
  onGetEditorSelection?: () => { filePath: string; startLine: number; endLine: number } | null;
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

function triggerTextDownload(filename: string, content: string, mime = 'application/json') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeFileSlug(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, '_') || 'project';
}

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
  onDeleteProjectFile,
  onRenameProjectFile,
  onApplyAtomicPatch,
  onGetEditorSelection,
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
  const [persistError, setPersistError] = useState<string | null>(null);

  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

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
      if (active && mountedRef.current && projectIdRef.current === projectId) {
        setStoreState({ ...loaded });
        setPersistError(getLastProjectToolsPersistError());
      }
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

  const refreshStore = useCallback(() => {
    setStoreState({ ...getProjectToolsState(projectId) });
    window.setTimeout(() => {
      if (mountedRef.current && projectIdRef.current === projectId) {
        setPersistError(getLastProjectToolsPersistError());
      }
    }, 50);
  }, [projectId]);

  const mergedFiles = useMemo(() => {
    return projectFiles.map((f) =>
      Object.prototype.hasOwnProperty.call(latestBuffers, f.path)
        ? { ...f, content: latestBuffers[f.path] }
        : f,
    );
  }, [projectFiles, latestBuffers]);

  /* ---------------- #113 Paste Image as Asset ---------------- */
  const [originalAssetUrl, setOriginalAssetUrl] = useState<string>('');
  const [assetDataUrl, setAssetDataUrl] = useState<string>('');
  const [assetMime, setAssetMime] = useState<string>('');
  const [assetSize, setAssetSize] = useState<number>(0);
  const [originalAssetSize, setOriginalAssetSize] = useState<number>(0);
  const [assetDims, setAssetDims] = useState<{ w: number; h: number } | null>(null);
  const [originalAssetDims, setOriginalAssetDims] = useState<{ w: number; h: number } | null>(null);
  const [assetFolder, setAssetFolder] = useState<string>('assets');
  const [assetFilename, setAssetFilename] = useState<string>('pasted-image.png');
  const [assetAltText, setAssetAltText] = useState<string>('Pasted image');
  const [assetTransliterated, setAssetTransliterated] = useState<boolean>(false);
  const [assetSnippetMode, setAssetSnippetMode] = useState<string>('auto');
  const [assetClipboardText, setAssetClipboardText] = useState<string>('');
  const [assetProcessed, setAssetProcessed] = useState<boolean>(false);
  const [resizeMaxWidth, setResizeMaxWidth] = useState<string>('1200');
  const [resizeQuality, setResizeQuality] = useState<string>('0.85');
  const [resizeFormat, setResizeFormat] = useState<'image/webp' | 'image/jpeg' | 'image/png'>('image/webp');
  const [assetError, setAssetError] = useState<string | null>(null);
  const [lastCreatedAssetPath, setLastCreatedAssetPath] = useState<string | null>(null);
  const assetInputRef = useRef<HTMLInputElement>(null);

  const clearAssetSelection = useCallback(() => {
    setOriginalAssetUrl('');
    setAssetDataUrl('');
    setAssetMime('');
    setAssetSize(0);
    setOriginalAssetSize(0);
    setAssetDims(null);
    setOriginalAssetDims(null);
    setAssetProcessed(false);
    setAssetTransliterated(false);
    setAssetClipboardText('');
    setAssetError(null);
  }, []);

  const ingestImageFile = useCallback((file: File | null, companionText = '') => {
    if (!file) return;
    const expectedProject = projectIdRef.current;
    setAssetError(null);
    setAssetClipboardText(companionText);
    const check = validateImageAssetInput({ mimeType: file.type, sizeBytes: file.size });
    if (!check.ok) {
      setAssetError(check.error ?? 'Invalid image file.');
      setAssetDataUrl('');
      setOriginalAssetUrl('');
      setAssetDims(null);
      return;
    }

    const bufReader = new FileReader();
    bufReader.onload = () => {
      if (!mountedRef.current || projectIdRef.current !== expectedProject) return;
      const arr = bufReader.result instanceof ArrayBuffer ? new Uint8Array(bufReader.result) : new Uint8Array();
      const magic = validateImageMagicBytes(arr, file.type);
      if (!magic.ok) {
        setAssetError(magic.error ?? 'Malformed or unrecognized image payload.');
        setAssetDataUrl('');
        setOriginalAssetUrl('');
        setAssetDims(null);
        return;
      }

      const dataReader = new FileReader();
      dataReader.onload = () => {
        if (!mountedRef.current || projectIdRef.current !== expectedProject) return;
        const result = typeof dataReader.result === 'string' ? dataReader.result : '';
        const img = new Image();
        img.onload = () => {
          if (!mountedRef.current || projectIdRef.current !== expectedProject) return;
          const dims = { w: img.naturalWidth || img.width, h: img.naturalHeight || img.height };
          setOriginalAssetUrl(result);
          setAssetDataUrl(result);
          setAssetMime(file.type);
          setAssetSize(file.size);
          setOriginalAssetSize(file.size);
          setAssetDims(dims);
          setOriginalAssetDims(dims);
          setAssetProcessed(false);
          const sane = sanitizeAssetFilename(file.name || `pasted-image.${check.extension}`, file.type);
          if (sane.ok) {
            setAssetFilename(sane.filename);
            setAssetTransliterated(Boolean(sane.transliterated));
          }
        };
        img.onerror = () => {
          if (!mountedRef.current || projectIdRef.current !== expectedProject) return;
          setAssetError('Image could not be decoded. The file may be corrupted.');
          setAssetDataUrl('');
          setOriginalAssetUrl('');
          setAssetDims(null);
        };
        img.src = result;
      };
      dataReader.onerror = () => setAssetError('Failed to read image data.');
      dataReader.readAsDataURL(file);
    };
    bufReader.onerror = () => setAssetError('Failed to inspect image header.');
    bufReader.readAsArrayBuffer(file.slice(0, 4096));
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
    const override = assetSnippetMode === 'auto' ? undefined : (assetSnippetMode as AssetSnippetMode);
    const formatted = formatAssetReference(targetDoc, rel, assetAltText, override);
    return { ok: true as const, ...resolved, rel, formatted, transliterated: Boolean(nameCheck.transliterated) };
  }, [assetFolder, assetFilename, assetMime, projectFiles, activeFilePath, assetAltText, assetSnippetMode]);

  const handleApplyExplicitResize = useCallback(async () => {
    if (!originalAssetUrl || assetMime === 'image/svg+xml') return;
    const res = await processImageExplicitly({
      dataUrl: originalAssetUrl,
      targetMime: resizeFormat,
      maxWidth: Number(resizeMaxWidth) || 1200,
      quality: Number(resizeQuality) || 0.85,
    });
    if (!res.ok || !res.dataUrl) {
      setAssetError(res.error ?? 'Could not process image.');
      return;
    }
    setAssetDataUrl(res.dataUrl);
    setAssetMime(res.mimeType ?? resizeFormat);
    setAssetSize(res.byteSize ?? dataUrlToByteLength(res.dataUrl));
    if (res.width && res.height) setAssetDims({ w: res.width, h: res.height });
    setAssetProcessed(true);
    setAssetError(null);
    const ext = resizeFormat === 'image/jpeg' ? 'jpg' : resizeFormat === 'image/webp' ? 'webp' : 'png';
    const base = assetFilename.replace(/\.[^.]+$/, '');
    setAssetFilename(`${base}.${ext}`);
  }, [originalAssetUrl, assetMime, resizeFormat, resizeMaxWidth, resizeQuality, assetFilename]);

  const handleRevertToOriginal = useCallback(() => {
    if (!originalAssetUrl) return;
    setAssetDataUrl(originalAssetUrl);
    setAssetSize(originalAssetSize);
    setAssetDims(originalAssetDims);
    setAssetProcessed(false);
    setStatusBanner({ tone: 'info', text: 'Reverted to original unmodified image.' });
  }, [originalAssetUrl, originalAssetSize, originalAssetDims]);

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
    setLastCreatedAssetPath(assetPreview.path);
    if (assetPreview.formatted.mode !== 'path-only') {
      onInsertEditorSnippet(assetPreview.formatted.snippet);
    } else if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(assetPreview.formatted.snippet).catch(() => {});
    }
    setStatusBanner({
      tone: 'ok',
      text: `Created "${assetPreview.path}" (${formatByteSize(assetSize)})${assetPreview.deduplicated ? ' (auto-renamed to avoid overwrite)' : ''}.`,
    });
    clearAssetSelection();
  }, [assetDataUrl, assetPreview, assetSize, onCreateAssetFile, onInsertEditorSnippet, clearAssetSelection]);

  const handleUndoAssetCreation = useCallback(() => {
    if (!lastCreatedAssetPath || !onDeleteProjectFile) return;
    const ok = onDeleteProjectFile(lastCreatedAssetPath);
    if (ok !== false) {
      setStatusBanner({ tone: 'info', text: `Removed newly created asset "${lastCreatedAssetPath}".` });
      setLastCreatedAssetPath(null);
    }
  }, [lastCreatedAssetPath, onDeleteProjectFile]);

  /* ---------------- #108 Project Dependency Graph ---------------- */
  const [graphRefreshTick, setGraphRefreshTick] = useState(0);
  const [graphSearch, setGraphSearch] = useState('');
  const [graphRoot, setGraphRoot] = useState<string>('');
  const [graphDepth, setGraphDepth] = useState<string>('2');
  const [graphDirection, setGraphDirection] = useState<'both' | 'out' | 'in'>('both');
  const [graphExtFilter, setGraphExtFilter] = useState<string>('all');
  const [graphViewMode, setGraphViewMode] = useState<'list' | 'visual'>('list');
  const [graphZoom, setGraphZoom] = useState<number>(1);
  const [graphPan, setGraphPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [showAllEdges, setShowAllEdges] = useState<boolean>(false);
  const [showUnused, setShowUnused] = useState<boolean>(false);
  const dragRef = useRef<{ active: boolean; x: number; y: number; px: number; py: number }>({
    active: false,
    x: 0,
    y: 0,
    px: 0,
    py: 0,
  });

  const mergedGraphFiles = useMemo(() => {
    void graphRefreshTick;
    return mergedFiles;
  }, [mergedFiles, graphRefreshTick]);

  const depGraph = useMemo(() => buildProjectDependencyGraph(mergedGraphFiles), [mergedGraphFiles]);

  const availableExts = useMemo(() => {
    const s = new Set<string>();
    for (const n of depGraph.nodes) {
      if (n.kind === 'file' && n.ext) s.add(n.ext);
    }
    return Array.from(s).sort();
  }, [depGraph]);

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
      if (graphExtFilter !== 'all') {
        const fromExt = depGraph.nodes.find((n) => n.id === e.from)?.ext ?? '';
        const toExt = depGraph.nodes.find((n) => n.id === e.to)?.ext ?? '';
        if (fromExt !== graphExtFilter && toExt !== graphExtFilter) return false;
      }
      if (!q) return true;
      return (
        e.from.toLowerCase().includes(q) ||
        e.to.toLowerCase().includes(q) ||
        e.specifier.toLowerCase().includes(q)
      );
    });

    const nodes = depGraph.nodes.filter((n) => {
      if (!depthFiltered.nodeIds.has(n.id)) return false;
      if (graphExtFilter !== 'all' && n.kind === 'file' && n.ext !== graphExtFilter && !edges.some((e) => e.from === n.id || e.to === n.id)) {
        return false;
      }
      if (!q) return true;
      return n.id.toLowerCase().includes(q) || edges.some((e) => e.from === n.id || e.to === n.id);
    });
    return { nodes, edges };
  }, [depGraph, effectiveGraphRoot, graphDepth, graphDirection, graphSearch, graphExtFilter]);

  const visualLayout = useMemo(() => {
    const cappedNodes = filteredGraph.nodes.slice(0, 60);
    const idSet = new Set(cappedNodes.map((n) => n.id));
    const cappedEdges = filteredGraph.edges.filter((e) => idSet.has(e.from) && idSet.has(e.to));
    const cx = 360;
    const cy = 190;
    const rx = Math.min(280, Math.max(110, cappedNodes.length * 16));
    const ry = Math.min(145, Math.max(70, cappedNodes.length * 9));
    const pos = new Map<string, { x: number; y: number }>();
    cappedNodes.forEach((n, idx) => {
      if (n.id === effectiveGraphRoot) {
        pos.set(n.id, { x: cx, y: cy });
      } else {
        const angle = (2 * Math.PI * idx) / Math.max(1, cappedNodes.length);
        pos.set(n.id, { x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) });
      }
    });
    return { nodes: cappedNodes, edges: cappedEdges, pos, truncatedVisual: filteredGraph.nodes.length > 60 };
  }, [filteredGraph, effectiveGraphRoot]);

  /* ---------------- #102 Local Folder Editing ---------------- */
  const fsSupported = isFileSystemAccessSupported();
  const [folderTick, setFolderTick] = useState(0);
  const [folderChanges, setFolderChanges] = useState<ExternalChangeItem[]>([]);
  const [folderExcludeInput, setFolderExcludeInput] = useState('coverage, .turbo');
  const [newLocalFilePath, setNewLocalFilePath] = useState('');
  const [compareChangePath, setCompareChangePath] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [confirmOverwritePath, setConfirmOverwritePath] = useState<string | null>(null);

  const folderSession = useMemo(() => {
    void folderTick;
    return getLocalFolderSession(projectId);
  }, [projectId, folderTick]);

  const parseExtraExcludes = useCallback(
    () => folderExcludeInput.split(',').map((s) => s.trim()).filter(Boolean),
    [folderExcludeInput],
  );

  const handleFallbackZip = useCallback(async () => {
    if (onExportZipFallback) {
      onExportZipFallback();
      return;
    }
    try {
      const { createZipBlob, downloadBlob, zipFilename } = await import('../../services/projectArchiveService');
      const blob = await createZipBlob(
        { name: projectName, projectType: 'plain', files: mergedFiles } as never,
        { projectName },
      );
      downloadBlob(blob, zipFilename(projectName));
      setStatusBanner({ tone: 'ok', text: 'Exported project ZIP fallback.' });
    } catch (err) {
      setStatusBanner({ tone: 'err', text: err instanceof Error ? err.message : 'ZIP export failed.' });
    }
  }, [onExportZipFallback, projectName, mergedFiles]);

  const handleConnectFolder = useCallback(async () => {
    const res = await connectLocalFolder(projectId, { extraSkipDirs: parseExtraExcludes() });
    setFolderTick((n) => n + 1);
    if (!res.ok) {
      setStatusBanner({ tone: 'err', text: res.error ?? 'Folder connection failed.' });
      return;
    }
    setStatusBanner({
      tone: 'ok',
      text: `Connected "${res.session?.folderName}" (${res.importedFiles?.length ?? 0} supported file(s) tracked in memory, mode: ${res.session?.permissionMode}).`,
    });
    setFolderChanges([]);
  }, [projectId, parseExtraExcludes]);

  const handleRescanFolder = useCallback(async () => {
    const res = await rescanLocalFolder(projectId, parseExtraExcludes());
    setFolderTick((n) => n + 1);
    if (!res.ok) {
      setStatusBanner({ tone: 'err', text: res.error ?? 'Rescan failed.' });
      return;
    }
    setFolderChanges(res.changes);
    setStatusBanner({
      tone: res.changes.length > 0 ? 'err' : 'ok',
      text: `Rescanned folder: ${res.added.length} added, ${res.removed.length} missing, ${res.changes.length} external change(s).`,
    });
  }, [projectId, parseExtraExcludes]);

  const handleCheckExternalChanges = useCallback(async () => {
    const changes = await detectExternalChanges(projectId);
    setFolderChanges(changes);
    setFolderTick((n) => n + 1);
    setStatusBanner({
      tone: changes.length > 0 ? 'err' : 'ok',
      text: changes.length > 0 ? `Detected ${changes.length} external change(s) or permission issue(s).` : 'No external modifications detected.',
    });
  }, [projectId]);

  const handleSaveFileToFolder = useCallback(async (targetPath: string, forceOverwrite = false) => {
    const content = Object.prototype.hasOwnProperty.call(latestBuffers, targetPath)
      ? latestBuffers[targetPath]
      : projectFiles.find((f) => f.path === targetPath)?.content ?? '';
    const res = await writeFileToLocalFolder({ projectId, path: targetPath, content, forceOverwrite });
    setFolderTick((n) => n + 1);
    setConfirmOverwritePath(null);
    if (!res.ok) {
      setStatusBanner({ tone: 'err', text: res.error ?? 'Write blocked.' });
      if (res.conflict && (res.externalContent !== undefined || res.deleted)) {
        setFolderChanges((prev) => [
          ...prev.filter((c) => c.path !== targetPath),
          {
            path: targetPath,
            status: res.deleted ? 'deleted-externally' : 'modified-externally',
            externalContent: res.externalContent,
            error: res.error,
          },
        ]);
      }
      return;
    }
    setFolderChanges((prev) => prev.filter((c) => c.path !== targetPath));
    setStatusBanner({ tone: 'ok', text: `Saved "${targetPath}" to connected local folder.` });
  }, [latestBuffers, projectFiles, projectId]);

  const handleCreateLocalFile = useCallback(async () => {
    const clean = newLocalFilePath.trim();
    if (!clean) return;
    const res = await createFileInLocalFolder({ projectId, path: clean, content: '' });
    setFolderTick((n) => n + 1);
    if (!res.ok) {
      setStatusBanner({ tone: 'err', text: res.error ?? 'Could not create file in local folder.' });
      return;
    }
    onCreateAssetFile(clean, '');
    setNewLocalFilePath('');
    setStatusBanner({ tone: 'ok', text: `Created "${clean}" in connected local folder.` });
  }, [newLocalFilePath, projectId, onCreateAssetFile]);

  const hasDirtyTrackedLocal = useMemo(() => {
    if (!folderSession) return false;
    return Object.keys(latestBuffers).some((p) => folderSession.files.has(p));
  }, [folderSession, latestBuffers]);

  /* ---------------- #100 Patch Studio ---------------- */
  const [patchText, setPatchText] = useState('');
  const [selectedHunkIds, setSelectedHunkIds] = useState<string[]>([]);
  const [selectedFileIds, setSelectedFileIds] = useState<string[]>([]);
  const [patchDiffView, setPatchDiffView] = useState<'unified' | 'side-by-side'>('unified');
  const [patchConflictMsg, setPatchConflictMsg] = useState<string | null>(null);
  const [confirmDeletePatch, setConfirmDeletePatch] = useState(false);
  const [undoSnapshot, setUndoSnapshot] = useState<Record<string, string | null> | null>(null);
  const [patchBaseline, setPatchBaseline] = useState<Map<string, string> | null>(null);
  const [patchBaselineFiles, setPatchBaselineFiles] = useState<ProjectFile[] | null>(null);
  const [patchRefreshTick, setPatchRefreshTick] = useState(0);

  const parsedPatch = useMemo(() => (patchText.trim() ? parseUnifiedDiff(patchText) : null), [patchText]);

  const capturePatchBaselineFromDb = useCallback(async () => {
    const expectedProject = projectIdRef.current;
    if (isGuest) {
      const localMap = computePatchBaseline(projectFiles);
      setPatchBaseline(localMap);
      setPatchBaselineFiles(projectFiles);
      return;
    }
    try {
      const persisted = await readProjectFiles(expectedProject);
      if (!mountedRef.current || projectIdRef.current !== expectedProject) return;
      const baseList = persisted.length > 0 ? persisted : projectFiles;
      setPatchBaseline(computePatchBaseline(baseList));
      setPatchBaselineFiles(baseList);
    } catch {
      if (!mountedRef.current || projectIdRef.current !== expectedProject) return;
      setPatchBaseline(computePatchBaseline(projectFiles));
      setPatchBaselineFiles(projectFiles);
    }
  }, [isGuest, projectFiles]);

  useEffect(() => {
    if (!parsedPatch) {
      setSelectedHunkIds([]);
      setSelectedFileIds([]);
      setPatchConflictMsg(null);
      setConfirmDeletePatch(false);
      return;
    }
    setSelectedHunkIds(parsedPatch.files.flatMap((f) => f.hunks.map((h) => h.id)));
    setSelectedFileIds(parsedPatch.files.map((f) => f.id));
    setPatchConflictMsg(null);
    setConfirmDeletePatch(false);
    void capturePatchBaselineFromDb();
  }, [parsedPatch, patchRefreshTick]); // eslint-disable-line react-hooks/exhaustive-deps

  const patchEvalSource = patchBaselineFiles ?? projectFiles;

  const patchPreview = useMemo(() => {
    if (!parsedPatch || parsedPatch.files.length === 0) return null;
    return evaluateAndApplyPatch({
      persistedFiles: patchEvalSource.map((f) => ({ path: f.path, content: f.content })),
      latestBuffers,
      parsedFiles: parsedPatch.files,
      selectedHunkIds: new Set(selectedHunkIds),
      selectedFileIds: new Set(selectedFileIds),
      dryRun: true,
    });
  }, [parsedPatch, patchEvalSource, latestBuffers, selectedHunkIds, selectedFileIds]);

  const hasDestructiveSelected = useMemo(() => {
    if (!parsedPatch) return false;
    return parsedPatch.files.some(
      (pf) => pf.isDeleteFile && pf.hunks.some((h) => selectedHunkIds.includes(h.id)),
    );
  }, [parsedPatch, selectedHunkIds]);

  const handleApplyPatch = useCallback(async () => {
    if (!parsedPatch) return;
    if (hasDestructiveSelected && !confirmDeletePatch) {
      setConfirmDeletePatch(true);
      setStatusBanner({ tone: 'info', text: 'Patch deletes file(s). Click Confirm Delete & Apply to proceed.' });
      return;
    }
    setConfirmDeletePatch(false);
    setPatchConflictMsg(null);

    const expectedProject = projectIdRef.current;
    const baseFiles = patchBaselineFiles ?? projectFiles;
    const res = evaluateAndApplyPatch({
      persistedFiles: baseFiles.map((f) => ({ path: f.path, content: f.content })),
      latestBuffers,
      parsedFiles: parsedPatch.files,
      selectedHunkIds: new Set(selectedHunkIds),
      selectedFileIds: new Set(selectedFileIds),
      dryRun: false,
    });
    if (!res.ok) {
      const msg = `Patch blocked: ${res.conflicts[0]?.reason ?? 'Conflict detected.'}`;
      setPatchConflictMsg(msg);
      setStatusBanner({ tone: 'err', text: msg });
      return;
    }
    if (res.appliedCount === 0) {
      setStatusBanner({ tone: 'info', text: 'Select at least one hunk or file change to apply.' });
      return;
    }

    // Create recovery checkpoint on non-guest projects before applying
    if (!isGuest) {
      try {
        const { checkpointStore } = await import('../../services/checkpoints/checkpointStore');
        await checkpointStore.createCheckpoint({
          projectId: expectedProject,
          name: 'Pre-Patch Studio Recovery',
          trigger: 'manual',
          files: mergedFiles.map((f) => ({ path: f.path, content: f.content, language: f.language })),
        });
      } catch {
        // Undo snapshot remains available even if checkpoint store unavailable
      }
    }

    if (!mountedRef.current || projectIdRef.current !== expectedProject) return;

    if (onApplyAtomicPatch) {
      const deleteSet = new Set(res.deletedFiles);
      const nextMap = new Map<string, ProjectFile>();
      for (const f of baseFiles) {
        if (deleteSet.has(f.path)) continue;
        nextMap.set(f.path, f);
      }
      for (const rn of res.renamedFiles) {
        const oldEntry = nextMap.get(rn.from);
        if (oldEntry) {
          nextMap.delete(rn.from);
          nextMap.set(rn.to, { ...oldEntry, path: rn.to });
        }
      }
      for (const [filePath, nextContent] of Object.entries(res.updatedFiles)) {
        const existing = nextMap.get(filePath);
        if (existing) {
          nextMap.set(filePath, { ...existing, content: nextContent });
        } else {
          const ext = filePath.split('.').pop()?.toLowerCase() ?? 'txt';
          const lang = ext === 'ts' || ext === 'tsx' ? 'typescript' : ext === 'html' ? 'html' : ext === 'css' ? 'css' : ext === 'json' ? 'json' : 'javascript';
          nextMap.set(filePath, { path: filePath, content: nextContent, language: lang as ProjectFile['language'] });
        }
      }

      const baseline = patchBaseline ?? computePatchBaseline(baseFiles);
      const atomicRes = await onApplyAtomicPatch(Array.from(nextMap.values()), baseline, {
        projectId: expectedProject,
      });
      if (!mountedRef.current || projectIdRef.current !== expectedProject) return;
      if (!atomicRes.ok) {
        const msg = atomicRes.error ?? 'Patch blocked due to concurrent modification in another tab.';
        setPatchConflictMsg(msg);
        setStatusBanner({ tone: 'err', text: msg });
        return;
      }
    } else {
      for (const rn of res.renamedFiles) {
        onRenameProjectFile?.(rn.from, rn.to);
      }
      for (const delPath of res.deletedFiles) {
        onDeleteProjectFile?.(delPath);
      }
      for (const [filePath, nextContent] of Object.entries(res.updatedFiles)) {
        if (projectFiles.some((f) => f.path === filePath)) {
          onUpdateProjectFile(filePath, nextContent);
        } else {
          onCreateAssetFile(filePath, nextContent);
        }
      }
    }

    setUndoSnapshot(res.undoSnapshot);
    const touchedCount =
      Object.keys(res.updatedFiles).length + res.deletedFiles.length + res.renamedFiles.length;
    setStatusBanner({
      tone: 'ok',
      text: `Applied ${res.appliedCount} hunk(s) across ${touchedCount} file(s).`,
    });
    void capturePatchBaselineFromDb();
  }, [
    parsedPatch,
    hasDestructiveSelected,
    confirmDeletePatch,
    patchBaselineFiles,
    patchBaseline,
    projectFiles,
    latestBuffers,
    selectedHunkIds,
    selectedFileIds,
    isGuest,
    mergedFiles,
    onApplyAtomicPatch,
    onRenameProjectFile,
    onDeleteProjectFile,
    onUpdateProjectFile,
    onCreateAssetFile,
    capturePatchBaselineFromDb,
  ]);

  const handleUndoPatch = useCallback(() => {
    if (!undoSnapshot) return;
    for (const [filePath, orig] of Object.entries(undoSnapshot)) {
      if (orig === null) {
        onDeleteProjectFile?.(filePath);
      } else if (projectFiles.some((f) => f.path === filePath)) {
        onUpdateProjectFile(filePath, orig);
      } else {
        onCreateAssetFile(filePath, orig);
      }
    }
    setUndoSnapshot(null);
    setStatusBanner({ tone: 'ok', text: 'Restored source files from patch undo snapshot.' });
    void capturePatchBaselineFromDb();
  }, [undoSnapshot, projectFiles, onDeleteProjectFile, onUpdateProjectFile, onCreateAssetFile, capturePatchBaselineFromDb]);

  const handleCopySelectedPatch = useCallback(() => {
    if (!parsedPatch) return;
    const diff = buildSelectedUnifiedDiff(parsedPatch.files, new Set(selectedHunkIds));
    if (!diff) return;
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(diff).then(() => {
        setStatusBanner({ tone: 'ok', text: 'Copied selected patch hunks to clipboard.' });
      }).catch(() => {
        setStatusBanner({ tone: 'err', text: 'Clipboard write denied.' });
      });
    }
  }, [parsedPatch, selectedHunkIds]);

  /* ---------------- #88 Workspace Secret Scanner ---------------- */
  const [scanResult, setScanResult] = useState<WorkspaceSecretScanResult | null>(null);
  const [scanRunning, setScanRunning] = useState(false);
  const [scanProgress, setScanProgress] = useState<{ done: number; total: number } | null>(null);
  const [secretFilterQuery, setSecretFilterQuery] = useState('');
  const [secretFilterRule, setSecretFilterRule] = useState('all');
  const [secretFilterSeverity, setSecretFilterSeverity] = useState('all');
  const [secretFilterStatus, setSecretFilterStatus] = useState('all');
  const scanAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      scanAbortRef.current?.abort();
    };
  }, []);

  const runSecretScan = useCallback(async (exclusionsOverride = storeState.secretExclusions) => {
    scanAbortRef.current?.abort();
    const ctrl = new AbortController();
    scanAbortRef.current = ctrl;
    const expectedProject = projectIdRef.current;

    if (mergedFiles.length <= 40) {
      const res = scanWorkspaceForSecrets(mergedFiles, exclusionsOverride, expectedProject);
      setScanResult(res);
      setScanProgress(null);
      setScanRunning(false);
      setStatusBanner({
        tone: res.activeCount > 0 ? 'err' : 'ok',
        text: `Scanned ${res.scannedFiles} file(s) (${res.skippedBinaryFiles} binary skipped): ${res.activeCount} active finding(s), ${res.excludedCount} excluded (masked).`,
      });
      return;
    }

    setScanRunning(true);
    setScanProgress({ done: 0, total: mergedFiles.length });
    const res = await scanWorkspaceForSecretsAsync(mergedFiles, exclusionsOverride, expectedProject, {
      signal: ctrl.signal,
      onProgress: (done, total) => {
        if (mountedRef.current && projectIdRef.current === expectedProject) {
          setScanProgress({ done, total });
        }
      },
    });
    if (!mountedRef.current || projectIdRef.current !== expectedProject) return;
    setScanRunning(false);
    setScanResult(res);
    setStatusBanner({
      tone: res.cancelled ? 'info' : res.activeCount > 0 ? 'err' : 'ok',
      text: res.cancelled
        ? `Scan cancelled after ${res.scannedFiles} file(s).`
        : `Scanned ${res.scannedFiles} file(s): ${res.activeCount} active finding(s), ${res.excludedCount} excluded (masked).`,
    });
  }, [mergedFiles, storeState.secretExclusions]);

  const filteredSecretFindings = useMemo(() => {
    if (!scanResult) return [];
    const q = secretFilterQuery.trim().toLowerCase();
    return scanResult.findings.filter((f) => {
      if (secretFilterRule !== 'all' && f.ruleId !== secretFilterRule) return false;
      if (secretFilterSeverity !== 'all' && f.severity !== secretFilterSeverity) return false;
      if (secretFilterStatus === 'active' && f.excluded) return false;
      if (secretFilterStatus === 'excluded' && !f.excluded) return false;
      if (q && !f.filePath.toLowerCase().includes(q) && !f.category.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [scanResult, secretFilterQuery, secretFilterRule, secretFilterSeverity, secretFilterStatus]);

  const handleDownloadMaskedReport = useCallback(() => {
    if (!scanResult) return;
    triggerTextDownload(
      `secret-scan-masked-${safeFileSlug(projectName)}.json`,
      buildMaskedSecretReport(scanResult),
    );
  }, [scanResult, projectName]);

  /* ---------------- #95 Project Walkthrough ---------------- */
  const [newWtName, setNewWtName] = useState('');
  const [newWtDesc, setNewWtDesc] = useState('');
  const [selectedWtId, setSelectedWtId] = useState<string>('');
  const [stepTitle, setStepTitle] = useState('');
  const [stepDesc, setStepDesc] = useState('');
  const [stepFile, setStepFile] = useState(activeFilePath || projectFiles[0]?.path || '');
  const [stepStart, setStepStart] = useState('1');
  const [stepEnd, setStepEnd] = useState('1');
  const [editingStepId, setEditingStepId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editFile, setEditFile] = useState('');
  const [editStart, setEditStart] = useState('1');
  const [editEnd, setEditEnd] = useState('1');
  const [repairTargetByStep, setRepairTargetByStep] = useState<Record<string, string>>({});
  const [wtPreviewMode, setWtPreviewMode] = useState(false);
  const [confirmDeleteWt, setConfirmDeleteWt] = useState(false);
  const wtImportRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!stepFile && projectFiles[0]?.path) {
      setStepFile(activeFilePath || projectFiles[0].path);
    }
  }, [projectFiles, activeFilePath, stepFile]);

  const activeWalkthrough = storeState.walkthroughs.find((w) => w.id === selectedWtId) ?? storeState.walkthroughs[0] ?? null;
  const stepValidations = useMemo(() => {
    if (!activeWalkthrough) return new Map<string, { status: 'valid' | 'missing-file' | 'invalid-range' | 'invalid-path'; reason?: string }>();
    const map = new Map<string, { status: 'valid' | 'missing-file' | 'invalid-range' | 'invalid-path'; reason?: string }>();
    for (const v of validateWalkthroughSteps(activeWalkthrough.steps, mergedGraphFiles)) {
      map.set(v.stepId, { status: v.status, reason: v.reason });
    }
    return map;
  }, [activeWalkthrough, mergedGraphFiles]);

  const wtCompletedCount = activeWalkthrough?.completedStepIds?.length ?? 0;
  const wtTotalCount = activeWalkthrough?.steps.length ?? 0;
  const wtProgressPct = wtTotalCount > 0 ? Math.round((wtCompletedCount / wtTotalCount) * 100) : 0;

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

        {persistError && (
          <div
            data-testid="pt-persist-error"
            className="mx-4 mt-3 flex items-center justify-between gap-2 rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
          >
            <span>Storage warning: {persistError}</span>
            <button
              type="button"
              onClick={() => {
                clearLastProjectToolsPersistError();
                setPersistError(null);
              }}
              className="underline hover:text-rose-200"
            >
              Dismiss
            </button>
          </div>
        )}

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
                    ingestImageFile(file, extractClipboardText(ev.clipboardData));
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
                <p className="text-content-secondary" data-testid="pt-asset-meta">
                  {assetDataUrl
                    ? `${assetMime}${assetDims ? ` | ${assetDims.w}x${assetDims.h} px` : ''} | ${formatByteSize(assetSize)}${assetProcessed ? ` (original: ${formatByteSize(originalAssetSize)})` : ''}`
                    : 'Paste an image here (Ctrl+V) or select a PNG, JPEG, GIF, WebP, or SVG file (max 2 MB).'}
                </p>
                <div className="flex flex-wrap justify-center gap-2">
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
                    <VscButton variant="secondary" size="sm" onClick={clearAssetSelection}>
                      Cancel Image
                    </VscButton>
                  )}
                  {lastCreatedAssetPath && onDeleteProjectFile && (
                    <VscButton
                      variant="secondary"
                      size="sm"
                      icon={<Undo2 className="h-3.5 w-3.5" aria-hidden="true" />}
                      data-testid="pt-asset-undo-btn"
                      onClick={handleUndoAssetCreation}
                    >
                      Undo Last Asset
                    </VscButton>
                  )}
                </div>
              </div>

              {assetClipboardText && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs text-sky-200" data-testid="pt-asset-clipboard-text-notice">
                  <span>Clipboard contained both image and text ({assetClipboardText.length} chars).</span>
                  <VscButton
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      onInsertEditorSnippet(assetClipboardText);
                      clearAssetSelection();
                      closeAndRestore();
                    }}
                  >
                    Insert Text Instead
                  </VscButton>
                </div>
              )}

              {originalAssetUrl && assetMime !== 'image/svg+xml' && (
                <div className="rounded border border-stroke-dark bg-card/40 p-3 text-xs space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-content-primary">Optional Resize / Compress (explicit only)</span>
                    {assetProcessed && (
                      <VscBadge tone="warning" testId="pt-asset-processed-badge">
                        PROCESSED: {formatByteSize(assetSize)} vs {formatByteSize(originalAssetSize)}
                      </VscBadge>
                    )}
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-4 items-end">
                    <label className="block">
                      <span className="mb-1 block text-content-secondary">Max Width (px)</span>
                      <input
                        type="number"
                        min={16}
                        max={4096}
                        value={resizeMaxWidth}
                        onChange={(ev) => setResizeMaxWidth(ev.target.value)}
                        data-testid="pt-asset-resize-width"
                        className="w-full rounded border border-stroke-dark bg-product px-2 py-1 text-xs text-content-primary"
                      />
                    </label>
                    <label className="block">
                      <span className="mb-1 block text-content-secondary">Quality (0.1 to 1)</span>
                      <input
                        type="number"
                        min={0.1}
                        max={1}
                        step={0.05}
                        value={resizeQuality}
                        onChange={(ev) => setResizeQuality(ev.target.value)}
                        data-testid="pt-asset-resize-quality"
                        className="w-full rounded border border-stroke-dark bg-product px-2 py-1 text-xs text-content-primary"
                      />
                    </label>
                    <VscSelect
                      label="Output Format"
                      value={resizeFormat}
                      onChange={(v) => setResizeFormat(v as 'image/webp' | 'image/jpeg' | 'image/png')}
                      ariaLabel="Resize output format"
                      testId="pt-asset-resize-format"
                      options={[
                        { value: 'image/webp', label: 'WebP' },
                        { value: 'image/jpeg', label: 'JPEG' },
                        { value: 'image/png', label: 'PNG' },
                      ]}
                    />
                    <div className="flex gap-1.5">
                      <VscButton
                        variant="secondary"
                        size="sm"
                        data-testid="pt-asset-resize-apply-btn"
                        onClick={() => void handleApplyExplicitResize()}
                      >
                        Apply
                      </VscButton>
                      {assetProcessed && (
                        <VscButton
                          variant="secondary"
                          size="sm"
                          data-testid="pt-asset-resize-revert-btn"
                          onClick={handleRevertToOriginal}
                        >
                          Revert
                        </VscButton>
                      )}
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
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
                <VscSelect
                  label="Snippet Format"
                  value={assetSnippetMode}
                  onChange={setAssetSnippetMode}
                  ariaLabel="Snippet insertion format"
                  testId="pt-asset-snippet-mode"
                  options={[
                    { value: 'auto', label: 'Auto (by file)' },
                    { value: 'html', label: 'HTML <img>' },
                    { value: 'markdown', label: 'Markdown ![]()' },
                    { value: 'css', label: 'CSS url()' },
                    { value: 'js', label: 'JS new URL()' },
                    { value: 'path-only', label: 'Relative path' },
                  ]}
                />
              </div>

              {(assetTransliterated || (assetPreview.ok && assetPreview.transliterated)) && (
                <p className="text-xs text-amber-300" data-testid="pt-asset-translit-note">
                  Filename normalized to ASCII characters to match workspace path safety rules.
                </p>
              )}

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
                      <code data-testid="pt-asset-snippet" className="break-all text-emerald-300">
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
              <div className="flex flex-wrap items-center justify-between gap-2">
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
                  {depGraph.summary.aliasCount > 0 && (
                    <VscBadge tone="warning" testId="pt-graph-alias-badge">
                      Aliases: {depGraph.summary.aliasCount}
                    </VscBadge>
                  )}
                  <VscBadge tone="neutral">{depGraph.durationMs} ms</VscBadge>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <VscButton
                    variant={graphViewMode === 'list' ? 'primary' : 'secondary'}
                    size="sm"
                    data-testid="pt-graph-mode-list"
                    onClick={() => setGraphViewMode('list')}
                  >
                    List
                  </VscButton>
                  <VscButton
                    variant={graphViewMode === 'visual' ? 'primary' : 'secondary'}
                    size="sm"
                    data-testid="pt-graph-mode-visual"
                    onClick={() => setGraphViewMode('visual')}
                  >
                    Graph
                  </VscButton>
                  <VscButton
                    variant="secondary"
                    size="sm"
                    icon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                    data-testid="pt-graph-export-json"
                    onClick={() => triggerTextDownload(`dep-graph-${safeFileSlug(projectName)}.json`, exportDependencyGraphJson(depGraph))}
                  >
                    JSON
                  </VscButton>
                  <VscButton
                    variant="secondary"
                    size="sm"
                    data-testid="pt-graph-export-dot"
                    onClick={() => triggerTextDownload(`dep-graph-${safeFileSlug(projectName)}.dot`, exportDependencyGraphDot(depGraph), 'text/vnd.graphviz')}
                  >
                    DOT
                  </VscButton>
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
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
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
                    { value: '8', label: 'Depth 8' },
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
                <VscSelect
                  label="File Type"
                  value={graphExtFilter}
                  onChange={setGraphExtFilter}
                  ariaLabel="Filter by file extension"
                  testId="pt-graph-ext-select"
                  options={[
                    { value: 'all', label: 'All types' },
                    ...availableExts.map((ext) => ({ value: ext, label: `.${ext}` })),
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

              {depGraph.truncated && (
                <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-200">
                  Graph analysis capped at the first {depGraph.summary.fileCount} files for responsiveness.
                </div>
              )}

              {graphViewMode === 'visual' ? (
                <div className="rounded border border-stroke-dark bg-card/40 p-2">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-content-secondary">
                      Drag canvas to pan. Click any file node to focus or open.
                      {visualLayout.truncatedVisual ? ' (Showing first 60 nodes.)' : ''}
                    </span>
                    <div className="flex gap-1">
                      <VscButton variant="secondary" size="sm" aria-label="Zoom in" onClick={() => setGraphZoom((z) => Math.min(2.5, +(z + 0.2).toFixed(2)))}>
                        <ZoomIn className="h-3.5 w-3.5" aria-hidden="true" />
                      </VscButton>
                      <VscButton variant="secondary" size="sm" aria-label="Zoom out" onClick={() => setGraphZoom((z) => Math.max(0.4, +(z - 0.2).toFixed(2)))}>
                        <ZoomOut className="h-3.5 w-3.5" aria-hidden="true" />
                      </VscButton>
                      <VscButton variant="secondary" size="sm" aria-label="Reset graph view" onClick={() => { setGraphZoom(1); setGraphPan({ x: 0, y: 0 }); }}>
                        <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </VscButton>
                    </div>
                  </div>
                  <svg
                    viewBox="0 0 720 380"
                    className="h-72 w-full cursor-grab rounded border border-stroke-dark bg-product active:cursor-grabbing"
                    data-testid="pt-graph-svg"
                    onMouseDown={(ev) => {
                      dragRef.current = { active: true, x: ev.clientX, y: ev.clientY, px: graphPan.x, py: graphPan.y };
                    }}
                    onMouseMove={(ev) => {
                      if (!dragRef.current.active) return;
                      setGraphPan({
                        x: dragRef.current.px + (ev.clientX - dragRef.current.x),
                        y: dragRef.current.py + (ev.clientY - dragRef.current.y),
                      });
                    }}
                    onMouseUp={() => { dragRef.current.active = false; }}
                    onMouseLeave={() => { dragRef.current.active = false; }}
                  >
                    <g transform={`translate(${graphPan.x} ${graphPan.y}) scale(${graphZoom})`}>
                      {visualLayout.edges.map((e) => {
                        const a = visualLayout.pos.get(e.from);
                        const b = visualLayout.pos.get(e.to);
                        if (!a || !b) return null;
                        const stroke = e.inCycle
                          ? '#f59e0b'
                          : e.status === 'missing'
                            ? '#f43f5e'
                            : e.status === 'alias'
                              ? '#a855f7'
                              : e.status === 'external'
                                ? '#fb923c'
                                : '#38bdf8';
                        return (
                          <line
                            key={e.id}
                            x1={a.x}
                            y1={a.y}
                            x2={b.x}
                            y2={b.y}
                            stroke={stroke}
                            strokeOpacity={0.7}
                            strokeWidth={e.inCycle ? 2.2 : 1.3}
                            strokeDasharray={e.status === 'missing' ? '4 3' : undefined}
                          />
                        );
                      })}
                      {visualLayout.nodes.map((n) => {
                        const p = visualLayout.pos.get(n.id);
                        if (!p) return null;
                        const fill = n.kind === 'missing' ? '#9f1239' : n.kind === 'alias' ? '#6b21a8' : n.kind === 'external' ? '#9a3412' : n.inCycle ? '#92400e' : '#0c4a6e';
                        return (
                          <g
                            key={n.id}
                            className="cursor-pointer"
                            onClick={() => {
                              if (n.kind === 'file') {
                                setGraphRoot(n.id);
                              }
                            }}
                            onDoubleClick={() => {
                              if (n.kind === 'file') {
                                onNavigateToLocation(n.id, 1, 1);
                                closeAndRestore();
                              }
                            }}
                          >
                            <circle cx={p.x} cy={p.y} r={n.id === effectiveGraphRoot ? 14 : 10} fill={fill} stroke={n.inCycle ? '#fbbf24' : '#cbd5e1'} strokeWidth={1.2} />
                            <text x={p.x} y={p.y + 22} textAnchor="middle" fill="#e2e8f0" fontSize="10">
                              {n.label.slice(0, 18)} ({n.incomingCount}/{n.outgoingCount})
                            </text>
                          </g>
                        );
                      })}
                    </g>
                  </svg>
                </div>
              ) : (
                <div className="rounded border border-stroke-dark bg-card/40">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stroke-dark px-3 py-2 text-xs text-content-secondary">
                    <span>Dependency Edges ({filteredGraph.edges.length}): click any edge to open source location</span>
                    {filteredGraph.edges.length > 40 && (
                      <button
                        type="button"
                        className="text-sky-300 underline"
                        onClick={() => setShowAllEdges((v) => !v)}
                      >
                        {showAllEdges ? 'Collapse to 40' : `Show all ${filteredGraph.edges.length}`}
                      </button>
                    )}
                  </div>
                  <ul className="max-h-64 divide-y divide-stroke-dark overflow-y-auto text-xs">
                    {(showAllEdges ? filteredGraph.edges : filteredGraph.edges.slice(0, 40)).map((edge) => (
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
                            <code className={edge.status === 'missing' ? 'text-rose-300' : edge.status === 'alias' ? 'text-purple-300' : edge.status === 'external' ? 'text-amber-300' : 'text-emerald-300'}>
                              {edge.specifier}
                            </code>
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5">
                            {edge.inCycle && <VscBadge tone="warning">CYCLE</VscBadge>}
                            <VscBadge tone={edge.status === 'missing' ? 'danger' : edge.status === 'alias' || edge.status === 'external' ? 'warning' : 'neutral'}>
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
              )}

              <div className="flex flex-wrap gap-3 text-xs text-content-secondary">
                {depGraph.dynamicImports.length > 0 && (
                  <p data-testid="pt-graph-dynamic-notes">
                    Unsupported computed dynamic imports (not resolved statically):{' '}
                    {depGraph.dynamicImports.slice(0, 12).map((d) => `${d.file}:${d.line}`).join(', ')}
                    {depGraph.dynamicImports.length > 12 ? ` (+${depGraph.dynamicImports.length - 12} more)` : ''}
                  </p>
                )}
              </div>

              {depGraph.potentiallyUnusedFiles.length > 0 && (
                <div className="rounded border border-stroke-dark bg-card/40 p-2.5 text-xs">
                  <button
                    type="button"
                    data-testid="pt-graph-unused-toggle"
                    onClick={() => setShowUnused((v) => !v)}
                    className="flex w-full items-center justify-between text-left font-medium text-content-secondary hover:text-content-primary"
                  >
                    <span>Potentially unused files ({depGraph.potentiallyUnusedFiles.length})</span>
                    <span>{showUnused ? 'Hide' : 'Show'}</span>
                  </button>
                  {showUnused && (
                    <div className="mt-2 space-y-1">
                      <p className="text-content-secondary">
                        Static analysis only: entry points, dynamic imports, HTML templates, and configs may appear here without being unused.
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {depGraph.potentiallyUnusedFiles.slice(0, 40).map((f) => (
                          <button
                            key={f}
                            type="button"
                            onClick={() => {
                              onNavigateToLocation(f, 1, 1);
                              closeAndRestore();
                            }}
                            className="rounded border border-stroke-dark bg-product px-2 py-0.5 font-mono text-[11px] text-sky-300 hover:bg-muted"
                          >
                            {f}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ---------------- #102 LOCAL FOLDER EDITING ---------------- */}
          {activeTab === 'folder' && (
            <div role="tabpanel" aria-label="Local Folder Editing" className="space-y-4 text-xs">
              <div className="rounded border border-stroke-dark bg-card/50 p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">File System Access API:</span>
                    <VscBadge tone={fsSupported ? 'success' : 'warning'} testId="pt-folder-support-badge">
                      {fsSupported ? 'SUPPORTED' : 'UNSUPPORTED (USE ZIP FALLBACK)'}
                    </VscBadge>
                    {folderSession && (
                      <>
                        <VscBadge tone={folderSession.permissionRevoked ? 'danger' : folderSession.permissionMode === 'read' ? 'warning' : 'accent'}>
                          {folderSession.permissionRevoked
                            ? 'PERMISSION REVOKED'
                            : folderSession.permissionMode === 'read'
                              ? `READ-ONLY: ${folderSession.folderName}`
                              : `CONNECTED: ${folderSession.folderName}`}
                        </VscBadge>
                        <VscBadge tone="neutral">{folderSession.files.size} tracked</VscBadge>
                      </>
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
                          data-testid="pt-folder-rescan-btn"
                          onClick={() => void handleRescanFolder()}
                        >
                          Rescan
                        </VscButton>
                        <VscButton
                          variant="secondary"
                          size="sm"
                          onClick={() => void handleCheckExternalChanges()}
                        >
                          Check Changes
                        </VscButton>
                        <VscButton
                          variant="primary"
                          size="sm"
                          icon={<Save className="h-3.5 w-3.5" aria-hidden="true" />}
                          disabled={!activeFilePath}
                          onClick={() => activeFilePath && void handleSaveFileToFolder(activeFilePath, false)}
                        >
                          Save Active File
                        </VscButton>
                        {(folderSession.permissionRevoked || folderSession.permissionMode === 'read') && (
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
                            if (hasDirtyTrackedLocal && !confirmDisconnect) {
                              setConfirmDisconnect(true);
                              setStatusBanner({ tone: 'info', text: 'Unsaved edits exist on tracked files. Click Disconnect again to confirm (buffers remain in editor).' });
                              return;
                            }
                            disconnectLocalFolder(projectId);
                            setFolderChanges([]);
                            setConfirmDisconnect(false);
                            setFolderTick((n) => n + 1);
                            setStatusBanner({ tone: 'info', text: 'Disconnected local folder. Unsaved editor buffers preserved.' });
                          }}
                        >
                          {confirmDisconnect ? 'Confirm Disconnect' : 'Disconnect'}
                        </VscButton>
                      </>
                    )}
                    <VscButton
                      variant="secondary"
                      size="sm"
                      icon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                      data-testid="pt-folder-zip-fallback-btn"
                      onClick={() => void handleFallbackZip()}
                    >
                      Export ZIP Fallback
                    </VscButton>
                  </div>
                </div>

                <label className="block max-w-md">
                  <span className="mb-1 block text-content-secondary">Extra excluded directories (comma-separated; defaults skip node_modules, .git, dist, build, .next, .cache)</span>
                  <input
                    type="text"
                    value={folderExcludeInput}
                    onChange={(ev) => setFolderExcludeInput(ev.target.value)}
                    data-testid="pt-folder-exclude-input"
                    className="w-full rounded border border-stroke-dark bg-product px-2 py-1 text-xs text-content-primary"
                  />
                </label>

                <p className="text-content-secondary">
                  Direct folder handles stay strictly in memory (never persisted on reload or guest sessions). Write permission is never requested automatically on load. Browser APIs cannot guarantee atomic cross-application writes.
                </p>
              </div>

              {folderSession && (
                <div className="rounded border border-stroke-dark bg-card/40 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">Tracked Files ({folderSession.files.size})</span>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={newLocalFilePath}
                        onChange={(ev) => setNewLocalFilePath(ev.target.value)}
                        placeholder="new-file.js"
                        data-testid="pt-folder-newfile-input"
                        className="rounded border border-stroke-dark bg-product px-2 py-1 text-xs text-content-primary"
                      />
                      <VscButton
                        variant="secondary"
                        size="sm"
                        icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                        onClick={() => void handleCreateLocalFile()}
                      >
                        Create
                      </VscButton>
                    </div>
                  </div>
                  <ul className="max-h-40 divide-y divide-stroke-dark overflow-y-auto">
                    {Array.from(folderSession.files.values()).map((snap) => (
                      <li key={snap.path} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                        <span className="flex items-center gap-2">
                          <code className="text-sky-300">{snap.path}</code>
                          {snap.lastSaveStatus && (
                            <VscBadge tone={snap.lastSaveStatus === 'saved' ? 'success' : snap.lastSaveStatus === 'read-only' ? 'warning' : 'danger'}>
                              {snap.lastSaveStatus.toUpperCase()}
                            </VscBadge>
                          )}
                        </span>
                        <div className="flex gap-1.5">
                          <VscButton
                            variant="secondary"
                            size="sm"
                            onClick={() => {
                              onNavigateToLocation(snap.path, 1, 1);
                              closeAndRestore();
                            }}
                          >
                            Open
                          </VscButton>
                          <VscButton
                            variant="secondary"
                            size="sm"
                            onClick={() => void handleSaveFileToFolder(snap.path, false)}
                          >
                            Save
                          </VscButton>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {folderChanges.length > 0 && (
                <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 space-y-2" data-testid="pt-folder-conflicts">
                  <div className="font-medium text-rose-200">External Changes / Conflicts Detected</div>
                  {folderChanges.map((item) => {
                    const localContent = Object.prototype.hasOwnProperty.call(latestBuffers, item.path)
                      ? latestBuffers[item.path]
                      : projectFiles.find((f) => f.path === item.path)?.content ?? '';
                    const isComparing = compareChangePath === item.path;
                    return (
                      <div key={item.path} className="space-y-2 rounded border border-stroke-dark bg-product/70 p-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span>
                            <code>{item.path}</code> ({item.status})
                          </span>
                          <div className="flex flex-wrap gap-1.5">
                            {item.externalContent !== undefined && (
                              <VscButton
                                variant="secondary"
                                size="sm"
                                onClick={() => setCompareChangePath(isComparing ? null : item.path)}
                              >
                                {isComparing ? 'Hide Compare' : 'Compare'}
                              </VscButton>
                            )}
                            {item.externalContent !== undefined && (
                              <VscButton
                                variant="secondary"
                                size="sm"
                                onClick={() => {
                                  onUpdateProjectFile(item.path, item.externalContent!);
                                  acknowledgeDiskBaseline(projectId, item.path, item.externalContent!);
                                  setFolderChanges((prev) => prev.filter((c) => c.path !== item.path));
                                  setFolderTick((n) => n + 1);
                                  setStatusBanner({ tone: 'info', text: `Reloaded "${item.path}" from disk.` });
                                }}
                              >
                                Reload From Disk
                              </VscButton>
                            )}
                            <VscButton
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                setFolderChanges((prev) => prev.filter((c) => c.path !== item.path));
                                setStatusBanner({ tone: 'info', text: `Retained local edits for "${item.path}".` });
                              }}
                            >
                              Keep Local
                            </VscButton>
                            {item.status === 'modified-externally' && (
                              <VscButton
                                variant="secondary"
                                size="sm"
                                onClick={() => {
                                  if (confirmOverwritePath === item.path) {
                                    void handleSaveFileToFolder(item.path, true);
                                  } else {
                                    setConfirmOverwritePath(item.path);
                                  }
                                }}
                              >
                                {confirmOverwritePath === item.path ? 'Confirm Overwrite Disk' : 'Overwrite Disk'}
                              </VscButton>
                            )}
                          </div>
                        </div>
                        {isComparing && item.externalContent !== undefined && (
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div>
                              <div className="mb-1 text-content-secondary">Editor Version</div>
                              <pre className="max-h-36 overflow-auto rounded border border-stroke-dark bg-card p-2 font-mono text-[11px]">{localContent}</pre>
                            </div>
                            <div>
                              <div className="mb-1 text-content-secondary">Disk Version</div>
                              <pre className="max-h-36 overflow-auto rounded border border-stroke-dark bg-card p-2 font-mono text-[11px]">{item.externalContent}</pre>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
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

              {parsedPatch && parsedPatch.files.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    <VscButton
                      variant="secondary"
                      size="sm"
                      data-testid="pt-patch-select-all"
                      onClick={() => {
                        setSelectedHunkIds(parsedPatch.files.flatMap((f) => f.hunks.map((h) => h.id)));
                        setSelectedFileIds(parsedPatch.files.map((f) => f.id));
                      }}
                    >
                      Select All
                    </VscButton>
                    <VscButton
                      variant="secondary"
                      size="sm"
                      data-testid="pt-patch-deselect-all"
                      onClick={() => {
                        setSelectedHunkIds([]);
                        setSelectedFileIds([]);
                      }}
                    >
                      Deselect All
                    </VscButton>
                    <VscButton
                      variant="secondary"
                      size="sm"
                      icon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                      data-testid="pt-patch-refresh-btn"
                      onClick={() => {
                        setPatchConflictMsg(null);
                        setPatchRefreshTick((n) => n + 1);
                        setStatusBanner({ tone: 'info', text: 'Revalidated patch against latest persisted project state.' });
                      }}
                    >
                      Refresh Patch
                    </VscButton>
                    <VscButton
                      variant="secondary"
                      size="sm"
                      icon={<Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                      data-testid="pt-patch-copy-btn"
                      onClick={handleCopySelectedPatch}
                    >
                      Copy Selected
                    </VscButton>
                  </div>
                  <div className="flex gap-1.5">
                    <VscButton
                      variant={patchDiffView === 'unified' ? 'primary' : 'secondary'}
                      size="sm"
                      onClick={() => setPatchDiffView('unified')}
                    >
                      Unified
                    </VscButton>
                    <VscButton
                      variant={patchDiffView === 'side-by-side' ? 'primary' : 'secondary'}
                      size="sm"
                      data-testid="pt-patch-sidebyside-btn"
                      onClick={() => setPatchDiffView('side-by-side')}
                    >
                      Side-by-Side
                    </VscButton>
                  </div>
                </div>
              )}

              {patchConflictMsg && (
                <div className="rounded border border-rose-500/40 bg-rose-500/10 p-2.5 text-rose-200" data-testid="pt-patch-conflict-banner">
                  <strong>Conflict / Blocked:</strong> {patchConflictMsg} Refresh the patch to reload the latest persisted files before retrying.
                </div>
              )}

              {parsedPatch && parsedPatch.errors.length > 0 && (
                <div className="rounded border border-rose-500/40 bg-rose-500/10 p-2.5 text-rose-200" data-testid="pt-patch-errors">
                  {parsedPatch.errors.map((err, i) => <div key={i}>{err}</div>)}
                </div>
              )}

              {parsedPatch && parsedPatch.files.length > 0 && (
                <div className="space-y-2">
                  {parsedPatch.files.map((pf) => {
                    const pfHunkIds = pf.hunks.map((h) => h.id);
                    const allFileChecked = pfHunkIds.length > 0
                      ? pfHunkIds.every((id) => selectedHunkIds.includes(id))
                      : selectedFileIds.includes(pf.id);
                    return (
                      <div key={pf.id} className="rounded border border-stroke-dark bg-card/40 p-2.5">
                        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                          <label className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={allFileChecked}
                              onChange={(ev) => {
                                if (ev.target.checked) {
                                  setSelectedFileIds((prev) => Array.from(new Set([...prev, pf.id])));
                                  setSelectedHunkIds((prev) => Array.from(new Set([...prev, ...pfHunkIds])));
                                } else {
                                  setSelectedFileIds((prev) => prev.filter((id) => id !== pf.id));
                                  setSelectedHunkIds((prev) => prev.filter((id) => !pfHunkIds.includes(id)));
                                }
                              }}
                            />
                            <code className="text-sky-300">
                              {pf.isRename ? `${pf.oldPath} -> ${pf.newPath}` : pf.targetPath}
                            </code>
                            {pf.isNewFile && <VscBadge tone="accent">NEW</VscBadge>}
                            {pf.isDeleteFile && <VscBadge tone="danger">DELETE</VscBadge>}
                            {pf.isRename && <VscBadge tone="warning">RENAME</VscBadge>}
                            <span className="text-emerald-300">+{pf.additions}</span>
                            <span className="text-rose-300">-{pf.deletions}</span>
                          </label>
                          <div className="flex items-center gap-2">
                            {pf.validationError && <VscBadge tone="danger">{pf.validationError}</VscBadge>}
                            {projectFiles.some((f) => f.path === pf.targetPath) && (
                              <VscButton
                                variant="secondary"
                                size="sm"
                                onClick={() => {
                                  onNavigateToLocation(pf.targetPath, pf.hunks[0]?.oldStart || 1, 1);
                                  closeAndRestore();
                                }}
                              >
                                Jump
                              </VscButton>
                            )}
                          </div>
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
                                    <VscBadge
                                      tone={
                                        chk.status === 'clean'
                                          ? 'success'
                                          : chk.status === 'conflict' || chk.status === 'unsupported'
                                            ? 'danger'
                                            : 'neutral'
                                      }
                                    >
                                      {chk.status.toUpperCase()}
                                    </VscBadge>
                                  )}
                                </div>
                                {chk?.reason && <p className="mb-1 text-rose-300">{chk.reason}</p>}
                                {patchDiffView === 'unified' ? (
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
                                ) : (
                                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                    <pre className="max-h-28 overflow-auto rounded border border-stroke-dark bg-card p-1.5 font-mono text-[11px] leading-4">
                                      {h.lines.filter((l) => l.kind !== 'add').map((l, idx) => (
                                        <div key={idx} className={l.kind === 'remove' ? 'text-rose-300' : 'text-content-secondary'}>
                                          {l.text}
                                        </div>
                                      ))}
                                    </pre>
                                    <pre className="max-h-28 overflow-auto rounded border border-stroke-dark bg-card p-1.5 font-mono text-[11px] leading-4">
                                      {h.lines.filter((l) => l.kind !== 'remove').map((l, idx) => (
                                        <div key={idx} className={l.kind === 'add' ? 'text-emerald-300' : 'text-content-secondary'}>
                                          {l.text}
                                        </div>
                                      ))}
                                    </pre>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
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
                  disabled={!parsedPatch || (selectedHunkIds.length === 0 && selectedFileIds.length === 0)}
                  onClick={() => void handleApplyPatch()}
                >
                  {confirmDeletePatch ? 'Confirm Delete & Apply' : 'Apply Selected Hunks'}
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
                    disabled={scanRunning}
                    onClick={() => void runSecretScan()}
                  >
                    {scanRunning ? 'Scanning...' : 'Scan Workspace Now'}
                  </VscButton>
                  {scanRunning && (
                    <VscButton
                      variant="secondary"
                      size="sm"
                      data-testid="pt-secret-cancel-btn"
                      onClick={() => scanAbortRef.current?.abort()}
                    >
                      Cancel
                    </VscButton>
                  )}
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
                      <VscBadge tone="neutral">{scanResult.durationMs} ms</VscBadge>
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

              {scanProgress && scanRunning && (
                <div className="space-y-1">
                  <div className="h-1.5 w-full overflow-hidden rounded bg-card">
                    <div
                      className="h-full bg-[#0078d4]"
                      style={{ width: `${Math.round((scanProgress.done / Math.max(1, scanProgress.total)) * 100)}%` }}
                    />
                  </div>
                  <p className="text-content-secondary">Scanned {scanProgress.done} / {scanProgress.total} files...</p>
                </div>
              )}

              <p className="text-content-secondary">
                All findings are strictly masked locally and never transmitted externally. Heuristic scanning cannot guarantee the absence of secrets. Private backups preserve your local workspace, while public share links block detected credentials.
              </p>

              {scanResult && (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                  <label className="block">
                    <span className="mb-1 block text-content-secondary">Filter File / Rule</span>
                    <input
                      type="search"
                      value={secretFilterQuery}
                      onChange={(ev) => setSecretFilterQuery(ev.target.value)}
                      placeholder="Filter path or label"
                      data-testid="pt-secret-filter-query"
                      className="w-full rounded border border-stroke-dark bg-card px-2 py-1.5 text-xs text-content-primary"
                    />
                  </label>
                  <VscSelect
                    label="Rule"
                    value={secretFilterRule}
                    onChange={setSecretFilterRule}
                    ariaLabel="Filter by secret rule"
                    testId="pt-secret-filter-rule"
                    options={[
                      { value: 'all', label: 'All rules' },
                      ...SECRET_SCAN_RULES.map((r) => ({ value: r.id, label: r.label })),
                    ]}
                  />
                  <VscSelect
                    label="Severity"
                    value={secretFilterSeverity}
                    onChange={setSecretFilterSeverity}
                    ariaLabel="Filter by severity"
                    testId="pt-secret-filter-severity"
                    options={[
                      { value: 'all', label: 'All severities' },
                      { value: 'high', label: 'High' },
                      { value: 'medium', label: 'Medium' },
                      { value: 'low', label: 'Low' },
                    ]}
                  />
                  <VscSelect
                    label="Status"
                    value={secretFilterStatus}
                    onChange={setSecretFilterStatus}
                    ariaLabel="Filter by exclusion status"
                    testId="pt-secret-filter-status"
                    options={[
                      { value: 'all', label: 'Active & Excluded' },
                      { value: 'active', label: 'Active only' },
                      { value: 'excluded', label: 'Excluded only' },
                    ]}
                  />
                </div>
              )}

              {scanResult && (
                <ul className="max-h-64 divide-y divide-stroke-dark rounded border border-stroke-dark bg-card/40 overflow-y-auto">
                  {filteredSecretFindings.map((f) => (
                    <li key={f.id} data-testid="pt-secret-finding-row" className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <code className="text-sky-300">{f.filePath}:{f.line}:{f.column}</code>
                          <VscBadge tone={f.severity === 'high' ? 'danger' : 'warning'}>{f.severity.toUpperCase()}</VscBadge>
                          <VscBadge tone={f.confidence === 'confirmed-format' ? 'danger' : 'warning'}>{f.confidence}</VscBadge>
                          {f.excluded && <VscBadge tone="neutral">EXCLUDED</VscBadge>}
                        </div>
                        <div className="text-content-secondary">
                          {f.category} | Masked: <code className="text-amber-300">{f.maskedPreview}</code>
                        </div>
                        <div className="text-[11px] text-content-secondary">{f.remediation}</div>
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
                              void runSecretScan(getProjectToolsState(projectId).secretExclusions);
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
                              void runSecretScan(getProjectToolsState(projectId).secretExclusions);
                            }}
                          >
                            Remove Exclusion
                          </VscButton>
                        ) : null}
                      </div>
                    </li>
                  ))}
                  {filteredSecretFindings.length === 0 && (
                    <li className="px-3 py-4 text-center text-emerald-300">No supported secret patterns matched the current filter.</li>
                  )}
                </ul>
              )}

              {storeState.secretExclusions.length > 0 && (
                <div className="rounded border border-stroke-dark bg-card/40 p-2.5 space-y-1.5">
                  <div className="font-medium text-content-secondary">Scoped Exclusions ({storeState.secretExclusions.length})</div>
                  {storeState.secretExclusions.map((ex) => (
                    <div key={ex.id} className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span>
                        <code className="text-sky-300">{ex.path}</code> | rule: <code>{ex.ruleId}</code> | {ex.reason}
                      </span>
                      <button
                        type="button"
                        className="text-rose-300 underline"
                        onClick={() => {
                          removeSecretExclusion(projectId, ex.id);
                          refreshStore();
                          if (scanResult) void runSecretScan(getProjectToolsState(projectId).secretExclusions);
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ---------------- #95 PROJECT WALKTHROUGH ---------------- */}
          {activeTab === 'walkthrough' && (
            <div role="tabpanel" aria-label="Project Walkthrough" className="space-y-4 text-xs">
              <div className="flex flex-wrap items-end gap-2">
                <label className="min-w-[160px] flex-1">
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
                <label className="min-w-[180px] flex-1">
                  <span className="mb-1 block text-content-secondary">Description (optional)</span>
                  <input
                    type="text"
                    value={newWtDesc}
                    onChange={(ev) => setNewWtDesc(ev.target.value)}
                    placeholder="Short tour summary"
                    data-testid="pt-wt-desc-input"
                    className="w-full rounded border border-stroke-dark bg-card px-2.5 py-1.5 text-xs text-content-primary"
                  />
                </label>
                <VscButton
                  variant="primary"
                  size="sm"
                  icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                  data-testid="pt-wt-create-btn"
                  onClick={() => {
                    const wt = createWalkthrough(projectId, newWtName || 'Project Walkthrough', newWtDesc);
                    setSelectedWtId(wt.id);
                    setNewWtName('');
                    setNewWtDesc('');
                    refreshStore();
                  }}
                >
                  Create
                </VscButton>
                <input
                  ref={wtImportRef}
                  type="file"
                  accept="application/json,.json"
                  className="sr-only"
                  data-testid="pt-wt-import-input"
                  onChange={(ev) => {
                    const f = ev.target.files?.[0];
                    if (!f) return;
                    const reader = new FileReader();
                    reader.onload = () => {
                      const res = importWalkthroughJson(projectId, String(reader.result ?? ''));
                      if (!res.ok) {
                        setStatusBanner({ tone: 'err', text: res.error ?? 'Import failed.' });
                        return;
                      }
                      if (res.walkthrough) setSelectedWtId(res.walkthrough.id);
                      refreshStore();
                      setStatusBanner({ tone: 'ok', text: `Imported walkthrough "${res.walkthrough?.name}".` });
                    };
                    reader.readAsText(f);
                    ev.target.value = '';
                  }}
                />
                <VscButton
                  variant="secondary"
                  size="sm"
                  icon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}
                  onClick={() => wtImportRef.current?.click()}
                >
                  Import JSON
                </VscButton>
              </div>

              {storeState.walkthroughs.length > 0 && (
                <div className="max-w-sm">
                  <VscSelect
                    label="Active Walkthrough"
                    value={activeWalkthrough?.id ?? ''}
                    onChange={(id) => {
                      setSelectedWtId(id);
                      setConfirmDeleteWt(false);
                    }}
                    ariaLabel="Select walkthrough"
                    testId="pt-wt-select"
                    options={storeState.walkthroughs.map((w) => ({ value: w.id, label: `${w.name} (${w.steps.length})` }))}
                  />
                </div>
              )}

              {activeWalkthrough && (
                <div className="space-y-3 rounded border border-stroke-dark bg-card/40 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold">{activeWalkthrough.name}</div>
                      {activeWalkthrough.description && (
                        <p className="text-content-secondary">{activeWalkthrough.description}</p>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <VscButton
                        variant={wtPreviewMode ? 'primary' : 'secondary'}
                        size="sm"
                        data-testid="pt-wt-preview-toggle"
                        onClick={() => setWtPreviewMode((v) => !v)}
                      >
                        {wtPreviewMode ? 'Edit Mode' : 'Preview'}
                      </VscButton>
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
                        icon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                        data-testid="pt-wt-export-btn"
                        onClick={() =>
                          triggerTextDownload(
                            `walkthrough-${safeFileSlug(activeWalkthrough.name)}.json`,
                            exportWalkthroughJson(activeWalkthrough),
                          )
                        }
                      >
                        Export
                      </VscButton>
                      <VscButton
                        variant="secondary"
                        size="sm"
                        icon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                        data-testid="pt-wt-delete-btn"
                        onClick={() => {
                          if (!confirmDeleteWt) {
                            setConfirmDeleteWt(true);
                            return;
                          }
                          deleteWalkthrough(projectId, activeWalkthrough.id);
                          setSelectedWtId('');
                          setConfirmDeleteWt(false);
                          refreshStore();
                        }}
                      >
                        {confirmDeleteWt ? 'Confirm Delete' : 'Delete'}
                      </VscButton>
                    </div>
                  </div>

                  {wtTotalCount > 0 && (
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] text-content-secondary">
                        <span>Step {activeWalkthrough.activeStepIndex + 1} of {wtTotalCount}</span>
                        <span data-testid="pt-wt-progress-text">{wtCompletedCount}/{wtTotalCount} completed ({wtProgressPct}%)</span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded bg-product">
                        <div className="h-full bg-emerald-500" style={{ width: `${wtProgressPct}%` }} />
                      </div>
                    </div>
                  )}

                  {!wtPreviewMode && (
                    <>
                      <div className="flex flex-wrap gap-2">
                        <input
                          type="text"
                          value={activeWalkthrough.description ?? ''}
                          onChange={(ev) => {
                            updateWalkthroughMeta(projectId, activeWalkthrough.id, { description: ev.target.value });
                            refreshStore();
                          }}
                          placeholder="Walkthrough description"
                          className="min-w-[200px] flex-1 rounded border border-stroke-dark bg-product px-2 py-1 text-xs text-content-primary"
                        />
                        {onGetEditorSelection && (
                          <VscButton
                            variant="secondary"
                            size="sm"
                            data-testid="pt-wt-capture-selection-btn"
                            onClick={() => {
                              const sel = onGetEditorSelection();
                              if (!sel) {
                                setStatusBanner({ tone: 'info', text: 'Open a file in the editor to capture its selection.' });
                                return;
                              }
                              setStepFile(sel.filePath);
                              setStepStart(String(sel.startLine));
                              setStepEnd(String(sel.endLine));
                              setStatusBanner({ tone: 'ok', text: `Captured ${sel.filePath}:${sel.startLine}-${sel.endLine}.` });
                            }}
                          >
                            Capture Selection
                          </VscButton>
                        )}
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
                    </>
                  )}

                  <ul className="space-y-2">
                    {activeWalkthrough.steps.map((step, idx) => {
                      const val = stepValidations.get(step.id);
                      const isBroken = val && val.status !== 'valid';
                      const isCurrent = idx === activeWalkthrough.activeStepIndex;
                      const isCompleted = (activeWalkthrough.completedStepIds ?? []).includes(step.id);
                      const isEditing = editingStepId === step.id;
                      const repairChoice = repairTargetByStep[step.id] ?? '';

                      return (
                        <li
                          key={step.id}
                          data-testid="pt-wt-step-row"
                          className={`rounded border p-2.5 ${
                            isCurrent ? 'border-sky-400 bg-sky-500/10' : 'border-stroke-dark bg-product/60'
                          }`}
                        >
                          {isEditing ? (
                            <div className="space-y-2">
                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                <input
                                  type="text"
                                  value={editTitle}
                                  onChange={(ev) => setEditTitle(ev.target.value)}
                                  className="rounded border border-stroke-dark bg-card px-2 py-1 text-xs text-content-primary"
                                />
                                <input
                                  type="text"
                                  value={editDesc}
                                  onChange={(ev) => setEditDesc(ev.target.value)}
                                  className="rounded border border-stroke-dark bg-card px-2 py-1 text-xs text-content-primary"
                                />
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                <input
                                  type="text"
                                  value={editFile}
                                  onChange={(ev) => setEditFile(ev.target.value)}
                                  className="flex-1 rounded border border-stroke-dark bg-card px-2 py-1 text-xs text-content-primary"
                                />
                                <input type="number" min={1} value={editStart} onChange={(ev) => setEditStart(ev.target.value)} className="w-16 rounded border border-stroke-dark bg-card px-2 py-1 text-xs" />
                                <span>-</span>
                                <input type="number" min={1} value={editEnd} onChange={(ev) => setEditEnd(ev.target.value)} className="w-16 rounded border border-stroke-dark bg-card px-2 py-1 text-xs" />
                                <VscButton
                                  variant="primary"
                                  size="sm"
                                  onClick={() => {
                                    updateWalkthroughStep(projectId, activeWalkthrough.id, step.id, {
                                      title: editTitle,
                                      description: editDesc,
                                      filePath: editFile,
                                      startLine: Number(editStart) || 1,
                                      endLine: Number(editEnd) || 1,
                                    });
                                    setEditingStepId(null);
                                    refreshStore();
                                  }}
                                >
                                  Save
                                </VscButton>
                                <VscButton variant="secondary" size="sm" onClick={() => setEditingStepId(null)}>
                                  Cancel
                                </VscButton>
                              </div>
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-2">
                                  <input
                                    type="checkbox"
                                    checked={isCompleted}
                                    aria-label={`Mark step ${idx + 1} complete`}
                                    data-testid={`pt-wt-complete-${idx}`}
                                    onChange={() => {
                                      toggleWalkthroughStepCompleted(projectId, activeWalkthrough.id, step.id);
                                      refreshStore();
                                    }}
                                  />
                                  <span className={`font-semibold ${isCompleted ? 'line-through text-content-secondary' : ''}`}>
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
                                {!wtPreviewMode && (
                                  <>
                                    <button
                                      type="button"
                                      aria-label="Edit step"
                                      onClick={() => {
                                        setEditingStepId(step.id);
                                        setEditTitle(step.title);
                                        setEditDesc(step.description);
                                        setEditFile(step.filePath);
                                        setEditStart(String(step.startLine));
                                        setEditEnd(String(step.endLine));
                                      }}
                                      className="rounded p-1 hover:bg-muted"
                                    >
                                      <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
                                    <button
                                      type="button"
                                      aria-label="Duplicate step"
                                      onClick={() => {
                                        duplicateWalkthroughStep(projectId, activeWalkthrough.id, step.id);
                                        refreshStore();
                                      }}
                                      className="rounded p-1 hover:bg-muted"
                                    >
                                      <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                                    </button>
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
                                  </>
                                )}
                              </div>
                            </div>
                          )}
                          {isBroken && !wtPreviewMode && (
                            <div className="mt-2 flex flex-wrap items-end gap-2 border-t border-stroke-dark pt-2">
                              <div className="min-w-[200px]">
                                <VscSelect
                                  label="Repair target file"
                                  value={repairChoice}
                                  onChange={(v) => setRepairTargetByStep((prev) => ({ ...prev, [step.id]: v }))}
                                  ariaLabel="Repair broken reference file"
                                  testId={`pt-wt-repair-select-${idx}`}
                                  options={[
                                    { value: '', label: 'Select replacement file...' },
                                    ...projectFiles.map((f) => ({ value: f.path, label: f.path })),
                                  ]}
                                />
                              </div>
                              <VscButton
                                variant="primary"
                                size="sm"
                                disabled={!repairChoice}
                                data-testid={`pt-wt-repair-btn-${idx}`}
                                onClick={() => {
                                  if (!repairChoice) return;
                                  updateWalkthroughStep(projectId, activeWalkthrough.id, step.id, { filePath: repairChoice });
                                  setRepairTargetByStep((prev) => {
                                    const next = { ...prev };
                                    delete next[step.id];
                                    return next;
                                  });
                                  refreshStore();
                                  setStatusBanner({ tone: 'ok', text: `Repaired step "${step.title}" -> "${repairChoice}".` });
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
