import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import {
  Calendar,
  Check,
  Code,
  Copy,
  Download,
  Edit3,
  Eye,
  Filter,
  FolderGit2,
  FileCode2,
  History,
  Pin,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  AlertTriangle,
  Clock,
  X,
} from 'lucide-react';
import { HistoryItem } from '../../types';
import { downloadSingleFile } from '../../utils/downloadUtils';
import { VscSelect } from '../ui/vscPrimitives';
import {
  AI_OPERATION_TYPES,
  AI_OPS_HISTORY_STORAGE_KEY,
  AI_OPERATION_TYPE_LABELS,
  type AiOperationRecord,
  type AiOperationStatus,
  type AiOperationType,
  type AiOpsHistoryLoadResult,
  clearAllAiOperations,
  deleteAiOperationsByIds,
  deleteAiOperationsForProject,
  loadAiOperationHistory,
} from '../../services/ai/aiOperationHistoryStore';
import {
  CODE_HISTORY_PINS_KEY,
  CODE_HISTORY_STORAGE_KEY,
  DEFAULT_HISTORY_MAX_ENTRIES,
  HISTORY_INLINE_PREVIEW_CHAR_LIMIT,
  type CodeFile,
  type HistoryDateFilter,
  type HistoryLoadResult,
  clampHistoryPage,
  formatCodeHistorySize,
  formatHistoryDate,
  getHistoryDownloadFilename,
  getHistoryMimeType,
  getHistoryPaginationItems,
  getHistoryTimestamp,
  isSupportedHistoryLanguage,
  isValidHistoryItem,
  matchesHistoryDateFilter,
  parseCodeHistoryRaw,
  removeCodeFileFromRawHistory,
  removeCodeFilesFromRawHistory,
  restoreCodeFilesIntoRawHistory,
} from './codeHistoryUtils';

export type { CodeFile };

interface CodeHistoryPageProps {
  onLoadCode?: (codeFile: CodeFile) => void;
  selectionHistory?: HistoryItem[];
  activeProjectId?: string | null;
  projects?: Array<{ id: string; name: string }>;
}

function readCodeHistoryFromStorage(): HistoryLoadResult {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return {
        files: [],
        invalidEntryCount: 0,
        hasMalformedStorage: false,
        storageWarning: null,
      };
    }
    return parseCodeHistoryRaw(window.localStorage.getItem(CODE_HISTORY_STORAGE_KEY));
  } catch {
    return {
      files: [],
      invalidEntryCount: 0,
      hasMalformedStorage: true,
      storageWarning:
        'Browser storage could not be read. Saved history was not modified.',
    };
  }
}

function readPinnedIdsFromStorage(): Set<string> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return new Set();
    const raw = window.localStorage.getItem(CODE_HISTORY_PINS_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0));
  } catch {
    return new Set();
  }
}

function writePinnedIdsToStorage(pins: Set<string>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(CODE_HISTORY_PINS_KEY, JSON.stringify(Array.from(pins)));
  } catch {
    // Non-fatal: pins remain in memory for this session.
  }
}

