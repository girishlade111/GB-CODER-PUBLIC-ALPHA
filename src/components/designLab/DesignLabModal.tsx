import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Accessibility,
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Component,
  GitCompare,
  Globe,
  Info,
  Plus,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { isGuestProjectId } from '../../services/guest/guestIdentity';
import type { ProjectFile } from '../../types/files';
import { VscBadge, VscButton, VscSelect } from '../ui/vscPrimitives';
import {
  DESIGN_BRIDGE_CHANNEL,
  DESIGN_BRIDGE_VERSION,
  type A11yWalkthroughReport,
  type FocusableElementInfo,
  type OverflowFinding,
} from '../../services/designLab/previewDesignBridge';
import {
  addA11yObservation,
  deleteA11yObservation,
  deleteComponentVariant,
  discoverProjectComponents,
  duplicateComponentVariant,
  getDesignLabState,
  hydrateDesignLabProject,
  renameComponentVariant,
  saveComponentVariant,
  saveLocalizationConfig,
  subscribeDesignLab,
  type ProjectDesignLabState,
} from '../../services/designLab/designLabStore';
import { diffDesignTokens, type TokenDiffKind, type TokenDiffResult } from '../../services/designLab/tokenDiff';

export type DesignLabTab = 'i18n' | 'a11y' | 'components' | 'tokens';

export interface DesignLabModalProps {
  isOpen: boolean;
  initialTab?: DesignLabTab;
  projectId: string;
  projectName: string;
  projectFiles: ProjectFile[];
  previewIframeRef: React.RefObject<HTMLIFrameElement | null>;
  onClose: () => void;
  onRestoreFocus?: () => void;
}

const TABS: Array<{ id: DesignLabTab; label: string; issue: string }> = [
  { id: 'i18n', label: 'i18n Stress', issue: '#74' },
  { id: 'a11y', label: 'A11y Walkthrough', issue: '#73' },
  { id: 'components', label: 'Component States', issue: '#70' },
  { id: 'tokens', label: 'Token Diff', issue: '#75' },
];

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(raw: string): string {
  return escapeHtml(raw).replace(/'/g, '&#39;');
}

function isValidColorSwatch(raw: string | undefined): boolean {
  if (!raw) return false;
  const s = raw.trim();
  return /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s) || /^rgba?\([\d\s.,%]+\)$/i.test(s) || /^hsla?\([\d\s.,%deg]+\)$/i.test(s);
}

