import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  EyeOff,
  History,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  Shield,
} from 'lucide-react';
import {
  CHECKPOINTS_UPDATED_EVENT,
  checkpointStore,
  loadTimelineSettings,
  saveTimelineSettings,
} from '../../services/checkpoints/checkpointStore';
import {
  isCheckpointExcludedByDefault,
  validateCheckpointPath,
} from '../../services/checkpoints/checkpointPrivacy';
import type {
  FileRevisionSummary,
  TimelineSettings,
} from '../../services/checkpoints/checkpointTypes';
import { formatBytes } from '../../services/projectArchiveService';
import Codicon from '../ui/Codicon';

const TRIGGER_LABELS: Record<string, string> = {
  manual: 'Manual',
  'auto:interval': 'Auto',
  'auto:pre-restore': 'Pre-Restore',
  'auto:destructive': 'Safety',
  'auto:multi-file-edit': 'Multi-file',
  'auto:ai-edit': 'AI Edit',
  'legacy-snapshot': 'Legacy',
};

export interface FileTimelinePanelProps {
  projectId: string;
  activePath: string | null;
  /** Optional explicit historical path override (for deleted or previously renamed files). */
  overridePath?: string | null;
  isActiveFileDirty?: boolean;
  onSelectRevision: (
    targetPath: string,
    revision: FileRevisionSummary,
    allRevisions: FileRevisionSummary[],
  ) => void;
  onOpenProjectTimeMachine?: () => void;
}