const CodeHistoryPage: React.FC<CodeHistoryPageProps> = ({
  onLoadCode,
  selectionHistory = [],
  activeProjectId = null,
  projects = [],
}) => {
  const [historyState, setHistoryState] = useState<HistoryLoadResult>(() => readCodeHistoryFromStorage());
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(() => readPinnedIdsFromStorage());
  const [onlyPinned, setOnlyPinned] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [undoEntries, setUndoEntries] = useState<CodeFile[] | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showFullPreview, setShowFullPreview] = useState(false);
  const [dateFilter, setDateFilter] = useState<HistoryDateFilter>('all');
  const [aiScope, setAiScope] = useState<string>(() => activeProjectId || 'all');
  const [aiStatusFilter, setAiStatusFilter] = useState<'all' | AiOperationStatus>('all');
  const [aiTypeFilter, setAiTypeFilter] = useState<'all' | AiOperationType>('all');
  const [aiOpsState, setAiOpsState] = useState<AiOpsHistoryLoadResult>(() =>
    loadAiOperationHistory(activeProjectId || null),
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [languageFilter, setLanguageFilter] = useState<'all' | 'html' | 'css' | 'javascript'>('all');
  const [sortBy, setSortBy] = useState<'date' | 'oldest' | 'title' | 'language' | 'size'>('date');
  const [currentPage, setCurrentPage] = useState(1);
  const [selectedFile, setSelectedFile] = useState<CodeFile | null>(null);
  const [selectedHistoryItem, setSelectedHistoryItem] = useState<HistoryItem | null>(null);
  const [selectedAiOp, setSelectedAiOp] = useState<AiOperationRecord | null>(null);
  const [activeTab, setActiveTab] = useState<'saved' | 'ai'>('saved');
  const itemsPerPage = 10;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchQuery);
    }, 150);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    setShowFullPreview(false);
  }, [selectedFile?.id]);

  const projectNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) {
      map.set(p.id, p.name);
    }
    return map;
  }, [projects]);

  const codeFiles = historyState.files;

  const safeSelectionHistory = useMemo(
    () => (Array.isArray(selectionHistory) ? selectionHistory.filter(isValidHistoryItem) : []),
    [selectionHistory],
  );

  // Sync AI scope when active project changes
  useEffect(() => {
    if (activeProjectId) {
      setAiScope(activeProjectId);
    } else {
      setAiScope('all');
    }
  }, [activeProjectId]);

  useEffect(() => {
    setAiOpsState(loadAiOperationHistory(aiScope === 'all' ? null : aiScope));
  }, [aiScope]);

  // Sync with external storage changes without ever writing on read.
  useEffect(() => {
    const refreshCodeHistory = () => {
      setHistoryState(readCodeHistoryFromStorage());
    };
    const refreshAiOps = () => {
      setAiOpsState(loadAiOperationHistory(aiScope === 'all' ? null : aiScope));
    };

    const handleCustomChange = (e: Event) => {
      const detail = (e as CustomEvent<{ key?: string }>).detail;
      if (detail?.key === CODE_HISTORY_STORAGE_KEY) {
        refreshCodeHistory();
      } else if (detail?.key === AI_OPS_HISTORY_STORAGE_KEY) {
        refreshAiOps();
      }
    };

    const handleStorage = (e: StorageEvent) => {
      if (e.key === CODE_HISTORY_STORAGE_KEY || e.key === null) {
        refreshCodeHistory();
      }
      if (e.key === AI_OPS_HISTORY_STORAGE_KEY || e.key === null) {
        refreshAiOps();
      }
    };

    window.addEventListener('local-storage-change', handleCustomChange);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('local-storage-change', handleCustomChange);
      window.removeEventListener('storage', handleStorage);
    };
  }, [aiScope]);

  const previewModalRef = useRef<HTMLDivElement>(null);
  const previewCloseRef = useRef<HTMLButtonElement>(null);
  const historyModalRef = useRef<HTMLDivElement>(null);
  const historyCloseRef = useRef<HTMLButtonElement>(null);
  const aiOpModalRef = useRef<HTMLDivElement>(null);
  const aiOpCloseRef = useRef<HTMLButtonElement>(null);
  const lastFocusedBeforeModalRef = useRef<HTMLElement | null>(null);

  const isAnyModalOpen = Boolean(selectedFile || selectedHistoryItem || selectedAiOp);

  useEffect(() => {
    if (!isAnyModalOpen) return;
    if (!lastFocusedBeforeModalRef.current && document.activeElement instanceof HTMLElement) {
      lastFocusedBeforeModalRef.current = document.activeElement;
    }
    const closeBtn = selectedFile
      ? previewCloseRef.current
      : selectedAiOp
        ? aiOpCloseRef.current
        : historyCloseRef.current;
    const modalEl = selectedFile
      ? previewModalRef.current
      : selectedAiOp
        ? aiOpModalRef.current
        : historyModalRef.current;
    closeBtn?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setSelectedFile(null);
        setSelectedHistoryItem(null);
        setSelectedAiOp(null);
        return;
      }
      if (event.key === 'Tab' && modalEl) {
        const focusables = modalEl.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isAnyModalOpen, selectedFile, selectedHistoryItem, selectedAiOp]);

  useEffect(() => {
    if (!isAnyModalOpen && lastFocusedBeforeModalRef.current) {
      const target = lastFocusedBeforeModalRef.current;
      lastFocusedBeforeModalRef.current = null;
      target.focus();
    }
  }, [isAnyModalOpen]);

  // Pre-compute searchable metadata and timestamps once per history load for 1,000+ record speed.
  const indexedCodeFiles = useMemo(
    () =>
      codeFiles.map((file) => ({
        file,
        titleLower: file.title.toLowerCase(),
        contentLower: file.code_content.toLowerCase(),
        timestampMs: getHistoryTimestamp(file.created_at),
        size: file.code_content.length,
      })),
    [codeFiles],
  );

  // Filter and sort code files
  const filteredAndSortedFiles = useMemo(() => {
    const normalizedQuery = debouncedQuery.trim().toLowerCase();
    const nowMs = Date.now();
    const filtered = indexedCodeFiles.filter(({ file, titleLower, contentLower, timestampMs }) => {
      if (onlyPinned && !pinnedIds.has(file.id)) return false;
      if (languageFilter !== 'all' && file.language !== languageFilter) return false;
      if (!matchesHistoryDateFilter(timestampMs, dateFilter, nowMs)) return false;
      if (!normalizedQuery) return true;
      return titleLower.includes(normalizedQuery) || contentLower.includes(normalizedQuery);
    });

    // Pinned entries always float to the top; then apply selected sort order.
    filtered.sort((a, b) => {
      const aPin = pinnedIds.has(a.file.id) ? 1 : 0;
      const bPin = pinnedIds.has(b.file.id) ? 1 : 0;
      if (aPin !== bPin) return bPin - aPin;
      switch (sortBy) {
        case 'date':
          return b.timestampMs - a.timestampMs;
        case 'oldest':
          return a.timestampMs - b.timestampMs;
        case 'title':
          return a.file.title.localeCompare(b.file.title);
        case 'language':
          return a.file.language.localeCompare(b.file.language);
        case 'size':
          return b.size - a.size;
        default:
          return 0;
      }
    });

    return filtered.map((entry) => entry.file);
  }, [indexedCodeFiles, debouncedQuery, onlyPinned, pinnedIds, languageFilter, dateFilter, sortBy]);

  // Filter and sort real AI operations metadata (GB-QA-006)
  const filteredAndSortedAiOps = useMemo(() => {
    const normalizedQuery = debouncedQuery.trim().toLowerCase();
    const nowMs = Date.now();
    const filtered = aiOpsState.records.filter((op) => {
      if (aiStatusFilter !== 'all' && op.status !== aiStatusFilter) return false;
      if (aiTypeFilter !== 'all' && op.operationType !== aiTypeFilter) return false;
      if (!matchesHistoryDateFilter(op.startedAt, dateFilter, nowMs)) return false;
      if (!normalizedQuery) return true;
      const label = AI_OPERATION_TYPE_LABELS[op.operationType].toLowerCase();
      const projLabel = (projectNames.get(op.projectId) || op.projectId).toLowerCase();
      return (
        label.includes(normalizedQuery) ||
        op.summary.toLowerCase().includes(normalizedQuery) ||
        projLabel.includes(normalizedQuery) ||
        (op.providerName || '').toLowerCase().includes(normalizedQuery) ||
        (op.modelId || '').toLowerCase().includes(normalizedQuery) ||
        (op.fileRef || '').toLowerCase().includes(normalizedQuery) ||
        (op.errorSummary || '').toLowerCase().includes(normalizedQuery)
      );
    });
    filtered.sort((a, b) => b.startedAt - a.startedAt);
    return filtered;
  }, [aiOpsState.records, aiStatusFilter, aiTypeFilter, dateFilter, debouncedQuery, projectNames]);

  const aiStatusCounts = useMemo(() => {
    const counts: Record<AiOperationStatus, number> = {
      completed: 0,
      failed: 0,
      cancelled: 0,
      started: 0,
    };
    for (const op of aiOpsState.records) {
      counts[op.status] += 1;
    }
    return counts;
  }, [aiOpsState.records]);

  // Filter and sort legacy AI selection history (kept only when explicitly passed via props)
  const filteredAndSortedHistory = useMemo(() => {
    const normalizedQuery = debouncedQuery.trim().toLowerCase();
    const filtered = safeSelectionHistory.filter((item) => {
      const matchesSearch =
        !normalizedQuery ||
        item.operation.toLowerCase().includes(normalizedQuery) ||
        item.codePreview.toLowerCase().includes(normalizedQuery) ||
        item.result.explanation.toLowerCase().includes(normalizedQuery);
      const matchesLanguage = languageFilter === 'all' || item.language === languageFilter;
      return matchesSearch && matchesLanguage;
    });

    filtered.sort((a, b) => getHistoryTimestamp(b.timestamp) - getHistoryTimestamp(a.timestamp));

    return filtered;
  }, [safeSelectionHistory, debouncedQuery, languageFilter]);

  const usingLegacySelectionHistory = safeSelectionHistory.length > 0 && aiOpsState.records.length === 0;

  // Pagination (always clamped to valid bounds even immediately after deletions)
  const currentItems =
    activeTab === 'saved'
      ? filteredAndSortedFiles
      : usingLegacySelectionHistory
        ? filteredAndSortedHistory
        : filteredAndSortedAiOps;
  const totalPages = Math.ceil(currentItems.length / itemsPerPage);
  const safePage = clampHistoryPage(currentPage, currentItems.length, itemsPerPage);
  const paginatedItems = currentItems.slice(
    (safePage - 1) * itemsPerPage,
    safePage * itemsPerPage,
  );

  useEffect(() => {
    if (currentPage !== safePage) {
      setCurrentPage(safePage);
    }
  }, [currentPage, safePage]);

  const formatDate = (dateString: string | number) => formatHistoryDate(dateString);

  const getLanguageColor = (language: string) => {
    switch (language) {
      case 'html': return 'bg-accent/15 text-accent border-accent/30';
      case 'css': return 'bg-teal/15 text-teal border-teal/30';
      case 'javascript': return 'bg-amber/15 text-amber border-amber/30';
      default: return 'bg-product-active text-content-on-dark-soft border-stroke-dark';
    }
  };

  const getStatusBadgeClasses = (status: AiOperationStatus) => {
    switch (status) {
      case 'completed':
        return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
      case 'failed':
        return 'bg-red-500/15 text-red-300 border-red-500/30';
      case 'cancelled':
        return 'bg-amber/15 text-amber border-amber/30';
      case 'started':
        return 'bg-accent/15 text-accent border-accent/30';
    }
  };

  const getStatusLabel = (status: AiOperationStatus) => {
    switch (status) {
      case 'completed':
        return 'Completed';
      case 'failed':
        return 'Failed';
      case 'cancelled':
        return 'Cancelled';
      case 'started':
        return 'In Progress';
    }
  };

  const formatDuration = (durationMs?: number) => {
    if (durationMs === undefined || !Number.isFinite(durationMs)) return null;
    if (durationMs < 1000) return `${Math.round(durationMs)} ms`;
    return `${(durationMs / 1000).toFixed(2)} s`;
  };

  const getProjectLabel = (projectId: string) => projectNames.get(projectId) || projectId;

  const aiScopeOptions = useMemo(() => {
    const opts: Array<{ value: string; label: string }> = [
      { value: 'all', label: 'All Projects' },
    ];
    const seen = new Set<string>(['all']);
    if (activeProjectId && !seen.has(activeProjectId)) {
      seen.add(activeProjectId);
      opts.push({
        value: activeProjectId,
        label: `Current: ${projectNames.get(activeProjectId) || activeProjectId}`,
      });
    }
    for (const p of projects) {
      if (!seen.has(p.id)) {
        seen.add(p.id);
        opts.push({ value: p.id, label: p.name });
      }
    }
    return opts;
  }, [activeProjectId, projects, projectNames]);

  const handleClearAiOperations = useCallback(() => {
    const scopeLabel =
      aiScope === 'all'
        ? 'all projects'
        : `project "${projectNames.get(aiScope) || aiScope}"`;
    if (!window.confirm(`Clear recorded AI operation metadata for ${scopeLabel}? Saved files and project code will not be affected.`)) {
      return;
    }
    const res =
      aiScope === 'all'
        ? clearAllAiOperations()
        : deleteAiOperationsForProject(aiScope);
    if (!res.ok) {
      setActionError(res.error || 'Failed to clear AI operation history.');
      return;
    }
    setAiOpsState(loadAiOperationHistory(aiScope === 'all' ? null : aiScope));
    setSelectedAiOp(null);
    setCurrentPage(1);
    setActionError(null);
  }, [aiScope, projectNames]);

  const handleTogglePin = useCallback((id: string) => {
    setPinnedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      writePinnedIdsToStorage(next);
      return next;
    });
  }, []);

  const handleToggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleCopyContent = useCallback(async (id: string, content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1500);
    } catch {
      setActionError('Clipboard access is unavailable in this browser context.');
    }
  }, []);

  const handleDelete = useCallback((file: CodeFile) => {
    const warningSuffix =
      historyState.invalidEntryCount > 0
        ? ' Invalid entries in storage will be left intact.'
        : '';
    if (!window.confirm(`Are you sure you want to delete "${file.title || 'Untitled snippet'}"?${warningSuffix}`)) {
      return;
    }

    try {
      const raw = window.localStorage.getItem(CODE_HISTORY_STORAGE_KEY);
      const result = removeCodeFileFromRawHistory(raw, file.id);
      if (!result.ok) {
        setActionError(result.error);
        return;
      }
      window.localStorage.setItem(CODE_HISTORY_STORAGE_KEY, result.nextRaw);
      window.dispatchEvent(new CustomEvent('local-storage-change', { detail: { key: CODE_HISTORY_STORAGE_KEY } }));
      setHistoryState(parseCodeHistoryRaw(result.nextRaw));
      setUndoEntries([file]);
      setSelectedIds((prev) => {
        if (!prev.has(file.id)) return prev;
        const next = new Set(prev);
        next.delete(file.id);
        return next;
      });
      setSelectedFile((prev) => (prev?.id === file.id ? null : prev));
      setActionError(null);
    } catch {
      setActionError('Failed to update saved history in browser storage.');
    }
  }, [historyState.invalidEntryCount]);

  const handleBulkDelete = useCallback(() => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    const warningSuffix =
      historyState.invalidEntryCount > 0
        ? ' Invalid entries in storage will be left intact.'
        : '';
    if (!window.confirm(`Delete ${ids.length} selected history ${ids.length === 1 ? 'entry' : 'entries'}?${warningSuffix}`)) {
      return;
    }
    try {
      const raw = window.localStorage.getItem(CODE_HISTORY_STORAGE_KEY);
      const result = removeCodeFilesFromRawHistory(raw, ids);
      if (!result.ok) {
        setActionError(result.error);
        return;
      }
      window.localStorage.setItem(CODE_HISTORY_STORAGE_KEY, result.nextRaw);
      window.dispatchEvent(new CustomEvent('local-storage-change', { detail: { key: CODE_HISTORY_STORAGE_KEY } }));
      setHistoryState(parseCodeHistoryRaw(result.nextRaw));
      setUndoEntries(result.removedEntries);
      setSelectedIds(new Set());
      setSelectedFile((prev) => (prev && ids.includes(prev.id) ? null : prev));
      setActionError(null);
    } catch {
      setActionError('Failed to update saved history in browser storage.');
    }
  }, [selectedIds, historyState.invalidEntryCount]);

  const handleUndoDelete = useCallback(() => {
    if (!undoEntries || undoEntries.length === 0) return;
    try {
      const raw = window.localStorage.getItem(CODE_HISTORY_STORAGE_KEY);
      const res = restoreCodeFilesIntoRawHistory(raw, undoEntries);
      if (!res.ok) {
        setActionError(res.error);
        return;
      }
      window.localStorage.setItem(CODE_HISTORY_STORAGE_KEY, res.nextRaw);
      window.dispatchEvent(new CustomEvent('local-storage-change', { detail: { key: CODE_HISTORY_STORAGE_KEY } }));
      setHistoryState(parseCodeHistoryRaw(res.nextRaw));
      setUndoEntries(null);
      setActionError(null);
    } catch {
      setActionError('Failed to restore deleted entries in browser storage.');
    }
  }, [undoEntries]);

  const handleDeleteSingleAiOp = useCallback((op: AiOperationRecord) => {
    if (!window.confirm(`Remove this "${AI_OPERATION_TYPE_LABELS[op.operationType]}" metadata entry?`)) {
      return;
    }
    const res = deleteAiOperationsByIds(op.projectId, [op.id]);
    if (!res.ok) {
      setActionError(res.error || 'Failed to delete AI operation entry.');
      return;
    }
    setAiOpsState(loadAiOperationHistory(aiScope === 'all' ? null : aiScope));
    setSelectedAiOp((prev) => (prev?.id === op.id ? null : prev));
    setActionError(null);
  }, [aiScope]);

  const handleResetFilters = useCallback(() => {
    setSearchQuery('');
    setDebouncedQuery('');
    setLanguageFilter('all');
    setDateFilter('all');
    setOnlyPinned(false);
    setAiStatusFilter('all');
    setAiTypeFilter('all');
    setCurrentPage(1);
  }, []);

  const downloadFile = (file: CodeFile) => {
    if (!isSupportedHistoryLanguage(file.language)) {
      setActionError(`Unsupported file language for download: "${String(file.language)}".`);
      return;
    }
    const filename = getHistoryDownloadFilename(file.title, file.language);
    const mimeType = getHistoryMimeType(file.language);
    downloadSingleFile(file.code_content, filename, mimeType);
    setActionError(null);
  };

  return (
    <div className="min-h-screen bg-product p-6">
      <div className="max-w-6xl mx-auto">
        {/* Header */}
        <div className="mb-8">
          <h1 className="font-sans text-3xl font-medium text-content-on-dark mb-2">Code History</h1>
          <p className="text-content-on-dark-soft">View and manage your saved code files and AI operations</p>
        </div>

        {/* Non-blocking recovery / action warnings */}
        {activeTab === 'saved' && historyState.storageWarning && (
          <div
            role="status"
            aria-live="polite"
            className="mb-6 flex items-start gap-3 rounded-lg border border-amber/40 bg-amber/10 p-4 text-sm text-content-on-dark"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber" />
            <span>{historyState.storageWarning}</span>
          </div>
        )}

        {activeTab === 'ai' && aiOpsState.storageWarning && (
          <div
            role="status"
            aria-live="polite"
            className="mb-6 flex items-start gap-3 rounded-lg border border-amber/40 bg-amber/10 p-4 text-sm text-content-on-dark"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber" />
            <span>{aiOpsState.storageWarning}</span>
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            className="mb-6 flex items-start justify-between gap-3 rounded-lg border border-red-500/40 bg-red-500/10 p-4 text-sm text-content-on-dark"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
              <span>{actionError}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionError(null)}
              aria-label="Dismiss error"
              className="rounded p-1 text-content-on-dark-soft hover:bg-product-active hover:text-content-on-dark"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {undoEntries && undoEntries.length > 0 && activeTab === 'saved' && (
          <div
            role="status"
            aria-live="polite"
            data-testid="history-undo-banner"
            className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-stroke-dark bg-product-soft p-4 text-sm text-content-on-dark"
          >
            <span>
              Deleted {undoEntries.length} {undoEntries.length === 1 ? 'entry' : 'entries'}. You can undo this removal for this session.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleUndoDelete}
                data-testid="btn-history-undo-delete"
                className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-accent-fg hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                Undo
              </button>
              <button
                type="button"
                onClick={() => setUndoEntries(null)}
                aria-label="Dismiss undo banner"
                className="rounded p-1 text-content-on-dark-soft hover:bg-product-active hover:text-content-on-dark"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {/* Tabs */}
        <div role="tablist" aria-label="Code History sections" className="flex gap-4 mb-6 border-b border-stroke-dark">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'saved'}
            onClick={() => { setActiveTab('saved'); setCurrentPage(1); }}
            className={`pb-3 px-4 text-sm font-medium transition-colors relative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${activeTab === 'saved' ? 'text-accent' : 'text-content-on-dark-soft hover:text-content-on-dark'
              }`}
          >
            <div className="flex items-center gap-2">
              <Code className="w-4 h-4" />
              Saved Files ({codeFiles.length})
            </div>
            {activeTab === 'saved' && (
              <div className="absolute bottom-0 left-0 w-full h-0.5 bg-accent rounded-t-full" />
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'ai'}
            onClick={() => { setActiveTab('ai'); setCurrentPage(1); }}
            className={`pb-3 px-4 text-sm font-medium transition-colors relative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${activeTab === 'ai' ? 'text-teal' : 'text-content-on-dark-soft hover:text-content-on-dark'
              }`}
          >
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4" />
              AI Operations ({usingLegacySelectionHistory ? safeSelectionHistory.length : aiOpsState.records.length})
            </div>
            {activeTab === 'ai' && (
              <div className="absolute bottom-0 left-0 w-full h-0.5 bg-teal rounded-t-full" />
            )}
          </button>
        </div>

        {/* Filters and Search */}
        <div className="bg-product-soft rounded-lg shadow-sm border border-stroke-dark p-6 mb-6">
          <div className="flex flex-col lg:flex-row gap-4">
            {/* Search */}
            <div className="flex-1">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-5 h-5 text-content-on-dark-soft" />
                <input
                  type="text"
                  placeholder={activeTab === 'saved' ? "Search by title or content..." : "Search operations..."}
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="w-full pl-10 pr-4 py-2 bg-product border border-stroke-dark-strong text-content-on-dark rounded-lg focus:ring-2 focus:ring-accent focus:border-transparent"
                />
              </div>
            </div>

            {/* Language Filter (Saved Files) / Scope & Status Filters (AI Operations) */}
            {activeTab === 'saved' ? (
              <div className="flex flex-wrap items-center gap-2">
                <Filter className="w-5 h-5 text-content-on-dark-soft shrink-0" aria-hidden="true" />
                <VscSelect
                  value={languageFilter}
                  onChange={(val) => {
                    setLanguageFilter(val as 'all' | 'html' | 'css' | 'javascript');
                    setCurrentPage(1);
                  }}
                  ariaLabel="Filter history by language"
                  testId="history-language-filter"
                  className="min-w-[140px]"
                  options={[
                    { value: 'all', label: 'All Languages' },
                    { value: 'html', label: 'HTML' },
                    { value: 'css', label: 'CSS' },
                    { value: 'javascript', label: 'JavaScript' },
                  ]}
                />

                <VscSelect
                  value={dateFilter}
                  onChange={(val) => {
                    setDateFilter(val as HistoryDateFilter);
                    setCurrentPage(1);
                  }}
                  ariaLabel="Filter saved files by date"
                  testId="history-date-filter"
                  className="min-w-[132px]"
                  options={[
                    { value: 'all', label: 'Any Date' },
                    { value: 'today', label: 'Last 24h' },
                    { value: '7d', label: 'Last 7 days' },
                    { value: '30d', label: 'Last 30 days' },
                  ]}
                />

                <VscSelect
                  value={sortBy}
                  onChange={(val) => {
                    setSortBy(val as 'date' | 'oldest' | 'title' | 'language' | 'size');
                    setCurrentPage(1);
                  }}
                  ariaLabel="Sort saved code files"
                  testId="history-sort-select"
                  className="min-w-[152px]"
                  options={[
                    { value: 'date', label: 'Newest First' },
                    { value: 'oldest', label: 'Oldest First' },
                    { value: 'title', label: 'Sort by Title' },
                    { value: 'language', label: 'Sort by Language' },
                    { value: 'size', label: 'Sort by Size' },
                  ]}
                />

                <button
                  type="button"
                  onClick={() => { setOnlyPinned((v) => !v); setCurrentPage(1); }}
                  aria-pressed={onlyPinned}
                  data-testid="btn-history-filter-pinned"
                  className={`inline-flex h-8 items-center gap-1.5 rounded-[4px] border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                    onlyPinned
                      ? 'border-accent bg-accent/15 text-accent'
                      : 'border-stroke-dark-strong bg-product text-content-on-dark-soft hover:text-content-on-dark'
                  }`}
                >
                  <Pin className="h-3.5 w-3.5" aria-hidden="true" />
                  Pinned ({pinnedIds.size})
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <Filter className="w-5 h-5 text-content-on-dark-soft shrink-0" aria-hidden="true" />
                <VscSelect
                  value={aiScope}
                  onChange={(val) => {
                    setAiScope(val);
                    setCurrentPage(1);
                  }}
                  ariaLabel="Filter AI operations by project"
                  testId="ai-ops-scope-select"
                  className="min-w-[168px]"
                  options={aiScopeOptions}
                />
                <VscSelect
                  value={aiTypeFilter}
                  onChange={(val) => {
                    setAiTypeFilter(val as 'all' | AiOperationType);
                    setCurrentPage(1);
                  }}
                  ariaLabel="Filter AI operations by type"
                  testId="ai-ops-type-filter"
                  className="min-w-[160px]"
                  options={[
                    { value: 'all', label: 'All Types' },
                    ...AI_OPERATION_TYPES.map((t) => ({
                      value: t,
                      label: AI_OPERATION_TYPE_LABELS[t],
                    })),
                  ]}
                />
                <VscSelect
                  value={aiStatusFilter}
                  onChange={(val) => {
                    setAiStatusFilter(val as 'all' | AiOperationStatus);
                    setCurrentPage(1);
                  }}
                  ariaLabel="Filter AI operations by status"
                  testId="ai-ops-status-filter"
                  className="min-w-[140px]"
                  options={[
                    { value: 'all', label: 'All Statuses' },
                    { value: 'completed', label: 'Completed' },
                    { value: 'failed', label: 'Failed' },
                    { value: 'cancelled', label: 'Cancelled' },
                    { value: 'started', label: 'In Progress' },
                  ]}
                />
                <VscSelect
                  value={dateFilter}
                  onChange={(val) => {
                    setDateFilter(val as HistoryDateFilter);
                    setCurrentPage(1);
                  }}
                  ariaLabel="Filter AI operations by date"
                  testId="ai-ops-date-filter"
                  className="min-w-[128px]"
                  options={[
                    { value: 'all', label: 'Any Date' },
                    { value: 'today', label: 'Last 24h' },
                    { value: '7d', label: 'Last 7 days' },
                    { value: '30d', label: 'Last 30 days' },
                  ]}
                />
                {aiOpsState.records.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearAiOperations}
                    data-testid="btn-clear-ai-ops-history"
                    className="inline-flex h-8 items-center gap-1.5 rounded-[4px] border border-red-500/40 bg-red-500/10 px-2.5 text-xs font-medium text-red-300 hover:bg-red-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Clear
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Results Summary & Bulk Actions */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-sm text-content-on-dark-soft">
            <p>
              Showing {paginatedItems.length} of {currentItems.length} {activeTab === 'saved' ? 'files' : 'operations'}
            </p>
            {activeTab === 'saved' && codeFiles.length > DEFAULT_HISTORY_MAX_ENTRIES && (
              <span className="rounded border border-amber/40 bg-amber/10 px-2 py-0.5 text-xs text-amber">
                {codeFiles.length} saved (recommended max: {DEFAULT_HISTORY_MAX_ENTRIES})
              </span>
            )}
            {activeTab === 'ai' && !usingLegacySelectionHistory && aiOpsState.records.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="rounded border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0.5 text-emerald-300">
                  {aiStatusCounts.completed} completed
                </span>
                <span className="rounded border border-red-500/30 bg-red-500/10 px-1.5 py-0.5 text-red-300">
                  {aiStatusCounts.failed} failed
                </span>
                <span className="rounded border border-amber/30 bg-amber/10 px-1.5 py-0.5 text-amber">
                  {aiStatusCounts.cancelled} cancelled
                </span>
              </div>
            )}
          </div>
          {activeTab === 'saved' && selectedIds.size > 0 && (
            <div className="flex items-center gap-2" data-testid="history-bulk-actions">
              <span className="text-xs text-content-on-dark-soft">{selectedIds.size} selected</span>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="rounded border border-stroke-dark px-2.5 py-1 text-xs text-content-on-dark-soft hover:bg-product-active hover:text-content-on-dark"
              >
                Clear Selection
              </button>
              <button
                type="button"
                onClick={handleBulkDelete}
                data-testid="btn-history-bulk-delete"
                className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1 text-xs font-medium text-red-300 hover:bg-red-500/20"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Delete Selected
              </button>
            </div>
          )}
        </div>

        {/* Content List */}
        {currentItems.length === 0 ? (
          <div className="bg-product-soft rounded-lg shadow-sm border border-stroke-dark p-12 text-center">
            {activeTab === 'saved' ? (
              <Code className="w-12 h-12 text-content-on-dark-soft mx-auto mb-4" />
            ) : (
              <Sparkles className="w-12 h-12 text-content-on-dark-soft mx-auto mb-4" />
            )}
            <h3 className="text-lg font-medium text-content-on-dark mb-2">
              {activeTab === 'saved'
                ? 'No code files found'
                : aiOpsState.records.length === 0 && safeSelectionHistory.length === 0
                  ? 'No AI operations recorded yet.'
                  : 'No matching AI operations found'}
            </h3>
            <p className="text-content-on-dark-soft max-w-2xl mx-auto">
              {searchQuery || dateFilter !== 'all' || onlyPinned || (activeTab === 'saved' ? languageFilter !== 'all' : (aiStatusFilter !== 'all' || aiTypeFilter !== 'all'))
                ? 'Try adjusting your search or filters'
                : activeTab === 'saved'
                  ? 'Start coding to see your saved files here'
                  : 'Run an operation in GB Assist (Ask, Code, or Agent mode), apply or reject an edit proposal, execute a tool, or use Vision-to-Code to record local metadata here. Prompts, responses, source code, and API keys are never stored.'
              }
            </p>
            {(searchQuery || dateFilter !== 'all' || onlyPinned || languageFilter !== 'all' || aiStatusFilter !== 'all' || aiTypeFilter !== 'all') && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="mt-4 rounded-lg border border-stroke-dark bg-product px-3 py-1.5 text-xs font-medium text-content-on-dark hover:bg-product-active"
              >
                Reset Filters
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            {activeTab === 'saved' ? (
              // Saved Files List
              (paginatedItems as CodeFile[]).map((file) => {
                const isPinned = pinnedIds.has(file.id);
                const isChecked = selectedIds.has(file.id);
                return (
                <div
                  key={file.id}
                  className="bg-product-soft rounded-lg shadow-sm border border-stroke-dark p-6 hover:shadow-md transition-shadow"
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="pt-1 shrink-0">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => handleToggleSelect(file.id)}
                        aria-label={`Select ${file.title || 'Untitled snippet'}`}
                        data-testid="history-select-checkbox"
                        className="h-4 w-4 accent-accent cursor-pointer"
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 mb-2">
                        <h3 className="text-lg font-medium text-content-on-dark truncate">
                          {file.title}
                        </h3>
                        <span className={`px-2 py-1 text-xs font-medium rounded border ${getLanguageColor(file.language)}`}>
                          {file.language.toUpperCase()}
                        </span>
                        {isPinned && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs font-medium rounded border border-accent/40 bg-accent/15 text-accent">
                            <Pin className="w-3 h-3" aria-hidden="true" />
                            Pinned
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-4 text-sm text-content-on-dark-soft mb-3">
                        <span className="flex items-center gap-1">
                          <Calendar className="w-4 h-4" />
                          {formatDate(file.created_at)}
                        </span>
                        <span>{formatCodeHistorySize(file.code_content)}</span>
                      </div>

                      <div className="bg-product rounded p-3 max-h-32 overflow-hidden">
                        <pre className="text-sm text-content-on-dark whitespace-pre-wrap line-clamp-4">
                          {file.code_content.substring(0, 200)}
                          {file.code_content.length > 200 && '...'}
                        </pre>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleTogglePin(file.id)}
                        className={`p-2 hover:bg-product-active rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                          isPinned ? 'text-accent' : 'text-content-on-dark-soft hover:text-content-on-dark'
                        }`}
                        title={isPinned ? 'Unpin entry' : 'Pin entry'}
                        aria-label={isPinned ? 'Unpin entry' : 'Pin entry'}
                      >
                        <Pin className="w-4 h-4" aria-hidden="true" />
                      </button>

                      <button
                        type="button"
                        onClick={() => setSelectedFile(file)}
                        className="p-2 hover:bg-product-active rounded-lg text-content-on-dark-soft hover:text-content-on-dark transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        title="View full content"
                        aria-label="View full content"
                      >
                        <Eye className="w-4 h-4" />
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleCopyContent(file.id, file.code_content)}
                        className="p-2 hover:bg-product-active rounded-lg text-content-on-dark-soft hover:text-content-on-dark transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        title="Copy code"
                        aria-label="Copy code"
                      >
                        {copiedId === file.id ? <Check className="w-4 h-4 text-success" /> : <Copy className="w-4 h-4" />}
                      </button>

                      {onLoadCode && isSupportedHistoryLanguage(file.language) && (
                        <button
                          type="button"
                          onClick={() => onLoadCode(file)}
                          className="p-2 hover:bg-accent-subtle rounded-lg text-content-on-dark-soft hover:text-accent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                          title="Load into editor"
                          aria-label="Load into editor"
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => downloadFile(file)}
                        className="p-2 hover:bg-success-subtle rounded-lg text-content-on-dark-soft hover:text-success transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        title="Download file"
                        aria-label="Download file"
                      >
                        <Download className="w-4 h-4" />
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDelete(file)}
                        className="p-2 hover:bg-danger-subtle rounded-lg text-content-on-dark-soft hover:text-red-300 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                        title="Delete file"
                        aria-label="Delete file"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
                );
              })
            ) : usingLegacySelectionHistory ? (
              // Legacy Selection History List (when explicitly supplied via props)
              (paginatedItems as HistoryItem[]).map((item) => (
                <div
                  key={item.id}
                  className="bg-product-soft rounded-lg shadow-sm border border-stroke-dark p-6 hover:shadow-md transition-shadow"
                >
                  <div className="flex items-start justify-between">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-3 mb-2">
                        <span className="text-lg font-medium text-content-on-dark capitalize">
                          {item.operation}
                        </span>
                        <span className={`px-2 py-1 text-xs font-medium rounded border ${getLanguageColor(item.language)}`}>
                          {item.language.toUpperCase()}
                        </span>
                      </div>

                      <div className="flex items-center gap-4 text-sm text-content-on-dark-soft mb-3">
                        <span className="flex items-center gap-1">
                          <History className="w-4 h-4" />
                          {formatDate(item.timestamp)}
                        </span>
                      </div>

                      <div className="bg-product rounded p-3 max-h-32 overflow-hidden mb-3">
                        <p className="text-xs text-content-on-dark-soft mb-1">Code Preview:</p>
                        <pre className="text-sm text-content-on-dark whitespace-pre-wrap line-clamp-2 font-mono">
                          {item.codePreview}
                        </pre>
                      </div>

                      <div className="text-sm text-content-on-dark-soft line-clamp-2">
                        <span className="font-medium text-content-on-dark">Result: </span>
                        {item.result.explanation}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 ml-4">
                      <button
                        onClick={() => setSelectedHistoryItem(item)}
                        className="p-2 hover:bg-product-active rounded-lg text-content-on-dark-soft hover:text-content-on-dark transition-colors"
                        title="View details"
                        aria-label="View operation details"
                      >
                        <Eye className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              ))
            ) : (
              // Real AI Operations Metadata List (GB-QA-006)
              (paginatedItems as AiOperationRecord[]).map((op) => {
                const durationLabel = formatDuration(op.durationMs);
                return (
                  <div
                    key={op.id}
                    data-testid="ai-op-history-row"
                    className="bg-product-soft rounded-lg shadow-sm border border-stroke-dark p-6 hover:shadow-md transition-shadow"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 mb-2">
                          <span className="text-base font-medium text-content-on-dark">
                            {AI_OPERATION_TYPE_LABELS[op.operationType]}
                          </span>
                          <span className={`px-2 py-0.5 text-xs font-medium rounded border ${getStatusBadgeClasses(op.status)}`}>
                            {getStatusLabel(op.status)}
                          </span>
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded border border-stroke-dark bg-product text-content-on-dark-soft">
                            <FolderGit2 className="w-3 h-3" aria-hidden="true" />
                            {getProjectLabel(op.projectId)}
                          </span>
                        </div>

                        <p className="text-sm text-content-on-dark mb-3">{op.summary}</p>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-content-on-dark-soft">
                          <span className="flex items-center gap-1">
                            <History className="w-3.5 h-3.5" aria-hidden="true" />
                            {formatDate(op.startedAt)}
                          </span>
                          {durationLabel && (
                            <span className="flex items-center gap-1">
                              <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                              {durationLabel}
                            </span>
                          )}
                          {(op.providerName || op.modelId) && (
                            <span>
                              {[op.providerName, op.modelId].filter(Boolean).join(' / ')}
                            </span>
                          )}
                          {op.fileRef && (
                            <span className="flex items-center gap-1 font-mono truncate max-w-[260px]">
                              <FileCode2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                              {op.fileRef}
                            </span>
                          )}
                        </div>

                        {op.errorSummary && (
                          <p className="mt-2 text-xs text-red-300 line-clamp-2">
                            Error: {op.errorSummary}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setSelectedAiOp(op)}
                          className="p-2 hover:bg-product-active rounded-lg text-content-on-dark-soft hover:text-content-on-dark transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                          title="View operation metadata"
                          aria-label="View operation metadata"
                        >
                          <Eye className="w-4 h-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteSingleAiOp(op)}
                          className="p-2 hover:bg-danger-subtle rounded-lg text-content-on-dark-soft hover:text-red-300 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                          title="Delete operation metadata"
                          aria-label="Delete operation metadata"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* Pagination (windowed for large collections) */}
        {totalPages > 1 && (
          <nav aria-label="History pagination" className="mt-8 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => setCurrentPage(Math.max(1, safePage - 1))}
              disabled={safePage === 1}
              className="px-3 py-2 border border-stroke-dark-strong text-content-on-dark rounded-lg hover:bg-product-active disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Previous
            </button>

            {getHistoryPaginationItems(safePage, totalPages).map((item, idx) =>
              item === 'ellipsis' ? (
                <span
                  key={`ellipsis-${idx}`}
                  className="px-2 py-2 text-content-on-dark-soft select-none"
                  aria-hidden="true"
                >
                  ...
                </span>
              ) : (
                <button
                  key={item}
                  type="button"
                  aria-current={safePage === item ? 'page' : undefined}
                  onClick={() => setCurrentPage(item)}
                  className={`px-3 py-2 border rounded-lg ${safePage === item
                    ? 'bg-accent text-accent-fg border-accent'
                    : 'border-stroke-dark-strong text-content-on-dark hover:bg-product-active'
                    }`}
                >
                  {item}
                </button>
              ),
            )}

            <button
              type="button"
              onClick={() => setCurrentPage(Math.min(totalPages, safePage + 1))}
              disabled={safePage === totalPages}
              className="px-3 py-2 border border-stroke-dark-strong text-content-on-dark rounded-lg hover:bg-product-active disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Next
            </button>
          </nav>
        )}

        {/* File Preview Modal */}
        {selectedFile && (
          <div
            className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4"
            onClick={() => setSelectedFile(null)}
          >
            <div
              ref={previewModalRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="code-history-preview-title"
              aria-describedby="code-history-preview-desc"
              data-testid="code-history-preview-modal"
              onClick={(e) => e.stopPropagation()}
              className="bg-product-soft rounded-lg shadow-xl w-full max-w-4xl max-h-[90vh] overflow-hidden flex flex-col"
            >
              <div className="p-6 border-b border-stroke-dark">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h3 id="code-history-preview-title" className="text-lg font-semibold text-content-on-dark truncate">
                      {selectedFile.title}
                    </h3>
                    <p id="code-history-preview-desc" className="text-sm text-content-on-dark-soft">
                      {selectedFile.language.toUpperCase()} • {formatDate(selectedFile.created_at)}
                    </p>
                  </div>
                  <button
                    ref={previewCloseRef}
                    type="button"
                    onClick={() => setSelectedFile(null)}
                    aria-label="Close code preview dialog"
                    className="p-2 hover:bg-product-active rounded-lg text-content-on-dark-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent shrink-0"
                  >
                    <X className="w-5 h-5" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="p-6 overflow-auto flex-1">
                {selectedFile.code_content.length > HISTORY_INLINE_PREVIEW_CHAR_LIMIT && !showFullPreview ? (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber/40 bg-amber/10 p-3 text-xs text-content-on-dark">
                      <span>
                        Large snippet ({formatCodeHistorySize(selectedFile.code_content)}). Showing first {HISTORY_INLINE_PREVIEW_CHAR_LIMIT.toLocaleString()} characters to keep UI responsive.
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowFullPreview(true)}
                        className="rounded border border-stroke-dark-strong bg-product px-2.5 py-1 text-xs font-medium hover:bg-product-active"
                      >
                        Show Full Content
                      </button>
                    </div>
                    <pre className="bg-product p-4 rounded-lg text-sm text-content-on-dark whitespace-pre-wrap overflow-x-auto font-mono">
                      {selectedFile.code_content.slice(0, HISTORY_INLINE_PREVIEW_CHAR_LIMIT)}
                    </pre>
                  </div>
                ) : (
                  <pre className="bg-product p-4 rounded-lg text-sm text-content-on-dark whitespace-pre-wrap overflow-x-auto font-mono">
                    {selectedFile.code_content}
                  </pre>
                )}
              </div>

              <div className="p-6 border-t border-stroke-dark flex flex-wrap justify-end gap-3">
                <button
                  type="button"
                  onClick={() => void handleCopyContent(selectedFile.id, selectedFile.code_content)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 border border-stroke-dark-strong bg-product hover:bg-product-active text-content-on-dark rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {copiedId === selectedFile.id ? <Check className="w-4 h-4 text-success" /> : <Copy className="w-4 h-4" />}
                  {copiedId === selectedFile.id ? 'Copied' : 'Copy'}
                </button>
                {onLoadCode && isSupportedHistoryLanguage(selectedFile.language) && (
                  <button
                    type="button"
                    onClick={() => {
                      onLoadCode(selectedFile);
                      setSelectedFile(null);
                    }}
                    className="px-4 py-2 bg-accent hover:bg-accent-hover text-content-on-dark rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                  >
                    Load into Editor
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => downloadFile(selectedFile)}
                  className="px-4 py-2 bg-success hover:brightness-110 text-content-on-dark rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  Download
                </button>
              </div>
            </div>
          </div>
        )}

        {/* History Item Detail Modal */}
        {selectedHistoryItem && (
          <div
            className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4"
            onClick={() => setSelectedHistoryItem(null)}
          >
            <div
              ref={historyModalRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="code-history-detail-title"
              aria-describedby="code-history-detail-desc"
              data-testid="code-history-detail-modal"
              onClick={(e) => e.stopPropagation()}
              className="bg-product-soft rounded-lg shadow-xl w-full max-w-4xl max-h-[90vh] overflow-hidden flex flex-col"
            >
              <div className="p-6 border-b border-stroke-dark">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h3 id="code-history-detail-title" className="text-lg font-semibold text-content-on-dark capitalize truncate">
                      {selectedHistoryItem.operation} Operation
                    </h3>
                    <p id="code-history-detail-desc" className="text-sm text-content-on-dark-soft">
                      {selectedHistoryItem.language.toUpperCase()} • {formatDate(selectedHistoryItem.timestamp)}
                    </p>
                  </div>
                  <button
                    ref={historyCloseRef}
                    type="button"
                    onClick={() => setSelectedHistoryItem(null)}
                    aria-label="Close history operation dialog"
                    className="p-2 hover:bg-product-active rounded-lg text-content-on-dark-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent shrink-0"
                  >
                    <X className="w-5 h-5" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="p-6 overflow-auto flex-1 space-y-6">
                {/* Explanation */}
                <div>
                  <h4 className="text-sm font-medium text-content-on-dark-soft mb-2">Explanation</h4>
                  <div className="bg-product p-4 rounded-lg text-sm text-content-on-dark whitespace-pre-wrap">
                    {selectedHistoryItem.result.explanation}
                  </div>
                </div>

                {/* Code Preview */}
                <div>
                  <h4 className="text-sm font-medium text-content-on-dark-soft mb-2">Original Code</h4>
                  <pre className="bg-product p-4 rounded-lg text-sm text-content-on-dark whitespace-pre-wrap overflow-x-auto font-mono">
                    {selectedHistoryItem.codePreview}
                  </pre>
                </div>

                {/* Suggested Code (if any) */}
                {selectedHistoryItem.result.suggestedCode && (
                  <div>
                    <h4 className="text-sm font-medium text-content-on-dark-soft mb-2">Suggested Code</h4>
                    <pre className="bg-product p-4 rounded-lg text-sm text-success whitespace-pre-wrap overflow-x-auto font-mono border border-success/30">
                      {selectedHistoryItem.result.suggestedCode}
                    </pre>
                  </div>
                )}
              </div>

              <div className="p-6 border-t border-stroke-dark flex justify-end">
                <button
                  type="button"
                  onClick={() => setSelectedHistoryItem(null)}
                  className="px-4 py-2 bg-product-active hover:bg-product-hover text-content-on-dark rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Real AI Operation Metadata Detail Modal */}
        {selectedAiOp && (
          <div
            className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4"
            onClick={() => setSelectedAiOp(null)}
          >
            <div
              ref={aiOpModalRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="code-history-ai-op-title"
              aria-describedby="code-history-ai-op-desc"
              data-testid="code-history-ai-op-detail-modal"
              onClick={(e) => e.stopPropagation()}
              className="bg-product-soft rounded-lg shadow-xl w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col"
            >
              <div className="p-6 border-b border-stroke-dark">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <h3 id="code-history-ai-op-title" className="text-lg font-semibold text-content-on-dark truncate">
                      {AI_OPERATION_TYPE_LABELS[selectedAiOp.operationType]}
                    </h3>
                    <p id="code-history-ai-op-desc" className="text-sm text-content-on-dark-soft">
                      {getStatusLabel(selectedAiOp.status)} • {formatDate(selectedAiOp.startedAt)}
                    </p>
                  </div>
                  <button
                    ref={aiOpCloseRef}
                    type="button"
                    onClick={() => setSelectedAiOp(null)}
                    aria-label="Close AI operation details dialog"
                    className="p-2 hover:bg-product-active rounded-lg text-content-on-dark-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent shrink-0"
                  >
                    <X className="w-5 h-5" aria-hidden="true" />
                  </button>
                </div>
              </div>

              <div className="p-6 overflow-auto flex-1 space-y-4 text-sm">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="bg-product rounded-lg p-3 border border-stroke-dark">
                    <div className="text-xs text-content-on-dark-soft mb-1">Project</div>
                    <div className="text-content-on-dark break-all">{getProjectLabel(selectedAiOp.projectId)}</div>
                  </div>
                  <div className="bg-product rounded-lg p-3 border border-stroke-dark">
                    <div className="text-xs text-content-on-dark-soft mb-1">Status</div>
                    <div className="text-content-on-dark">{getStatusLabel(selectedAiOp.status)}</div>
                  </div>
                  <div className="bg-product rounded-lg p-3 border border-stroke-dark">
                    <div className="text-xs text-content-on-dark-soft mb-1">Provider / Model</div>
                    <div className="text-content-on-dark break-all">
                      {[selectedAiOp.providerName || selectedAiOp.providerId, selectedAiOp.modelId].filter(Boolean).join(' / ') || 'Not recorded'}
                    </div>
                  </div>
                  <div className="bg-product rounded-lg p-3 border border-stroke-dark">
                    <div className="text-xs text-content-on-dark-soft mb-1">Duration</div>
                    <div className="text-content-on-dark">{formatDuration(selectedAiOp.durationMs) || 'Not measured'}</div>
                  </div>
                </div>

                {selectedAiOp.fileRef && (
                  <div className="bg-product rounded-lg p-3 border border-stroke-dark">
                    <div className="text-xs text-content-on-dark-soft mb-1">File Reference</div>
                    <div className="font-mono text-content-on-dark break-all">{selectedAiOp.fileRef}</div>
                  </div>
                )}

                <div className="bg-product rounded-lg p-3 border border-stroke-dark">
                  <div className="text-xs text-content-on-dark-soft mb-1">Summary</div>
                  <div className="text-content-on-dark whitespace-pre-wrap">{selectedAiOp.summary}</div>
                </div>

                {selectedAiOp.errorSummary && (
                  <div className="bg-red-500/10 rounded-lg p-3 border border-red-500/30">
                    <div className="text-xs text-red-300 mb-1">Error Summary (redacted)</div>
                    <div className="text-red-200 whitespace-pre-wrap break-words">{selectedAiOp.errorSummary}</div>
                  </div>
                )}

                <p className="text-xs text-content-on-dark-soft">
                  For privacy, only operation metadata is stored locally. Raw prompts, AI responses, API keys, and source code contents are not recorded here.
                </p>
              </div>

              <div className="p-6 border-t border-stroke-dark flex justify-end">
                <button
                  type="button"
                  onClick={() => setSelectedAiOp(null)}
                  className="px-4 py-2 bg-product-active hover:bg-product-hover text-content-on-dark rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default CodeHistoryPage;