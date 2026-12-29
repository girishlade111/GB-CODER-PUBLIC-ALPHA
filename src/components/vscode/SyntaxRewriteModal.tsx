import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  Code2,
  Loader2,
  Search,
  Shield,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import type { ProjectFile } from '../../types/files';
import {
  analyzeSyntaxRewrite,
  applySyntaxRewriteBatch,
  buildValidatedTransformedFile,
  loadSyntaxRewriteSettings,
  type StructuralSearchKind,
  type SyntaxAnalysisResult,
  type SyntaxRewriteOperation,
  type SyntaxRewriteScope,
} from '../../services/syntax/syntaxRewriteService';
import { useTheme } from '../../hooks/useTheme';
import { LocalDiffEditor } from '../LocalMonacoEditor';
import { VscBadge, VscButton, VscSelect } from '../ui/vscPrimitives';

export interface SyntaxRewriteModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
  files: ProjectFile[];
  activeFilePath: string | null;
  onApplyUpdates: (
    updates: Array<{ path: string; content: string }>,
    meta: { projectId: string; preRewriteCheckpointId: string },
  ) => Promise<void>;
}

const OP_OPTIONS = [
  { value: 'jsx-attribute-rename', label: 'JSX Attribute Rename' },
  { value: 'identifier-rewrite', label: 'Identifier Rewrite (Structural)' },
  { value: 'import-specifier-rename', label: 'Import Specifier Rename' },
  { value: 'structural-search', label: 'Structural Search (Read-only)' },
];

const SEARCH_KIND_OPTIONS = [
  { value: 'jsx-attribute', label: 'JSX Attribute' },
  { value: 'identifier', label: 'Identifier' },
  { value: 'import-declaration', label: 'Import Declaration' },
  { value: 'call-expression', label: 'Call Expression' },
];

const SCOPE_OPTIONS = [
  { value: 'project', label: 'Current project' },
  { value: 'folder', label: 'Folder' },
  { value: 'current-file', label: 'Current file' },
];