export const FileTimelinePanel: React.FC<FileTimelinePanelProps> = ({
  projectId,
  activePath,
  overridePath,
  isActiveFileDirty = false,
  onSelectRevision,
  onOpenProjectTimeMachine,
}) => {
  const [settings, setSettings] = useState<TimelineSettings>(() => loadTimelineSettings());
  const [manualPathInput, setManualPathInput] = useState('');
  const [showPathLookup, setShowPathLookup] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [triggerFilter, setTriggerFilter] = useState<'all' | 'manual' | 'auto' | 'protected'>('all');
  const [dateFilter, setDateFilter] = useState<'all' | 'today' | '7d' | '30d'>('all');

  const [revisions, setRevisions] = useState<FileRevisionSummary[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requestIdRef = useRef(0);

  const effectiveRawPath = overridePath || manualPathInput.trim() || activePath || '';
  const validatedPath = useMemo(() => {
    if (!effectiveRawPath) return { path: null as string | null, invalid: null as string | null };
    try {
      return { path: validateCheckpointPath(effectiveRawPath), invalid: null };
    } catch (err) {
      return {
        path: null,
        invalid: err instanceof Error ? err.message : 'Invalid workspace path.',
      };
    }
  }, [effectiveRawPath]);

  const isExcluded = validatedPath.path ? isCheckpointExcludedByDefault(validatedPath.path) : false;

  const fetchRevisions = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    if (!projectId || !validatedPath.path) {
      setRevisions([]);
      setError(validatedPath.invalid);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setError(null);
    try {
      const list = await checkpointStore.listFileRevisions(projectId, validatedPath.path);
      if (requestIdRef.current !== reqId) return;
      setRevisions(list);
    } catch (err) {
      if (requestIdRef.current !== reqId) return;
      setRevisions([]);
      setError(err instanceof Error ? err.message : 'Failed to load file history.');
    } finally {
      if (requestIdRef.current === reqId) setIsLoading(false);
    }
  }, [projectId, validatedPath.path, validatedPath.invalid]);

  useEffect(() => {
    void fetchRevisions();
  }, [fetchRevisions]);

  useEffect(() => {
    if (!settings.autoRefresh || !projectId) return;
    const onUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<{ projectId?: string }>).detail;
      if (!detail?.projectId || detail.projectId === projectId) {
        void fetchRevisions();
      }
    };
    window.addEventListener(CHECKPOINTS_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(CHECKPOINTS_UPDATED_EVENT, onUpdated);
  }, [settings.autoRefresh, projectId, fetchRevisions]);

  const updatePref = (partial: Partial<TimelineSettings>) => {
    const next = saveTimelineSettings(partial);
    setSettings(next);
  };

  const visibleRevisions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    let list = [...revisions];

    // Sort chronologically first so identical-revision deduplication keeps the right boundary.
    list.sort((a, b) =>
      settings.sortOrder === 'newest' ? b.createdAt - a.createdAt : a.createdAt - b.createdAt,
    );

    if (!settings.showIdenticalRevisions) {
      const deduped: FileRevisionSummary[] = [];
      for (const rev of list) {
        const prev = deduped[deduped.length - 1];
        if (!prev || prev.hash !== rev.hash) {
          deduped.push(rev);
        }
      }
      list = deduped;
    }

    const now = Date.now();
    const minTs =
      dateFilter === 'today'
        ? now - 24 * 60 * 60 * 1000
        : dateFilter === '7d'
          ? now - 7 * 24 * 60 * 60 * 1000
          : dateFilter === '30d'
            ? now - 30 * 24 * 60 * 60 * 1000
            : 0;

    return list.filter((rev) => {
      if (triggerFilter === 'manual' && rev.trigger !== 'manual') return false;
      if (triggerFilter === 'auto' && !rev.trigger.startsWith('auto:')) return false;
      if (triggerFilter === 'protected' && !rev.protected) return false;
      if (minTs > 0 && rev.createdAt < minTs) return false;
      if (!q) return true;
      return (
        rev.checkpointName.toLowerCase().includes(q) ||
        (rev.description ?? '').toLowerCase().includes(q) ||
        rev.hash.toLowerCase().includes(q) ||
        (TRIGGER_LABELS[rev.trigger] ?? rev.trigger).toLowerCase().includes(q)
      );
    });
  }, [revisions, settings.sortOrder, settings.showIdenticalRevisions, triggerFilter, dateFilter, searchQuery]);

  if (!effectiveRawPath && !showPathLookup) {
    return (
      <div
        className="px-3 py-3 text-[11px] text-[#858585] bg-[#1f1f1f] space-y-2"
        data-testid="file-timeline-panel"
      >
        <p>Select a file to inspect its version history.</p>
        <button
          type="button"
          onClick={() => setShowPathLookup(true)}
          className="text-accent hover:underline cursor-pointer"
        >
          Look up historical path
        </button>
      </div>
    );
  }

  return (
    <div
      className="flex flex-col bg-[#1f1f1f] text-[11px] text-[#cccccc] max-h-72"
      data-testid="file-timeline-panel"
    >
      {/* Compact Header Controls */}
      <div className="px-2 py-1.5 border-b border-[#2b2b2b] space-y-1.5">
        <div className="flex items-center justify-between gap-1">
          <span
            className="truncate font-mono text-[10px] text-[#cccccc]"
            title={validatedPath.path ?? effectiveRawPath}
          >
            {validatedPath.path ?? effectiveRawPath}
          </span>
          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={() => setShowPathLookup((v) => !v)}
              title="Inspect historical file path"
              aria-label="Inspect historical file path"
              className={`p-1 rounded-[2px] hover:bg-[#2a2d2e] ${showPathLookup ? 'text-accent' : 'text-[#858585]'}`}
            >
              <Search className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() =>
                updatePref({
                  sortOrder: settings.sortOrder === 'newest' ? 'oldest' : 'newest',
                })
              }
              title={`Order: ${settings.sortOrder === 'newest' ? 'Newest first' : 'Oldest first'} (click to flip)`}
              aria-label="Toggle revision sort order"
              data-testid="timeline-sort-toggle"
              className="px-1 py-0.5 rounded-[2px] hover:bg-[#2a2d2e] text-[10px] text-[#9d9d9d]"
            >
              {settings.sortOrder === 'newest' ? 'New' : 'Old'}
            </button>
            <button
              type="button"
              onClick={() =>
                updatePref({
                  showIdenticalRevisions: !settings.showIdenticalRevisions,
                })
              }
              title={
                settings.showIdenticalRevisions
                  ? 'Showing identical revisions (click to collapse)'
                  : 'Hiding consecutive identical revisions (click to show all)'
              }
              aria-label="Toggle identical revisions"
              className={`p-1 rounded-[2px] hover:bg-[#2a2d2e] ${
                settings.showIdenticalRevisions ? 'text-[#858585]' : 'text-accent'
              }`}
            >
              <EyeOff className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => void fetchRevisions()}
              title="Refresh timeline"
              aria-label="Refresh timeline"
              data-testid="timeline-refresh-btn"
              className="p-1 rounded-[2px] hover:bg-[#2a2d2e] text-[#858585] hover:text-[#cccccc]"
            >
              <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {showPathLookup && (
          <div className="space-y-1">
            <input
              type="text"
              value={manualPathInput}
              onChange={(e) => setManualPathInput(e.target.value)}
              placeholder="Historical path (e.g. src/old.js)"
              data-testid="timeline-path-input"
              className="w-full px-2 py-1 rounded-[2px] border border-[#3c3c3c] bg-[#252526] text-[10px] text-[#cccccc] placeholder:text-[#707070] outline-none focus:border-accent"
            />
            <p className="text-[10px] text-[#707070]">
              Lookup is by exact workspace path. Rename tracking is not stored.
            </p>
          </div>
        )}

        {/* Filter Row */}
        <div className="flex items-center justify-between gap-1 flex-wrap">
          <div className="flex items-center gap-1 flex-wrap">
            {(['all', 'manual', 'auto', 'protected'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setTriggerFilter(f)}
                className={`px-1.5 py-0.5 rounded-[2px] text-[10px] capitalize cursor-pointer ${
                  triggerFilter === f
                    ? 'bg-[#04395e] text-white'
                    : 'text-[#858585] hover:bg-[#2a2d2e] hover:text-[#cccccc]'
                }`}
              >
                {f}
              </button>
            ))}
          </div>
          {revisions.length > 0 && (
            <div className="flex items-center gap-0.5">
              {(['all', 'today', '7d', '30d'] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDateFilter(d)}
                  data-testid={`timeline-date-${d}`}
                  className={`px-1 py-0.5 rounded-[2px] text-[9px] uppercase cursor-pointer ${
                    dateFilter === d
                      ? 'bg-[#37373d] text-white'
                      : 'text-[#757575] hover:bg-[#2a2d2e] hover:text-[#cccccc]'
                  }`}
                >
                  {d === 'all' ? 'All' : d === 'today' ? '24h' : d}
                </button>
              ))}
            </div>
          )}
        </div>

        {revisions.length > 1 && (
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by checkpoint name or hash..."
            data-testid="timeline-search-input"
            className="w-full px-2 py-0.5 rounded-[2px] border border-[#3c3c3c] bg-[#252526] text-[10px] text-[#cccccc] placeholder:text-[#707070] outline-none focus:border-accent"
          />
        )}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto divide-y divide-[#2b2b2b]/60">
        {/* Current working version row */}
        {validatedPath.path && !manualPathInput.trim() && !overridePath && (
          <div className="px-2.5 py-1.5 flex items-center justify-between gap-2 bg-[#252526]/70">
            <span className="flex items-center gap-1.5 min-w-0">
              <Codicon name="edit" className="text-[11px] text-accent shrink-0" />
              <span className="truncate font-medium text-[#e0e0e0]">
                Current working copy
              </span>
            </span>
            <span className="text-[9px] uppercase px-1.5 py-0.5 rounded-[2px] border border-[#3c3c3c] text-[#9d9d9d] shrink-0">
              {isActiveFileDirty ? 'Unsaved' : 'Saved'}
            </span>
          </div>
        )}

        {isLoading ? (
          <div className="px-3 py-4 flex items-center gap-2 text-[#858585]">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Loading revisions...</span>
          </div>
        ) : error ? (
          <div
            className="px-3 py-3 text-[#f48771] space-y-1.5"
            role="alert"
            data-testid="timeline-error-state"
          >
            <div className="flex items-start gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span className="break-words">{error}</span>
            </div>
            <button
              type="button"
              onClick={() => void fetchRevisions()}
              className="text-accent hover:underline"
            >
              Retry
            </button>
          </div>
        ) : visibleRevisions.length === 0 ? (
          <div className="px-3 py-3 text-[#858585] space-y-1.5" data-testid="timeline-empty-state">
            {isExcluded ? (
              <p className="flex items-start gap-1.5 text-[#cca700]">
                <Shield className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>
                  This file matches sensitive or build-artifact exclusion rules and is excluded from checkpoints by default.
                </span>
              </p>
            ) : (
              <p className="flex items-start gap-1.5">
                <History className="w-3.5 h-3.5 shrink-0 mt-0.5 opacity-60" />
                <span>
                  {revisions.length > 0
                    ? 'No revisions match the current filter.'
                    : 'No checkpoint revisions recorded for this path yet.'}
                </span>
              </p>
            )}
            {onOpenProjectTimeMachine && !isExcluded && (
              <button
                type="button"
                onClick={onOpenProjectTimeMachine}
                className="text-accent hover:underline cursor-pointer"
              >
                Open Time Machine to create checkpoint
              </button>
            )}
          </div>
        ) : (
          visibleRevisions.map((rev) => (
            <button
              key={rev.checkpointId}
              type="button"
              onClick={() => {
                if (!validatedPath.path) return;
                onSelectRevision(validatedPath.path, rev, revisions);
              }}
              data-testid="timeline-revision-row"
              className="w-full px-2.5 py-1.5 text-left hover:bg-[#2a2d2e] transition-colors flex flex-col gap-0.5 cursor-pointer"
            >
              <div className="flex items-center justify-between gap-1.5 min-w-0">
                <span className="truncate font-medium text-[#e0e0e0] flex items-center gap-1">
                  {rev.protected && <Lock className="w-2.5 h-2.5 text-accent shrink-0" />}
                  <span className="truncate">{rev.checkpointName}</span>
                </span>
                <span className="text-[9px] shrink-0 text-[#9d9d9d] px-1 rounded-[2px] border border-[#3c3c3c]">
                  {TRIGGER_LABELS[rev.trigger] ?? rev.trigger}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 text-[10px] text-[#858585]">
                <span className="flex items-center gap-1 truncate" title={new Date(rev.createdAt).toISOString()}>
                  <Clock className="w-2.5 h-2.5 shrink-0" />
                  <span className="truncate">{new Date(rev.createdAt).toLocaleString()}</span>
                </span>
                <span className="shrink-0 font-mono text-[9px] text-[#757575]">
                  {rev.hash.slice(0, 7)} | {formatBytes(rev.sizeBytes)}
                </span>
              </div>
            </button>
          ))
        )}
      </div>
    </div>
  );
};

export default FileTimelinePanel;