function downloadJsonFile(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const DesignLabModal: React.FC<DesignLabModalProps> = ({
  isOpen,
  initialTab = 'i18n',
  projectId,
  projectName,
  projectFiles,
  previewIframeRef,
  onClose,
  onRestoreFocus,
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const runIdCounterRef = useRef(0);
  const activeRunIdRef = useRef('');
  const tokenImportRoleRef = useRef<'before' | 'after'>('before');
  const tokenFileInputRef = useRef<HTMLInputElement | null>(null);

  const isGuest = isGuestProjectId(projectId);
  const [activeTab, setActiveTab] = useState<DesignLabTab>(initialTab);
  const [labState, setLabState] = useState<ProjectDesignLabState>(() => getDesignLabState(projectId));
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // #74 Localization state
  const [expansionPct, setExpansionPct] = useState(labState.localization.expansionPercent);
  const [pseudoLocalize, setPseudoLocalize] = useState(labState.localization.pseudoLocalize);
  const [rtlMode, setRtlMode] = useState(labState.localization.rtl);
  const [longWordStress, setLongWordStress] = useState(Boolean(labState.localization.longWordStress));
  const [multilineStress, setMultilineStress] = useState(Boolean(labState.localization.multilineStress));
  const [i18nActiveDir, setI18nActiveDir] = useState<'ltr' | 'rtl'>('ltr');
  const [i18nTransformedCount, setI18nTransformedCount] = useState(0);
  const [overflowFindings, setOverflowFindings] = useState<OverflowFinding[]>([]);

  // #73 A11y Walkthrough state
  const [a11yReport, setA11yReport] = useState<A11yWalkthroughReport | null>(null);
  const [prevA11yReport, setPrevA11yReport] = useState<A11yWalkthroughReport | null>(null);
  const [selectedA11yIdx, setSelectedA11yIdx] = useState<number>(-1);
  const [manualNoteInput, setManualNoteInput] = useState('');

  // #70 Component States
  const discoveredComponents = useMemo(() => discoverProjectComponents(projectFiles), [projectFiles]);
  const [selectedCompId, setSelectedCompId] = useState<string>('');
  const selectedComp = useMemo(
    () => discoveredComponents.find((c) => c.id === selectedCompId) ?? discoveredComponents[0] ?? null,
    [discoveredComponents, selectedCompId],
  );
  const [propValues, setPropValues] = useState<Record<string, string>>({});
  const [newVariantName, setNewVariantName] = useState('');
  const [newPropName, setNewPropName] = useState('');
  const [newPropValue, setNewPropValue] = useState('');
  const [compViewport, setCompViewport] = useState<'100%' | '375px' | '768px' | '1280px'>('100%');
  const [compCompareVariantId, setCompCompareVariantId] = useState<string>('');
  const [renamingVariantId, setRenamingVariantId] = useState<string | null>(null);
  const [renamingVariantText, setRenamingVariantText] = useState('');

  // #75 Design Token Diff
  const jsonFiles = useMemo(() => projectFiles.filter((f) => /\.json$/i.test(f.path)), [projectFiles]);
  const [beforeTokenPath, setBeforeTokenPath] = useState('');
  const [afterTokenPath, setAfterTokenPath] = useState('');
  const [importedBeforeJson, setImportedBeforeJson] = useState<string | null>(null);
  const [importedAfterJson, setImportedAfterJson] = useState<string | null>(null);
  const [tokenDiffResult, setTokenDiffResult] = useState<TokenDiffResult | null>(null);
  const [tokenGroupFilter, setTokenGroupFilter] = useState('all');
  const [tokenKindFilter, setTokenKindFilter] = useState<'all' | TokenDiffKind | 'alias-issues'>('all');
  const [tokenSearch, setTokenSearch] = useState('');

  useEffect(() => {
    if (isOpen && initialTab) setActiveTab(initialTab);
  }, [isOpen, initialTab]);

  useEffect(() => {
    let mounted = true;
    const init = getDesignLabState(projectId);
    setLabState({ ...init });
    setExpansionPct(init.localization.expansionPercent);
    setPseudoLocalize(init.localization.pseudoLocalize);
    setRtlMode(init.localization.rtl);
    setLongWordStress(Boolean(init.localization.longWordStress));
    setMultilineStress(Boolean(init.localization.multilineStress));
    void hydrateDesignLabProject(projectId).then((st) => {
      if (!mounted) return;
      setLabState({ ...st });
      setExpansionPct(st.localization.expansionPercent);
      setPseudoLocalize(st.localization.pseudoLocalize);
      setRtlMode(st.localization.rtl);
      setLongWordStress(Boolean(st.localization.longWordStress));
      setMultilineStress(Boolean(st.localization.multilineStress));
    });
    const unsub = subscribeDesignLab(() => {
      if (mounted) setLabState({ ...getDesignLabState(projectId) });
    });
    return () => {
      mounted = false;
      unsub();
    };
  }, [projectId]);

  useEffect(() => {
    if (selectedComp) {
      const defaults: Record<string, string> = {};
      for (const p of selectedComp.props) defaults[p.name] = p.defaultValue;
      setPropValues(defaults);
    } else {
      setPropValues({});
    }
  }, [selectedComp?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (jsonFiles.length >= 1 && !beforeTokenPath) setBeforeTokenPath(jsonFiles[0].path);
    if (jsonFiles.length >= 2 && !afterTokenPath) setAfterTokenPath(jsonFiles[1].path);
  }, [jsonFiles, beforeTokenPath, afterTokenPath]);

  // Clear highlight & focus management
  const postToPreview = useCallback(
    (payload: Record<string, unknown>) => {
      const win = previewIframeRef.current?.contentWindow;
      if (!win) {
        setErrorMsg('Live static preview iframe is not currently mounted.');
        return false;
      }
      win.postMessage(
        {
          channel: DESIGN_BRIDGE_CHANNEL,
          version: DESIGN_BRIDGE_VERSION,
          projectId,
          ...payload,
        },
        '*',
      );
      return true;
    },
    [previewIframeRef, projectId],
  );

  useEffect(() => {
    if (!isOpen) return;
    const prev = document.activeElement;
    lastFocusedRef.current =
      prev instanceof HTMLElement && prev !== document.body && prev !== document.documentElement
        ? prev
        : null;
    const timer = window.setTimeout(() => closeBtnRef.current?.focus(), 10);
    const iframeNode = previewIframeRef.current;
    return () => {
      window.clearTimeout(timer);
      const win = iframeNode?.contentWindow;
      if (win) {
        win.postMessage(
          {
            channel: DESIGN_BRIDGE_CHANNEL,
            version: DESIGN_BRIDGE_VERSION,
            projectId,
            runId: 'cleanup',
            type: 'a11y-clear',
          },
          '*',
        );
      }
      const target = lastFocusedRef.current;
      if (target && target.isConnected) {
        window.requestAnimationFrame(() => target.focus());
      } else if (onRestoreFocus) {
        window.requestAnimationFrame(() => onRestoreFocus());
      }
    };
  }, [isOpen, onRestoreFocus, previewIframeRef, projectId]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [isOpen, onClose]);

  // Strict message listener for authorized preview responses
  useEffect(() => {
    if (!isOpen) return;
    const onMsg = (ev: MessageEvent) => {
      const win = previewIframeRef.current?.contentWindow;
      if (!win || ev.source !== win || ev.origin !== 'null') return;
      const d = ev.data as Record<string, unknown> | null;
      if (!d || d.channel !== DESIGN_BRIDGE_CHANNEL || d.version !== DESIGN_BRIDGE_VERSION) return;
      if (d.projectId !== projectId || d.runId !== activeRunIdRef.current) return;

      if (d.type === 'i18n-result') {
        setI18nActiveDir(d.dir === 'rtl' ? 'rtl' : 'ltr');
        setI18nTransformedCount(Number(d.transformedCount) || 0);
        setOverflowFindings(Array.isArray(d.findings) ? (d.findings as OverflowFinding[]) : []);
        setStatusMsg(`Applied localization stress (${Number(d.transformedCount) || 0} text nodes, dir=${String(d.dir)}). Source files untouched.`);
      } else if (d.type === 'i18n-reset-done') {
        setI18nActiveDir(d.dir === 'rtl' ? 'rtl' : 'ltr');
        setI18nTransformedCount(0);
        setOverflowFindings([]);
        setStatusMsg('Localization stress reset; original preview text and direction restored.');
      } else if (d.type === 'a11y-result') {
        const rep: A11yWalkthroughReport = {
          runId: String(d.runId),
          elements: Array.isArray(d.elements) ? (d.elements as FocusableElementInfo[]) : [],
          missingLabelCount: Number(d.missingLabelCount) || 0,
          positiveTabIndexCount: Number(d.positiveTabIndexCount) || 0,
          missingAltCount: Number(d.missingAltCount) || 0,
          headingSkipCount: Number(d.headingSkipCount) || 0,
          lowContrastCount: Number(d.lowContrastCount) || 0,
          findings: Array.isArray(d.findings) ? (d.findings as A11yWalkthroughReport['findings']) : [],
          disclaimer: String(d.disclaimer ?? ''),
        };
        setA11yReport((prev) => {
          if (prev) setPrevA11yReport(prev);
          return rep;
        });
        setSelectedA11yIdx(rep.elements.length > 0 ? 0 : -1);
        setStatusMsg(
          `Inspected ${rep.elements.length} focusable element(s) (${rep.missingLabelCount} missing label(s), ${rep.missingAltCount ?? 0} missing alt, ${rep.headingSkipCount ?? 0} heading skip(s), ${rep.lowContrastCount ?? 0} low-contrast warning(s)).`,
        );
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [isOpen, previewIframeRef, projectId]);

  const makeRunId = (prefix: string) => {
    const id = `${prefix}-${Date.now()}-${++runIdCounterRef.current}`;
    activeRunIdRef.current = id;
    return id;
  };

  const handleApplyI18n = () => {
    setErrorMsg(null);
    saveLocalizationConfig(projectId, {
      enabled: true,
      expansionPercent: expansionPct,
      pseudoLocalize,
      rtl: rtlMode,
      longWordStress,
      multilineStress,
    });
    postToPreview({
      runId: makeRunId('i18n'),
      type: 'i18n-apply',
      expansionPercent: expansionPct,
      pseudoLocalize,
      rtl: rtlMode,
      longWordStress,
      multilineStress,
    });
  };

  const handleResetI18n = () => {
    setErrorMsg(null);
    saveLocalizationConfig(projectId, { enabled: false, rtl: false, longWordStress: false, multilineStress: false });
    setRtlMode(false);
    setLongWordStress(false);
    setMultilineStress(false);
    postToPreview({
      runId: makeRunId('i18n-rst'),
      type: 'i18n-reset',
    });
  };

  const handleRunA11y = () => {
    setErrorMsg(null);
    postToPreview({
      runId: makeRunId('a11y'),
      type: 'a11y-walkthrough',
    });
  };

  const focusA11yElement = (idx: number) => {
    setSelectedA11yIdx(idx);
    postToPreview({
      runId: activeRunIdRef.current || 'a11y-hl',
      type: 'a11y-highlight',
      index: idx,
    });
  };

  // #70 Build live isolated srcDoc for selected real component
  const buildComponentSrcDoc = useCallback(
    (values: Record<string, string>) => {
      if (!selectedComp || selectedComp.kind === 'unsupported-framework') return null;
      const css = projectFiles
        .filter((f) => /\.css$/i.test(f.path))
        .map((f) => f.content ?? '')
        .join('\n');

      if (selectedComp.kind === 'web-component' && selectedComp.tagName) {
        const jsFile = projectFiles.find((f) => f.path === selectedComp.filePath);
        const safeJs = (jsFile?.content ?? '').replace(/<\/script/gi, '<\\/script');
        const attrs = Object.entries(values)
          .filter(([k]) => /^[a-zA-Z0-9_-]+$/.test(k))
          .map(([k, v]) => `${k}="${escapeAttr(v)}"`)
          .join(' ');
        return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;padding:24px;font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a}${css}</style></head><body><${selectedComp.tagName} ${attrs}></${selectedComp.tagName}><script>${safeJs}</script></body></html>`;
      }

      const htmlFile = projectFiles.find((f) => f.path === selectedComp.filePath);
      let markup = htmlFile?.content ?? '';
      for (const [k, v] of Object.entries(values)) {
        const re = new RegExp(`\\{\\{\\s*${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\}\\}`, 'g');
        markup = markup.replace(re, escapeHtml(v));
      }
      return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;padding:24px;font-family:system-ui,sans-serif;background:#f8fafc;color:#0f172a}${css}</style></head><body>${markup}</body></html>`;
    },
    [selectedComp, projectFiles],
  );

  const componentSrcDoc = useMemo(() => buildComponentSrcDoc(propValues), [buildComponentSrcDoc, propValues]);

  const componentVariants = useMemo(
    () => (selectedComp ? labState.variants.filter((v) => v.componentId === selectedComp.id) : []),
    [labState.variants, selectedComp],
  );

  const compareVariant = useMemo(
    () => componentVariants.find((v) => v.id === compCompareVariantId) ?? null,
    [componentVariants, compCompareVariantId],
  );
  const compareVariantSrcDoc = useMemo(
    () => (compareVariant ? buildComponentSrcDoc(compareVariant.propsValues) : null),
    [compareVariant, buildComponentSrcDoc],
  );

  // #75 Token Diff runner
  const handleRunTokenDiff = () => {
    setErrorMsg(null);
    const beforeRaw =
      importedBeforeJson ??
      projectFiles.find((f) => f.path === beforeTokenPath)?.content ??
      '';
    const afterRaw =
      importedAfterJson ??
      projectFiles.find((f) => f.path === afterTokenPath)?.content ??
      '';
    if (!beforeRaw || !afterRaw) {
      setErrorMsg('Select or import two JSON design token files before comparing.');
      return;
    }
    const res = diffDesignTokens(beforeRaw, afterRaw);
    setTokenDiffResult(res);
    setTokenGroupFilter('all');
    if (!res.ok) {
      setErrorMsg(res.error ?? 'Failed to compare design tokens.');
    } else {
      setStatusMsg(
        `Compared tokens: ${res.summary.added} added, ${res.summary.removed} removed, ${res.summary.changed} changed, ${res.summary.unresolvedAliases} unresolved alias(es), ${res.summary.circularAliases} cycle(s).`,
      );
    }
  };

  const filteredTokenEntries = useMemo(() => {
    if (!tokenDiffResult?.ok) return [];
    const q = tokenSearch.trim().toLowerCase();
    return tokenDiffResult.entries.filter((e) => {
      if (tokenGroupFilter !== 'all' && e.group !== tokenGroupFilter) return false;
      if (tokenKindFilter === 'alias-issues' && e.aliasIssues.length === 0) return false;
      if (tokenKindFilter !== 'all' && tokenKindFilter !== 'alias-issues' && e.kind !== tokenKindFilter) return false;
      if (q) {
        return (
          e.path.toLowerCase().includes(q) ||
          (e.beforeValue ?? '').toLowerCase().includes(q) ||
          (e.afterValue ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [tokenDiffResult, tokenGroupFilter, tokenKindFilter, tokenSearch]);

  if (!isOpen) return null;

  const selectedEl =
    a11yReport && selectedA11yIdx >= 0 && selectedA11yIdx < a11yReport.elements.length
      ? a11yReport.elements[selectedA11yIdx]
      : null;

  const jsonFileOptions = jsonFiles.map((f) => ({ value: f.path, label: f.path }));

  return (
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/60 p-2 sm:p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <input
        ref={tokenFileInputRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        data-testid="des-token-import-input"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          const text = await file.text();
          if (tokenImportRoleRef.current === 'before') setImportedBeforeJson(text);
          else setImportedAfterJson(text);
          setStatusMsg(`Loaded ${tokenImportRoleRef.current} token file: ${file.name}`);
        }}
      />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="design-lab-modal"
        className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-lg border border-stroke-strong bg-surface-raised text-content-primary shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-stroke-subtle px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Globe className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <h2 id={titleId} className="text-sm font-semibold sm:text-base">
                Preview &amp; Design Lab
              </h2>
              <VscBadge tone={isGuest ? 'warning' : 'accent'}>
                {isGuest ? 'GUEST MEMORY ONLY' : 'LOCAL INDEXEDDB'}
              </VscBadge>
            </div>
            <p className="mt-0.5 text-xs text-content-secondary">
              {isGuest ? 'Guest Session' : 'Project'}: {projectName} | Reversible localization stress, accessibility walkthrough, component states, and token diff.
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close Preview and Design Lab dialog"
            data-testid="des-close-btn"
            className="rounded p-1 text-content-secondary hover:bg-surface-overlay hover:text-content-primary focus:outline-none focus:ring-2 focus:ring-accent"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Tabs */}
        <div role="tablist" aria-label="Preview and Design Lab tools" className="flex shrink-0 gap-1 overflow-x-auto border-b border-stroke-subtle bg-surface-base px-3 py-1.5">
          {TABS.map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`des-tab-${t.id}`}
                onClick={() => {
                  setActiveTab(t.id);
                  setStatusMsg(null);
                  setErrorMsg(null);
                }}
                className={`flex shrink-0 items-center gap-1.5 rounded border px-2.5 py-1.5 text-xs ${
                  active
                    ? 'border-accent bg-surface-raised font-medium text-content-primary'
                    : 'border-transparent text-content-secondary hover:bg-surface-overlay'
                }`}
              >
                <span>{t.label}</span>
                <span className="font-mono text-[10px] text-content-muted">{t.issue}</span>
              </button>
            );
          })}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-3 text-xs sm:p-4">
          {errorMsg && (
            <div role="alert" data-testid="des-error-alert" className="mb-3 flex items-start gap-2 rounded border border-danger/50 bg-surface-base p-2.5 text-danger">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{errorMsg}</span>
            </div>
          )}
          {statusMsg && (
            <div role="status" data-testid="des-status-alert" className="mb-3 flex items-start gap-2 rounded border border-stroke-subtle bg-surface-base p-2.5 text-content-primary">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
              <span>{statusMsg}</span>
            </div>
          )}

          {/* TAB 1: #74 Localization Stress Test */}
          {activeTab === 'i18n' && (
            <div role="tabpanel" data-testid="des-panel-i18n" className="space-y-3">
              <div className="rounded border border-stroke-subtle bg-surface-base p-3 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Globe className="h-4 w-4 text-accent" aria-hidden="true" />
                    <span className="font-semibold text-content-primary">Reversible Preview Stress Controls</span>
                    <VscBadge tone={i18nActiveDir === 'rtl' ? 'warning' : 'neutral'} testId="des-i18n-dir-badge">
                      dir={i18nActiveDir}
                    </VscBadge>
                  </div>
                  <div className="flex items-center gap-2">
                    <VscButton variant="primary" size="sm" data-testid="des-i18n-apply-btn" onClick={handleApplyI18n}>
                      Apply Stress
                    </VscButton>
                    <VscButton variant="secondary" size="sm" data-testid="des-i18n-reset-btn" onClick={handleResetI18n} icon={<RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />}>
                      Reset Preview
                    </VscButton>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <label className="block">
                    <span className="mb-1 block text-[11px] text-content-secondary">Text Expansion ({expansionPct}%)</span>
                    <input
                      type="range"
                      min={0}
                      max={200}
                      step={5}
                      value={expansionPct}
                      onChange={(e) => setExpansionPct(Number(e.target.value))}
                      data-testid="des-i18n-expansion"
                      className="w-full"
                    />
                  </label>
                  <label className="flex items-center gap-2 text-content-primary">
                    <input type="checkbox" checked={pseudoLocalize} onChange={(e) => setPseudoLocalize(e.target.checked)} data-testid="des-i18n-pseudo" />
                    <span>Pseudo-localize text</span>
                  </label>
                  <label className="flex items-center gap-2 text-content-primary">
                    <input type="checkbox" checked={rtlMode} onChange={(e) => setRtlMode(e.target.checked)} data-testid="des-i18n-rtl" />
                    <span>Right-to-Left (RTL) layout</span>
                  </label>
                  <label className="flex items-center gap-2 text-content-primary">
                    <input type="checkbox" checked={longWordStress} onChange={(e) => setLongWordStress(e.target.checked)} data-testid="des-i18n-longword" />
                    <span>Long-word wrap stress</span>
                  </label>
                  <label className="flex items-center gap-2 text-content-primary">
                    <input type="checkbox" checked={multilineStress} onChange={(e) => setMultilineStress(e.target.checked)} data-testid="des-i18n-multiline" />
                    <span>Multiline expansion stress</span>
                  </label>
                </div>
                <p className="text-[11px] text-content-muted">
                  Simulated expansion/pseudo-localization only (not real translation). Transformed text nodes: {i18nTransformedCount}. Never modifies scripts, styles, code samples, form values, or project source files.
                </p>
              </div>

              <div className="rounded border border-stroke-subtle bg-surface-base p-3" data-testid="des-i18n-findings">
                <div className="mb-2 flex items-center justify-between text-[11px] font-medium text-content-secondary">
                  <span>Measured Clipping &amp; Overflow Findings ({overflowFindings.length})</span>
                  <span>classification: measured</span>
                </div>
                {overflowFindings.length === 0 ? (
                  <p className="text-content-muted">No clipping/overflow detected yet. Increase expansion % and click Apply Stress.</p>
                ) : (
                  <ul className="divide-y divide-stroke-subtle font-mono text-[11px]">
                    {overflowFindings.map((f, i) => (
                      <li key={i} className="flex flex-wrap items-center justify-between gap-2 py-1.5" data-testid="des-i18n-finding-row">
                        <div className="min-w-0">
                          <span className="font-semibold text-danger">{f.kind}</span>{' '}
                          <span className="text-content-primary">{f.selector}</span>{' '}
                          <span className="text-content-muted">({f.scrollWidth}px / {f.clientWidth}px)</span>
                          <div className="truncate text-content-secondary">{f.textPreview}</div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <VscButton
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              postToPreview({
                                runId: activeRunIdRef.current || 'i18n-hl',
                                type: 'i18n-highlight',
                                selector: f.selector,
                              })
                            }
                          >
                            Highlight
                          </VscButton>
                          <VscBadge tone="warning">{f.classification}</VscBadge>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: #73 Accessibility Walkthrough */}
          {activeTab === 'a11y' && (
            <div role="tabpanel" data-testid="des-panel-a11y" className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-stroke-subtle bg-surface-base p-2.5">
                <div className="flex items-center gap-2 text-[11px] text-content-secondary">
                  <Accessibility className="h-4 w-4 text-accent" aria-hidden="true" />
                  <span>Inspects authorized preview focusable controls (never reads input values).</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <VscButton variant="primary" size="sm" data-testid="des-a11y-run-btn" onClick={handleRunA11y}>
                    Run Walkthrough
                  </VscButton>
                  <VscButton
                    variant="secondary"
                    size="sm"
                    disabled={!a11yReport || a11yReport.elements.length === 0}
                    onClick={() => focusA11yElement(Math.max(0, selectedA11yIdx - 1))}
                    data-testid="des-a11y-prev-btn"
                    icon={<ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    Prev
                  </VscButton>
                  <VscButton
                    variant="secondary"
                    size="sm"
                    disabled={!a11yReport || a11yReport.elements.length === 0}
                    onClick={() =>
                      focusA11yElement(Math.min((a11yReport?.elements.length ?? 1) - 1, selectedA11yIdx + 1))
                    }
                    data-testid="des-a11y-next-btn"
                    icon={<ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />}
                  >
                    Next
                  </VscButton>
                  <VscButton
                    variant="secondary"
                    size="sm"
                    disabled={!a11yReport}
                    data-testid="des-a11y-export-btn"
                    onClick={() => {
                      if (!a11yReport) return;
                      downloadJsonFile(`a11y-report-${projectId.slice(0, 12)}.json`, {
                        exportedAt: new Date().toISOString(),
                        projectName,
                        automatedReport: a11yReport,
                        manualObservations: labState.observations,
                      });
                    }}
                  >
                    Export JSON
                  </VscButton>
                </div>
              </div>

              {a11yReport && (
                <div className="space-y-2">
                  <div className="flex items-start gap-2 rounded border border-stroke-subtle bg-surface-base p-2 text-[11px] text-content-secondary">
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                    <span>{a11yReport.disclaimer}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <VscBadge tone={a11yReport.missingLabelCount > 0 ? 'danger' : 'success'}>
                      Missing Labels: {a11yReport.missingLabelCount}
                    </VscBadge>
                    <VscBadge tone={(a11yReport.missingAltCount ?? 0) > 0 ? 'danger' : 'neutral'}>
                      Missing Alt: {a11yReport.missingAltCount ?? 0}
                    </VscBadge>
                    <VscBadge tone={(a11yReport.headingSkipCount ?? 0) > 0 ? 'warning' : 'neutral'}>
                      Heading Skips: {a11yReport.headingSkipCount ?? 0}
                    </VscBadge>
                    <VscBadge tone={(a11yReport.lowContrastCount ?? 0) > 0 ? 'warning' : 'neutral'}>
                      Contrast Warnings: {a11yReport.lowContrastCount ?? 0}
                    </VscBadge>
                    {prevA11yReport && (() => {
                      const prevKeys = new Set((prevA11yReport.findings ?? []).map((f) => `${f.code}:${f.selector}`));
                      const currKeys = new Set((a11yReport.findings ?? []).map((f) => `${f.code}:${f.selector}`));
                      let resolved = 0;
                      prevKeys.forEach((k) => { if (!currKeys.has(k)) resolved += 1; });
                      let added = 0;
                      currKeys.forEach((k) => { if (!prevKeys.has(k)) added += 1; });
                      return (
                        <VscBadge tone={resolved > 0 ? 'success' : 'neutral'} testId="des-a11y-delta-badge">
                          vs Prev Run: {resolved} resolved, {added} new
                        </VscBadge>
                      );
                    })()}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                <div className="rounded border border-stroke-subtle bg-surface-base" data-testid="des-a11y-elements">
                  <div className="flex items-center justify-between border-b border-stroke-subtle px-3 py-2 text-[11px] font-medium text-content-secondary">
                    <span>Automatic Checks: Focusable Elements ({a11yReport?.elements.length ?? 0})</span>
                    {a11yReport && (
                      <VscBadge tone={a11yReport.missingLabelCount > 0 ? 'danger' : 'success'} testId="des-a11y-missing-badge">
                        {a11yReport.missingLabelCount} missing label(s)
                      </VscBadge>
                    )}
                  </div>
                  {!a11yReport ? (
                    <div className="p-4 text-center text-content-muted">Click Run Walkthrough to inspect interactive elements.</div>
                  ) : (
                    <ul className="max-h-64 divide-y divide-stroke-subtle overflow-y-auto">
                      {a11yReport.elements.map((el) => (
                        <li key={el.index}>
                          <button
                            type="button"
                            onClick={() => focusA11yElement(el.index)}
                            data-testid={`des-a11y-item-${el.index}`}
                            className={`w-full px-3 py-2 text-left hover:bg-surface-overlay ${selectedA11yIdx === el.index ? 'bg-surface-raised' : ''}`}
                          >
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-content-muted">#{el.index + 1}</span>
                              <span className="font-mono font-semibold text-content-primary">{el.selector}</span>
                              <VscBadge tone="neutral">{el.role} ({el.roleSource})</VscBadge>
                              <VscBadge tone={el.nameSource === 'missing' ? 'danger' : 'success'}>
                                {el.nameSource === 'missing' ? 'MISSING LABEL' : el.nameSource}
                              </VscBadge>
                            </div>
                            <div className="mt-0.5 text-[11px] text-content-secondary">
                              Name: {el.accessibleName || '(none)'} | tabIndex: {el.tabIndex}
                            </div>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="rounded border border-stroke-subtle bg-surface-base p-3 space-y-2" data-testid="des-a11y-manual">
                  <div className="text-[11px] font-medium text-content-secondary">
                    Manual Observations (separate from automatic checks)
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={manualNoteInput}
                      onChange={(e) => setManualNoteInput(e.target.value)}
                      placeholder={`Note for ${selectedEl?.selector ?? 'document'}...`}
                      data-testid="des-a11y-note-input"
                      className="flex-1 rounded border border-stroke-strong bg-surface-raised px-2 py-1 text-xs text-content-primary"
                    />
                    <VscButton
                      size="sm"
                      variant="secondary"
                      data-testid="des-a11y-add-note-btn"
                      onClick={() => {
                        const saved = addA11yObservation({
                          projectId,
                          selector: selectedEl?.selector ?? 'document',
                          note: manualNoteInput,
                        });
                        if (saved) setManualNoteInput('');
                      }}
                    >
                      Save Note
                    </VscButton>
                  </div>
                  {labState.observations.length === 0 ? (
                    <p className="text-content-muted">No manual observations recorded yet.</p>
                  ) : (
                    <ul className="divide-y divide-stroke-subtle text-[11px]">
                      {labState.observations.map((o) => (
                        <li key={o.id} className="flex items-start justify-between gap-2 py-1.5">
                          <div>
                            <span className="font-mono text-accent">{o.selector}</span>: {o.note}
                          </div>
                          <button type="button" onClick={() => deleteA11yObservation(projectId, o.id)} className="text-content-muted hover:text-danger" aria-label="Delete observation">
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: #70 Component States */}
          {activeTab === 'components' && (
            <div role="tabpanel" data-testid="des-panel-components" className="space-y-3">
              <div className="flex flex-wrap items-end gap-2 rounded border border-stroke-subtle bg-surface-base p-2.5">
                <div className="min-w-[240px] flex-1">
                  <VscSelect
                    label="Project Component (Web Components & components/*.html)"
                    value={selectedComp?.id ?? ''}
                    onChange={setSelectedCompId}
                    ariaLabel="Select project component"
                    testId="des-comp-select"
                    options={
                      discoveredComponents.length > 0
                        ? discoveredComponents.map((c) => ({
                            value: c.id,
                            label: `${c.name} (${c.kind})`,
                          }))
                        : [{ value: '', label: 'No Web Components or components/*.html found' }]
                    }
                  />
                </div>
              </div>

              {!selectedComp ? (
                <div className="rounded border border-stroke-subtle bg-surface-base p-6 text-center text-content-muted">
                  Add a native Web Component (<code>customElements.define(...)</code>) or an HTML component under <code>components/*.html</code> using <code>{`{{prop}}`}</code> placeholders. React/Vue/Svelte SFCs require a WebContainer dev server.
                </div>
              ) : selectedComp.kind === 'unsupported-framework' ? (
                <div className="rounded border border-warning/40 bg-surface-base p-4 text-content-primary">
                  {selectedComp.note}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-[300px_minmax(0,1fr)]">
                  <div className="space-y-3 rounded border border-stroke-subtle bg-surface-base p-3">
                    <div className="flex items-center gap-1.5 font-medium text-content-primary">
                      <Component className="h-4 w-4 text-accent" aria-hidden="true" />
                      <span>Editable Properties</span>
                    </div>
                    <div className="space-y-2">
                      {Object.entries(propValues).map(([k, v]) => (
                        <label key={k} className="block">
                          <span className="mb-0.5 block font-mono text-[11px] text-content-secondary">{k}</span>
                          <input
                            type="text"
                            value={v}
                            onChange={(e) => setPropValues((prev) => ({ ...prev, [k]: e.target.value }))}
                            data-testid={`des-comp-prop-${k}`}
                            className="w-full rounded border border-stroke-strong bg-surface-raised px-2 py-1 font-mono text-xs text-content-primary"
                          />
                        </label>
                      ))}
                      <div className="grid grid-cols-[1fr_1fr_auto] gap-1 pt-1">
                        <input
                          type="text"
                          value={newPropName}
                          onChange={(e) => setNewPropName(e.target.value)}
                          placeholder="prop"
                          className="rounded border border-stroke-strong bg-surface-raised px-1.5 py-1 font-mono text-[11px]"
                        />
                        <input
                          type="text"
                          value={newPropValue}
                          onChange={(e) => setNewPropValue(e.target.value)}
                          placeholder="value"
                          className="rounded border border-stroke-strong bg-surface-raised px-1.5 py-1 font-mono text-[11px]"
                        />
                        <VscButton
                          size="sm"
                          variant="secondary"
                          onClick={() => {
                            if (!newPropName.trim()) return;
                            setPropValues((prev) => ({ ...prev, [newPropName.trim()]: newPropValue }));
                            setNewPropName('');
                            setNewPropValue('');
                          }}
                        >
                          Add
                        </VscButton>
                      </div>
                    </div>

                    <div className="border-t border-stroke-subtle pt-2 space-y-2">
                      <div className="text-[11px] font-medium text-content-secondary">Saved Variants ({componentVariants.length})</div>
                      <div className="flex gap-1.5">
                        <input
                          type="text"
                          value={newVariantName}
                          onChange={(e) => setNewVariantName(e.target.value)}
                          placeholder="Variant name..."
                          data-testid="des-comp-variant-name"
                          className="flex-1 rounded border border-stroke-strong bg-surface-raised px-2 py-1 text-xs"
                        />
                        <VscButton
                          size="sm"
                          variant="primary"
                          data-testid="des-comp-save-variant-btn"
                          onClick={() => {
                            const name = newVariantName.trim() || `Variant ${componentVariants.length + 1}`;
                            saveComponentVariant({
                              projectId,
                              componentId: selectedComp.id,
                              componentName: selectedComp.name,
                              name,
                              propsValues: propValues,
                            });
                            setNewVariantName('');
                            setStatusMsg(`Saved variant "${name}" locally. Project defaults and source untouched.`);
                          }}
                          icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
                        >
                          Save
                        </VscButton>
                      </div>
                      <ul className="space-y-1" data-testid="des-comp-variant-list">
                        {componentVariants.map((v) => (
                          <li key={v.id} className="flex items-center justify-between gap-1 rounded border border-stroke-subtle bg-surface-raised px-2 py-1">
                            {renamingVariantId === v.id ? (
                              <input
                                type="text"
                                value={renamingVariantText}
                                onChange={(e) => setRenamingVariantText(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    renameComponentVariant(projectId, v.id, renamingVariantText);
                                    setRenamingVariantId(null);
                                  } else if (e.key === 'Escape') {
                                    setRenamingVariantId(null);
                                  }
                                }}
                                onBlur={() => {
                                  if (renamingVariantText.trim()) renameComponentVariant(projectId, v.id, renamingVariantText);
                                  setRenamingVariantId(null);
                                }}
                                aria-label="Rename variant"
                                className="flex-1 rounded border border-accent bg-surface-base px-1 py-0.5 text-xs"
                                autoFocus
                              />
                            ) : (
                              <button
                                type="button"
                                onClick={() => setPropValues({ ...v.propsValues })}
                                data-testid={`des-comp-load-variant-${v.name}`}
                                className="flex-1 truncate text-left font-medium text-content-primary hover:text-accent"
                              >
                                {v.name}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setRenamingVariantId(v.id);
                                setRenamingVariantText(v.name);
                              }}
                              className="text-[10px] text-content-muted hover:text-content-primary px-1"
                              aria-label={`Rename variant ${v.name}`}
                            >
                              Rename
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                duplicateComponentVariant(projectId, v.id);
                                setStatusMsg(`Duplicated variant "${v.name}".`);
                              }}
                              className="text-[10px] text-content-muted hover:text-content-primary px-1"
                              aria-label={`Duplicate variant ${v.name}`}
                            >
                              Copy
                            </button>
                            <button
                              type="button"
                              onClick={() => setCompCompareVariantId((cur) => (cur === v.id ? '' : v.id))}
                              className={`text-[10px] px-1 ${compCompareVariantId === v.id ? 'text-accent font-semibold' : 'text-content-muted hover:text-content-primary'}`}
                              aria-label={`Compare variant ${v.name}`}
                            >
                              Cmp
                            </button>
                            <button type="button" onClick={() => deleteComponentVariant(projectId, v.id)} className="text-content-muted hover:text-danger" aria-label={`Delete variant ${v.name}`}>
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </li>
                        ))}
                      </ul>
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        <VscButton
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            const defaults: Record<string, string> = {};
                            for (const p of selectedComp.props) defaults[p.name] = p.defaultValue;
                            setPropValues(defaults);
                            setStatusMsg('Reset properties to component defaults.');
                          }}
                        >
                          Reset Defaults
                        </VscButton>
                        <VscButton
                          size="sm"
                          variant="ghost"
                          disabled={componentVariants.length === 0}
                          onClick={() => downloadJsonFile(`variants-${selectedComp.name.replace(/[^a-z0-9_-]/gi, '')}.json`, componentVariants)}
                        >
                          Export Variants
                        </VscButton>
                      </div>
                    </div>
                  </div>

                  <div className="flex min-h-[260px] flex-col overflow-hidden rounded border border-stroke-subtle bg-surface-base">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stroke-subtle px-3 py-1.5 text-[11px] text-content-secondary">
                      <span>Isolated Sandbox Preview ({selectedComp.filePath}) | <code>sandbox=&quot;allow-scripts&quot;</code></span>
                      <div className="flex items-center gap-1" role="group" aria-label="Component preview viewport width">
                        {(['100%', '375px', '768px', '1280px'] as const).map((w) => (
                          <button
                            key={w}
                            type="button"
                            aria-pressed={compViewport === w}
                            onClick={() => setCompViewport(w)}
                            className={`rounded border px-1.5 py-0.5 text-[10px] ${
                              compViewport === w ? 'border-accent bg-surface-raised text-content-primary' : 'border-transparent hover:bg-surface-overlay'
                            }`}
                          >
                            {w}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className={`flex flex-1 gap-2 overflow-auto p-2 ${compareVariant ? 'flex-col md:flex-row' : 'justify-center'}`}>
                      {componentSrcDoc && (
                        <div className="flex min-w-0 flex-1 flex-col items-center">
                          {compareVariant && <div className="mb-1 text-[10px] text-content-secondary">Active Draft</div>}
                          <iframe
                            title={`Component preview ${selectedComp.name}`}
                            sandbox="allow-scripts"
                            srcDoc={componentSrcDoc}
                            style={{ width: compareVariant ? '100%' : compViewport }}
                            data-testid="des-comp-preview-iframe"
                            className="min-h-[240px] flex-1 border border-stroke-subtle bg-white"
                          />
                        </div>
                      )}
                      {compareVariant && compareVariantSrcDoc && (
                        <div className="flex min-w-0 flex-1 flex-col items-center">
                          <div className="mb-1 text-[10px] text-content-secondary">Comparing: {compareVariant.name}</div>
                          <iframe
                            title={`Compare variant ${compareVariant.name}`}
                            sandbox="allow-scripts"
                            srcDoc={compareVariantSrcDoc}
                            className="min-h-[240px] w-full flex-1 border border-stroke-subtle bg-white"
                          />
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 4: #75 Design Token Diff */}
          {activeTab === 'tokens' && (
            <div role="tabpanel" data-testid="des-panel-tokens" className="space-y-3">
              <div className="flex flex-wrap items-end gap-2 rounded border border-stroke-subtle bg-surface-base p-2.5">
                <div className="min-w-[160px] flex-1">
                  <VscSelect
                    label="Before Token File"
                    value={beforeTokenPath}
                    onChange={(v) => { setBeforeTokenPath(v); setImportedBeforeJson(null); }}
                    ariaLabel="Before token file"
                    testId="des-token-before-select"
                    options={jsonFileOptions.length > 0 ? jsonFileOptions : [{ value: '', label: 'Import JSON below' }]}
                  />
                </div>
                <VscButton size="sm" variant="secondary" onClick={() => { tokenImportRoleRef.current = 'before'; tokenFileInputRef.current?.click(); }} icon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}>
                  Import Before
                </VscButton>
                <div className="min-w-[160px] flex-1">
                  <VscSelect
                    label="After Token File"
                    value={afterTokenPath}
                    onChange={(v) => { setAfterTokenPath(v); setImportedAfterJson(null); }}
                    ariaLabel="After token file"
                    testId="des-token-after-select"
                    options={jsonFileOptions.length > 0 ? jsonFileOptions : [{ value: '', label: 'Import JSON below' }]}
                  />
                </div>
                <VscButton size="sm" variant="secondary" onClick={() => { tokenImportRoleRef.current = 'after'; tokenFileInputRef.current?.click(); }} icon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}>
                  Import After
                </VscButton>
                <VscButton size="sm" variant="primary" data-testid="des-token-compare-btn" onClick={handleRunTokenDiff} icon={<GitCompare className="h-3.5 w-3.5" aria-hidden="true" />}>
                  Compare
                </VscButton>
              </div>

              {tokenDiffResult && (
                <div className="space-y-3" data-testid="des-token-result">
                  <div className="flex flex-wrap gap-2">
                    <VscBadge tone="success" testId="des-tok-added">Added: {tokenDiffResult.summary.added}</VscBadge>
                    <VscBadge tone="danger" testId="des-tok-removed">Removed: {tokenDiffResult.summary.removed}</VscBadge>
                    <VscBadge tone="warning" testId="des-tok-changed">Changed: {tokenDiffResult.summary.changed}</VscBadge>
                    <VscBadge tone="neutral" testId="des-tok-unchanged">Unchanged: {tokenDiffResult.summary.unchanged}</VscBadge>
                    <VscBadge tone={tokenDiffResult.summary.unresolvedAliases > 0 ? 'danger' : 'neutral'} testId="des-tok-unresolved">
                      Unresolved Aliases: {tokenDiffResult.summary.unresolvedAliases}
                    </VscBadge>
                    <VscBadge tone={tokenDiffResult.summary.circularAliases > 0 ? 'danger' : 'neutral'} testId="des-tok-cycles">
                      Cycles: {tokenDiffResult.summary.circularAliases}
                    </VscBadge>
                    <VscButton
                      size="sm"
                      variant="ghost"
                      data-testid="des-token-export-btn"
                      onClick={() => downloadJsonFile(`token-diff-${projectId.slice(0, 12)}.json`, tokenDiffResult)}
                    >
                      Export JSON
                    </VscButton>
                  </div>

                  {tokenDiffResult.issues.length > 0 && (
                    <div className="rounded border border-danger/40 bg-surface-base p-2.5 text-[11px] text-danger">
                      <ul className="space-y-0.5 font-mono">
                        {tokenDiffResult.issues.map((iss, idx) => (
                          <li key={idx}>[{iss.kind}] {iss.message}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2">
                    <VscSelect
                      value={tokenGroupFilter}
                      onChange={setTokenGroupFilter}
                      ariaLabel="Filter tokens by group"
                      testId="des-token-group-filter"
                      className="min-w-[150px]"
                      options={[
                        { value: 'all', label: 'All Groups' },
                        ...tokenDiffResult.groups.map((g) => ({ value: g, label: g })),
                      ]}
                    />
                    <VscSelect
                      value={tokenKindFilter}
                      onChange={(v) => setTokenKindFilter(v as typeof tokenKindFilter)}
                      ariaLabel="Filter tokens by status"
                      className="min-w-[140px]"
                      options={[
                        { value: 'all', label: 'All Status' },
                        { value: 'added', label: 'Added' },
                        { value: 'removed', label: 'Removed' },
                        { value: 'changed', label: 'Changed' },
                        { value: 'unchanged', label: 'Unchanged' },
                        { value: 'alias-issues', label: 'Alias Issues' },
                      ]}
                    />
                    <input
                      type="text"
                      value={tokenSearch}
                      onChange={(e) => setTokenSearch(e.target.value)}
                      placeholder="Search tokens..."
                      className="h-8 rounded border border-stroke-strong bg-surface-raised px-2 text-xs"
                    />
                  </div>

                  <div className="overflow-hidden rounded border border-stroke-subtle bg-surface-base">
                    <ul className="max-h-72 divide-y divide-stroke-subtle overflow-y-auto font-mono text-[11px]">
                      {filteredTokenEntries.map((e) => (
                        <li key={e.path} className="grid grid-cols-1 gap-1 p-2 sm:grid-cols-[1fr_140px_1fr_1fr]" data-testid="des-token-row">
                          <div className="font-semibold text-content-primary [overflow-wrap:anywhere]">{e.path}</div>
                          <div className="flex flex-wrap items-center gap-1">
                            <VscBadge tone={e.kind === 'added' ? 'success' : e.kind === 'removed' ? 'danger' : e.kind === 'changed' ? 'warning' : 'neutral'}>
                              {e.kind}
                            </VscBadge>
                            {e.aliasIssues.length > 0 && <VscBadge tone="danger">alias</VscBadge>}
                          </div>
                          <div className="space-y-0.5 text-content-secondary [overflow-wrap:anywhere]">
                            <div className="flex items-center gap-1.5">
                              {isValidColorSwatch(e.resolvedBeforeValue ?? e.beforeValue) && (
                                <span
                                  aria-hidden="true"
                                  className="inline-block h-3 w-3 shrink-0 rounded-sm border border-stroke-strong"
                                  style={{ backgroundColor: e.resolvedBeforeValue ?? e.beforeValue }}
                                />
                              )}
                              <span>before: {e.beforeValue ?? '(none)'}</span>
                            </div>
                            {e.beforeAlias && e.resolvedBeforeValue && (
                              <div className="text-[10px] text-content-muted">
                                resolved: {e.resolvedBeforeValue} {e.beforeAliasChain?.length ? `(${e.beforeAliasChain.join(' -> ')})` : ''}
                              </div>
                            )}
                          </div>
                          <div className="space-y-0.5 text-content-primary [overflow-wrap:anywhere]">
                            <div className="flex items-center gap-1.5">
                              {isValidColorSwatch(e.resolvedAfterValue ?? e.afterValue) && (
                                <span
                                  aria-hidden="true"
                                  className="inline-block h-3 w-3 shrink-0 rounded-sm border border-stroke-strong"
                                  style={{ backgroundColor: e.resolvedAfterValue ?? e.afterValue }}
                                />
                              )}
                              <span>after: {e.afterValue ?? '(none)'}</span>
                            </div>
                            {e.afterAlias && e.resolvedAfterValue && (
                              <div className="text-[10px] text-content-muted">
                                resolved: {e.resolvedAfterValue} {e.afterAliasChain?.length ? `(${e.afterAliasChain.join(' -> ')})` : ''}
                              </div>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default DesignLabModal;