const SyntaxRewriteModal: React.FC<SyntaxRewriteModalProps> = ({
  isOpen,
  onClose,
  projectId,
  files,
  activeFilePath,
  onApplyUpdates,
}) => {
  const { isDark } = useTheme();
  const initialPrefs = useMemo(() => loadSyntaxRewriteSettings(), []);

  const [operation, setOperation] = useState<SyntaxRewriteOperation>('jsx-attribute-rename');
  const [searchKind, setSearchKind] = useState<StructuralSearchKind>('jsx-attribute');
  const [search, setSearch] = useState('');
  const [replacement, setReplacement] = useState('');
  const [jsxTagFilter, setJsxTagFilter] = useState('');
  const [includeMemberAccess, setIncludeMemberAccess] = useState(initialPrefs.includeMemberAccess);
  const [scope, setScope] = useState<SyntaxRewriteScope>(initialPrefs.defaultScope);
  const [folderPath, setFolderPath] = useState('');
  const [diffMode, setDiffMode] = useState<'side-by-side' | 'inline'>(initialPrefs.defaultDiffMode);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [analysis, setAnalysis] = useState<SyntaxAnalysisResult | null>(null);
  const [selectedMatchIds, setSelectedMatchIds] = useState<Set<string>>(new Set());
  const [previewPath, setPreviewPath] = useState<string | null>(null);
  const [previewModified, setPreviewModified] = useState<string>('');
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showSkipped, setShowSkipped] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const activeProjectRef = useRef(projectId);
  activeProjectRef.current = projectId;
  const diffEditorRef = useRef<{
    setModel: (m: null) => void;
    getModel: () => { original?: { dispose: () => void }; modified?: { dispose: () => void } } | null;
  } | null>(null);

  const disposeDiffModels = useCallback(() => {
    const ed = diffEditorRef.current;
    if (!ed) return;
    try {
      const models = ed.getModel();
      ed.setModel(null);
      models?.original?.dispose();
      models?.modified?.dispose();
    } catch {
      // ignore already-disposed models
    }
    diffEditorRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      disposeDiffModels();
    };
  }, [disposeDiffModels]);

  // Clear stale analysis if user switches projects.
  useEffect(() => {
    abortRef.current?.abort();
    setAnalysis(null);
    setSelectedMatchIds(new Set());
    setPreviewPath(null);
    setPreviewModified('');
    setErrorMsg(null);
  }, [projectId]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isApplying) {
        abortRef.current?.abort();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, isApplying, onClose]);

  const previewFileEntry = useMemo(
    () => analysis?.files.find((f) => f.path === previewPath) ?? analysis?.files[0] ?? null,
    [analysis, previewPath],
  );

  useEffect(() => {
    if (!previewFileEntry || !analysis) {
      setPreviewModified('');
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    const chosen = previewFileEntry.matches.filter((m) => selectedMatchIds.has(m.id));
    if (analysis.query.operation === 'structural-search' || chosen.length === 0) {
      setPreviewModified(previewFileEntry.originalContent);
      setPreviewError(null);
      return;
    }
    void buildValidatedTransformedFile(
      previewFileEntry.path,
      previewFileEntry.originalContent,
      chosen,
    ).then((res) => {
      if (cancelled) return;
      if (res.valid) {
        setPreviewModified(res.transformedContent);
        setPreviewError(null);
      } else {
        setPreviewModified(previewFileEntry.originalContent);
        setPreviewError(res.error ?? 'Transform preview failed.');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [previewFileEntry, analysis, selectedMatchIds]);

  // Close modal on Escape key
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleAnalyze = async (e?: React.FormEvent) => {
    e?.preventDefault();
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsAnalyzing(true);
    setErrorMsg(null);
    setAnalysis(null);
    setSelectedMatchIds(new Set());
    setPreviewPath(null);
    const prefs = loadSyntaxRewriteSettings();

    try {
      const result = await analyzeSyntaxRewrite(
        projectId,
        files,
        {
          operation,
          search,
          replacement,
          jsxTagFilter: jsxTagFilter.trim() || undefined,
          searchKind,
          includeMemberAccess,
          scope,
          activeFilePath,
          folderPath: folderPath.trim() || undefined,
          maxFileSizeKb: prefs.maxFileSizeKb,
          excludeIgnoredAndSensitive: prefs.excludeIgnoredAndSensitive,
        },
        controller.signal,
      );
      if (controller.signal.aborted || activeProjectRef.current !== projectId) return;
      setAnalysis(result);
      const allIds = new Set<string>();
      if (operation !== 'structural-search') {
        for (const f of result.files) {
          for (const m of f.matches) allIds.add(m.id);
        }
      }
      setSelectedMatchIds(allIds);
      setPreviewPath(result.files[0]?.path ?? null);
    } catch (err) {
      if (controller.signal.aborted) return;
      setErrorMsg(err instanceof Error ? err.message : 'Syntax analysis failed.');
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setIsAnalyzing(false);
    }
  };

  const toggleMatch = (id: string) => {
    setSelectedMatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllMatches = () => {
    if (!analysis) return;
    const all = new Set<string>();
    for (const f of analysis.files) {
      for (const m of f.matches) all.add(m.id);
    }
    setSelectedMatchIds(all);
  };

  const selectNoMatches = () => {
    setSelectedMatchIds(new Set());
  };

  const handleApply = async () => {
    if (!analysis || analysis.query.operation === 'structural-search') return;
    setIsApplying(true);
    setErrorMsg(null);
    try {
      const res = await applySyntaxRewriteBatch({
        projectId: analysis.projectId,
        activeProjectId: activeProjectRef.current,
        analysis,
        selectedMatchIds,
        currentFiles: files,
        applyFiles: onApplyUpdates,
      });
      if (!res.ok) {
        const detail =
          res.skippedFiles.length > 0
            ? ` ${res.skippedFiles.map((s) => `${s.path}: ${s.reason}`).join('; ')}`
            : '';
        setErrorMsg(`${res.error || 'Could not apply rewrite.'}${detail}`);
        return;
      }
      toast.success(
        `Applied ${res.appliedEditCount} edit(s) across ${res.appliedFiles.length} file(s). Recover via "${res.preRewriteCheckpointName}" in Time Machine.`,
        { duration: 5000 },
      );
      if (res.skippedFiles.length > 0) {
        toast(`Skipped ${res.skippedFiles.length} file(s): check stale/conflict status.`);
      }
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to apply rewrite.');
    } finally {
      setIsApplying(false);
    }
  };

  const isSearchOnly = operation === 'structural-search';
  const totalSelected = selectedMatchIds.size;

  const content = (
    <div
      className="fixed inset-0 z-[99999] flex items-center justify-center p-3 sm:p-4 bg-black/60 backdrop-blur-xs select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Find and Rewrite by Syntax"
      data-testid="syntax-rewrite-modal"
    >
      <div className="w-full max-w-6xl h-[88vh] flex flex-col rounded-[6px] shadow-[var(--vscode-shadow-dialog)] border border-stroke-subtle bg-surface-raised overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-stroke-subtle bg-surface-base">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-1.5 rounded-[4px] bg-accent-subtle shrink-0">
              <Code2 className="w-4 h-4 text-accent" aria-hidden />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-semibold text-content-primary truncate">
                Find & Rewrite by Syntax (AST)
              </h2>
              <p className="text-[11px] text-content-muted truncate">
                TypeScript AST parser for JS, TS, JSX, TSX. Structural rewrite only (not cross-file type-checked symbol rename).
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              abortRef.current?.abort();
              onClose();
            }}
            disabled={isApplying}
            aria-label="Close Syntax Rewrite"
            className="p-1.5 rounded-[4px] hover:bg-surface-hover text-content-muted hover:text-content-primary disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Query Controls */}
        <form
          onSubmit={(e) => void handleAnalyze(e)}
          className="px-4 py-3 border-b border-stroke-subtle bg-surface-canvas space-y-2.5 text-xs"
        >
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <VscSelect
              value={operation}
              onChange={(val) => {
                setOperation(val as SyntaxRewriteOperation);
                setAnalysis(null);
              }}
              ariaLabel="Syntax operation"
              testId="sr-operation-select"
              options={OP_OPTIONS}
            />
            {isSearchOnly ? (
              <VscSelect
                value={searchKind}
                onChange={(val) => setSearchKind(val as StructuralSearchKind)}
                ariaLabel="AST node kind"
                testId="sr-search-kind-select"
                options={SEARCH_KIND_OPTIONS}
              />
            ) : (
              <input
                type="text"
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
                placeholder="Replacement name/path"
                data-testid="sr-replacement-input"
                className="px-2.5 py-1.5 rounded-[4px] border border-stroke-subtle bg-[var(--vscode-input-background)] text-content-primary outline-none focus:border-accent"
              />
            )}
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                operation === 'jsx-attribute-rename'
                  ? 'JSX prop (e.g. class)'
                  : operation === 'import-specifier-rename'
                    ? 'Module path or specifier'
                    : 'Identifier / target'
              }
              data-testid="sr-search-input"
              className="px-2.5 py-1.5 rounded-[4px] border border-stroke-subtle bg-[var(--vscode-input-background)] text-content-primary outline-none focus:border-accent"
            />
            <VscSelect
              value={scope}
              onChange={(val) => setScope(val as SyntaxRewriteScope)}
              ariaLabel="Analysis scope"
              testId="sr-scope-select"
              options={SCOPE_OPTIONS}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3">
              {operation === 'jsx-attribute-rename' && (
                <input
                  type="text"
                  value={jsxTagFilter}
                  onChange={(e) => setJsxTagFilter(e.target.value)}
                  placeholder="Optional tag filter (e.g. Button)"
                  data-testid="sr-tag-filter-input"
                  className="w-48 px-2 py-1 rounded-[4px] border border-stroke-subtle bg-[var(--vscode-input-background)] text-[11px] text-content-primary outline-none focus:border-accent"
                />
              )}
              {operation === 'identifier-rewrite' && (
                <label className="flex items-center gap-1.5 text-[11px] text-content-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeMemberAccess}
                    onChange={(e) => setIncludeMemberAccess(e.target.checked)}
                  />
                  Include member property names (obj.name)
                </label>
              )}
              {scope === 'folder' && (
                <input
                  type="text"
                  value={folderPath}
                  onChange={(e) => setFolderPath(e.target.value)}
                  placeholder="Folder path (e.g. src/components)"
                  data-testid="sr-folder-input"
                  className="w-52 px-2 py-1 rounded-[4px] border border-stroke-subtle bg-[var(--vscode-input-background)] text-[11px] text-content-primary outline-none focus:border-accent"
                />
              )}
            </div>

            <div className="flex items-center gap-2">
              {isAnalyzing && (
                <VscButton
                  variant="ghost"
                  size="sm"
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  data-testid="sr-cancel-analyze"
                >
                  Cancel
                </VscButton>
              )}
              <VscButton
                variant="primary"
                size="sm"
                type="submit"
                disabled={isAnalyzing || isApplying}
                data-testid="sr-analyze-btn"
                icon={isAnalyzing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
              >
                {isAnalyzing ? 'Analyzing...' : 'Analyze'}
              </VscButton>
            </div>
          </div>
        </form>

        {errorMsg && (
          <div
            className="mx-4 mt-2 p-2.5 rounded-[4px] border border-danger/40 bg-danger/10 text-xs text-danger flex items-center gap-2"
            role="alert"
            data-testid="sr-error-banner"
          >
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Main Split Body */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row">
          {/* Matches List */}
          <div className="w-full md:w-80 shrink-0 border-b md:border-b-0 md:border-r border-stroke-subtle flex flex-col min-h-0 bg-surface-base">
            <div className="px-3 py-2 border-b border-stroke-subtle flex items-center justify-between text-[11px] text-content-secondary">
              <span data-testid="sr-match-summary">
                {analysis
                  ? `${analysis.totalMatches} match(es) in ${analysis.files.length} file(s)`
                  : 'Run Analyze to inspect AST nodes'}
              </span>
              {analysis && !isSearchOnly && analysis.totalMatches > 0 && (
                <div className="flex items-center gap-2">
                  <button type="button" onClick={selectAllMatches} className="text-accent hover:underline cursor-pointer">
                    All
                  </button>
                  <button type="button" onClick={selectNoMatches} className="text-content-muted hover:underline cursor-pointer">
                    None
                  </button>
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-stroke-subtle/60" data-testid="sr-matches-list">
              {!analysis ? (
                <div className="p-6 text-center text-xs text-content-muted">
                  Comments and unrelated string literals are ignored for syntax node matches.
                </div>
              ) : analysis.files.length === 0 ? (
                <div className="p-6 text-center text-xs text-content-muted" data-testid="sr-empty-matches">
                  No matching syntax nodes found.
                </div>
              ) : (
                analysis.files.map((fileEntry) => (
                  <div key={fileEntry.path} className="text-xs">
                    <button
                      type="button"
                      onClick={() => setPreviewPath(fileEntry.path)}
                      className={`w-full px-3 py-1.5 text-left font-mono text-[11px] flex items-center justify-between gap-2 cursor-pointer ${
                        previewFileEntry?.path === fileEntry.path
                          ? 'bg-accent-subtle text-content-primary'
                          : 'bg-surface-canvas text-content-secondary hover:bg-surface-hover'
                      }`}
                    >
                      <span className="truncate">{fileEntry.path}</span>
                      <VscBadge tone="neutral">{fileEntry.matches.length}</VscBadge>
                    </button>
                    {fileEntry.matches.map((m) => (
                      <div
                        key={m.id}
                        data-testid="sr-match-row"
                        className="px-3 py-1.5 flex items-start gap-2 hover:bg-surface-hover/50 text-[11px]"
                      >
                        {!isSearchOnly && (
                          <input
                            type="checkbox"
                            checked={selectedMatchIds.has(m.id)}
                            onChange={() => toggleMatch(m.id)}
                            aria-label={`Select match at ${m.path}:${m.line}:${m.column}`}
                            className="mt-0.5"
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => setPreviewPath(m.path)}
                          className="min-w-0 flex-1 text-left cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-1 text-[10px] text-content-muted">
                            <span className="font-mono">
                              L{m.line}:C{m.column}
                            </span>
                            <span>{m.nodeKind}</span>
                          </div>
                          <p className="font-mono text-[10px] text-content-primary truncate mt-0.5">
                            {m.snippet}
                          </p>
                        </button>
                      </div>
                    ))}
                  </div>
                ))
              )}

              {analysis && analysis.skipped.length > 0 && (
                <div className="p-2.5 bg-surface-canvas">
                  <button
                    type="button"
                    onClick={() => setShowSkipped((v) => !v)}
                    className="w-full text-left text-[11px] text-warning flex items-center justify-between cursor-pointer"
                    data-testid="sr-skipped-toggle"
                  >
                    <span>Skipped / Unsupported ({analysis.skipped.length})</span>
                    <span>{showSkipped ? 'Hide' : 'Show'}</span>
                  </button>
                  {showSkipped && (
                    <div className="mt-2 space-y-1 text-[10px] text-content-muted">
                      {analysis.skipped.map((s) => (
                        <div key={`${s.path}:${s.reason}`} className="border-t border-stroke-subtle/40 pt-1">
                          <span className="font-mono text-content-secondary">{s.path}</span>: {s.message}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Diff Preview Pane */}
          <div className="flex-1 min-w-0 min-h-0 flex flex-col bg-surface-canvas">
            <div className="px-3 py-1.5 border-b border-stroke-subtle flex items-center justify-between text-[11px] text-content-muted">
              <span className="truncate font-mono">
                {previewFileEntry ? `Preview: ${previewFileEntry.path}` : 'No file selected'}
              </span>
              <VscButton
                variant="ghost"
                size="xs"
                onClick={() => setDiffMode((m) => (m === 'side-by-side' ? 'inline' : 'side-by-side'))}
              >
                {diffMode === 'side-by-side' ? 'Inline' : 'Side-by-side'}
              </VscButton>
            </div>
            {previewError && (
              <div className="px-3 py-1.5 text-[11px] text-danger bg-danger/10 border-b border-stroke-subtle">
                {previewError}
              </div>
            )}
            <div className="flex-1 min-h-[200px]">
              {previewFileEntry ? (
                <LocalDiffEditor
                  height="100%"
                  width="100%"
                  keepCurrentOriginalModel
                  keepCurrentModifiedModel
                  original={previewFileEntry.originalContent}
                  modified={previewModified}
                  language={previewFileEntry.language === 'tsx' || previewFileEntry.language === 'typescript' ? 'typescript' : 'javascript'}
                  theme={isDark ? 'vs-dark' : 'light'}
                  onMount={(editor) => {
                    diffEditorRef.current = editor as unknown as typeof diffEditorRef.current;
                  }}
                  options={{
                    readOnly: true,
                    renderSideBySide: diffMode === 'side-by-side',
                    minimap: { enabled: false },
                    scrollBeyondLastLine: false,
                    automaticLayout: true,
                  }}
                />
              ) : (
                <div className="h-full flex items-center justify-center text-xs text-content-muted">
                  Select a matched file to preview AST changes.
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-stroke-subtle bg-surface-base flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="flex items-center gap-1.5 text-content-secondary">
            <Shield className="w-3.5 h-3.5 text-accent shrink-0" aria-hidden />
            <span>
              Pre-rewrite checkpoint created automatically before applying. Multi-file recovery uses Project Time Machine.
            </span>
          </span>
          <div className="flex items-center gap-2">
            <VscButton
              variant="secondary"
              size="sm"
              disabled={isApplying}
              onClick={onClose}
            >
              Close
            </VscButton>
            {!isSearchOnly && (
              <VscButton
                variant="primary"
                size="sm"
                disabled={!analysis || totalSelected === 0 || isApplying || Boolean(previewError)}
                onClick={() => void handleApply()}
                data-testid="sr-apply-btn"
                icon={isApplying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              >
                {isApplying ? 'Applying...' : `Apply ${totalSelected} Edit(s)`}
              </VscButton>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};

export default SyntaxRewriteModal;
