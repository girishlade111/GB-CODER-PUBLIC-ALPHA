/**
 * Lazy-Loaded Visual Element Inspector & Style Editor Panel (Phase 10 / #154).
 *
 * Displays inspected element metadata, ancestor breadcrumbs, mapping confidence,
 * computed vs authored CSS values, shared-selector scope warnings, staged live
 * preview controls, and a Review Diff trigger. Never writes source directly.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Eye, Layers, RotateCcw, X } from 'lucide-react';
import type { ProjectFile } from '../../types/files';
import { VscSelect } from '../ui/vscPrimitives';
import {
  ALLOWED_VISUAL_CSS_PROPERTIES,
  buildCssRulePatchProposal,
  buildInlineStylePatchProposal,
  findMatchedCssRulesForElement,
  resolveMarkerSource,
  validateCssValue,
  type MatchedCssRule,
  type SelectedElementInfo,
  type StagedStyleChange,
  type VisualCssProperty,
  type VisualEditSettings,
  type VisualEditSourceMap,
  type VisualSourcePatchProposal,
} from '../../services/visualEdit';

export interface VisualStyleInspectorPanelProps {
  projectId: string;
  sourceMap: VisualEditSourceMap | null;
  files: ProjectFile[];
  selectedElement: SelectedElementInfo | null;
  stagedStyles: Partial<Record<VisualCssProperty, string>>;
  settings: VisualEditSettings;
  isCrossOriginUnsupported: boolean;
  onSelectAncestorMarker: (markerId: string) => void;
  onStageStyle: (property: VisualCssProperty, value: string) => void;
  onRevertStaged: () => void;
  onReviewDiff: (proposal: VisualSourcePatchProposal) => void;
  onJumpToSource?: (filePath: string, line: number, column?: number) => void;
  onClearSelection: () => void;
  onExit: () => void;
}

const COLOR_PROPS = new Set<VisualCssProperty>(['color', 'background-color', 'border-color']);

function toHexColorOrFallback(raw: string): string {
  const s = raw.trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s;
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s);
  if (rgb) {
    const h = (n: string) => Math.max(0, Math.min(255, Number(n) || 0)).toString(16).padStart(2, '0');
    return `#${h(rgb[1])}${h(rgb[2])}${h(rgb[3])}`;
  }
  return '#000000';
}

const PROPERTY_GROUPS: Array<{
  id: 'all' | 'typography' | 'spacing' | 'borders' | 'layout';
  label: string;
  props: VisualCssProperty[];
}> = [
  {
    id: 'typography',
    label: 'Color & Typography',
    props: ['color', 'background-color', 'font-size', 'font-weight', 'line-height'],
  },
  {
    id: 'spacing',
    label: 'Spacing & Size',
    props: ['padding', 'margin', 'width', 'height'],
  },
  {
    id: 'borders',
    label: 'Borders',
    props: ['border-width', 'border-style', 'border-color', 'border-radius'],
  },
  {
    id: 'layout',
    label: 'Layout (Flex / Grid)',
    props: ['display', 'flex-direction', 'justify-content', 'align-items', 'gap', 'grid-template-columns'],
  },
];

export const VisualStyleInspectorPanel: React.FC<VisualStyleInspectorPanelProps> = ({
  projectId,
  sourceMap,
  files,
  selectedElement,
  stagedStyles,
  settings,
  isCrossOriginUnsupported,
  onSelectAncestorMarker,
  onStageStyle,
  onRevertStaged,
  onReviewDiff,
  onJumpToSource,
  onClearSelection,
  onExit,
}) => {
  const [selectedTarget, setSelectedTarget] = useState<string>('inline');
  const [groupFilter, setGroupFilter] = useState<string>(settings.defaultPropertyGroup);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [draftValues, setDraftValues] = useState<Partial<Record<VisualCssProperty, string>>>({});

  useEffect(() => {
    setSelectedTarget('inline');
    setDraftValues({});
    setValidationError(null);
  }, [selectedElement?.markerId, selectedElement?.tagName, selectedElement?.id, projectId]);

  const resolution = useMemo(() => {
    if (!selectedElement) return null;
    return resolveMarkerSource(sourceMap, selectedElement.markerId, files, projectId);
  }, [sourceMap, selectedElement, files, projectId]);

  const entryHtmlFile = useMemo(
    () => (sourceMap ? files.find((f) => f.path === sourceMap.entryHtmlPath) : undefined),
    [files, sourceMap],
  );

  const matchedRules: MatchedCssRule[] = useMemo(() => {
    if (!selectedElement) return [];
    return findMatchedCssRulesForElement(files, entryHtmlFile, {
      tagName: selectedElement.tagName,
      id: selectedElement.id,
      classes: selectedElement.classes,
    });
  }, [files, entryHtmlFile, selectedElement]);

  const activeRule = useMemo(
    () => (selectedTarget !== 'inline' ? matchedRules.find((r) => r.id === selectedTarget) ?? null : null),
    [matchedRules, selectedTarget],
  );

  const canEdit =
    !isCrossOriginUnsupported &&
    !settings.readOnlyMode &&
    Boolean(selectedElement) &&
    (selectedTarget === 'inline'
      ? resolution?.confidence === 'verified'
      : Boolean(activeRule));

  const stagedChanges: StagedStyleChange[] = useMemo(() => {
    const list: StagedStyleChange[] = [];
    for (const [k, v] of Object.entries(stagedStyles)) {
      if (typeof v === 'string' && v.trim() && (ALLOWED_VISUAL_CSS_PROPERTIES as readonly string[]).includes(k)) {
        list.push({ property: k as VisualCssProperty, value: v.trim() });
      }
    }
    return list;
  }, [stagedStyles]);

  const handlePropCommit = (prop: VisualCssProperty, raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setValidationError(null);
      return;
    }
    const check = validateCssValue(prop, trimmed);
    if (!check.ok) {
      setValidationError(`${prop}: ${check.error}`);
      return;
    }
    setValidationError(null);
    onStageStyle(prop, check.value);
  };

  const handleBuildDiff = () => {
    if (!selectedElement || !sourceMap || stagedChanges.length === 0) return;
    if (selectedTarget === 'inline') {
      if (!resolution?.entry) {
        setValidationError('No verified source location for inline style edit.');
        return;
      }
      const targetFile = files.find((f) => f.path === resolution.entry!.path);
      if (!targetFile) {
        setValidationError(`Target file "${resolution.entry.path}" not found.`);
        return;
      }
      const built = buildInlineStylePatchProposal({
        projectId,
        revision: sourceMap.revision,
        entry: resolution.entry,
        currentContent: targetFile.content,
        changes: stagedChanges,
      });
      if (!built.ok) {
        setValidationError(built.error);
        return;
      }
      setValidationError(null);
      onReviewDiff(built.proposal);
      return;
    }

    if (!activeRule) {
      setValidationError('Selected CSS rule is no longer available.');
      return;
    }
    const cssFile = files.find((f) => f.path === activeRule.filePath);
    if (!cssFile) {
      setValidationError(`Stylesheet "${activeRule.filePath}" not found.`);
      return;
    }
    const built = buildCssRulePatchProposal({
      projectId,
      revision: sourceMap.revision,
      rule: activeRule,
      currentContent: cssFile.content,
      changes: stagedChanges,
    });
    if (!built.ok) {
      setValidationError(built.error);
      return;
    }
    setValidationError(null);
    onReviewDiff(built.proposal);
  };

  const visibleGroups =
    groupFilter === 'all' ? PROPERTY_GROUPS : PROPERTY_GROUPS.filter((g) => g.id === groupFilter);

  return (
    <div
      data-testid="visual-inspector-panel"
      className="flex h-[46%] max-h-[360px] min-h-[190px] w-full shrink-0 flex-col border-t border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-sideBar-background,#252526)] text-xs text-[var(--vscode-editor-foreground,#e5e5e5)]"
    >
      {/* Header */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-[var(--vscode-panel-border,#3c3c3c)] px-3">
        <div className="flex items-center gap-1.5 font-semibold text-[11px]">
          <Eye className="h-3.5 w-3.5 text-[#0078d4]" />
          <span>Visual Source Inspector</span>
        </div>
        <button
          type="button"
          onClick={onExit}
          data-testid="ve-exit-btn"
          aria-label="Exit Visual Source Editing"
          className="rounded-[2px] p-1 hover:bg-white/10"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {isCrossOriginUnsupported ? (
          <div
            data-testid="ve-unsupported-notice"
            className="rounded-[4px] border border-amber-500/40 bg-amber-950/35 p-2.5 text-[11px] text-amber-200"
          >
            Visual element inspection is unavailable for cross-origin WebContainer or native runtime previews. Sandbox, CSP, COOP, and COEP protections remain enforced.
          </div>
        ) : !selectedElement ? (
          <div className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-3 text-[11px] opacity-85 space-y-1.5">
            <div className="font-medium">Click an element in the preview to inspect it.</div>
            <div className="text-[10px] opacity-70">
              Hovering highlights elements safely without modifying project files. Press Escape to exit.
            </div>
          </div>
        ) : (
          <>
            {/* Selected Element Summary */}
            <div className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-2.5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-semibold text-sky-300 truncate" data-testid="ve-selected-tag">
                  &lt;{selectedElement.tagName}
                  {selectedElement.id ? `#${selectedElement.id}` : ''}
                  {selectedElement.classes.length ? `.${selectedElement.classes.slice(0, 2).join('.')}` : ''}&gt;
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  {onJumpToSource && (resolution?.entry || activeRule) && (
                    <button
                      type="button"
                      data-testid="ve-jump-source-btn"
                      onClick={() => {
                        if (activeRule) {
                          onJumpToSource(activeRule.filePath, activeRule.line, 1);
                        } else if (resolution?.entry) {
                          onJumpToSource(resolution.entry.path, resolution.entry.line, resolution.entry.column);
                        }
                      }}
                      className="rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] px-1.5 py-0.5 text-[10px] hover:bg-white/10"
                    >
                      Scroll to Source
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onClearSelection}
                    className="text-[10px] opacity-70 hover:opacity-100"
                  >
                    Clear
                  </button>
                </div>
              </div>
              {selectedElement.logicalViewport && (
                <div className="text-[10px] opacity-70" data-testid="ve-logical-viewport">
                  Logical viewport: {selectedElement.logicalViewport.width}x{selectedElement.logicalViewport.height}
                </div>
              )}

              {/* Ancestor Breadcrumbs */}
              {selectedElement.ancestors.length > 0 && (
                <div className="flex flex-wrap items-center gap-1 pt-1 text-[10px]" data-testid="ve-breadcrumbs">
                  {selectedElement.ancestors.slice(-4).map((anc, idx) => (
                    <React.Fragment key={`${anc.tagName}-${idx}`}>
                      <button
                        type="button"
                        disabled={!anc.markerId}
                        onClick={() => anc.markerId && onSelectAncestorMarker(anc.markerId)}
                        className="rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] px-1 py-0.5 font-mono opacity-80 hover:opacity-100 disabled:cursor-default disabled:opacity-50"
                      >
                        {anc.tagName}
                        {anc.id ? `#${anc.id}` : ''}
                      </button>
                      <span className="opacity-50">&gt;</span>
                    </React.Fragment>
                  ))}
                  <span className="font-mono font-semibold">{selectedElement.tagName}</span>
                </div>
              )}
            </div>

            {/* Mapping Confidence */}
            {resolution && (settings.showMappingDiagnostics || resolution.confidence !== 'verified') && (
              <div
                data-testid="ve-mapping-status"
                className={`rounded-[4px] border p-2 text-[10px] ${
                  resolution.confidence === 'verified'
                    ? 'border-emerald-500/40 bg-emerald-950/30 text-emerald-200'
                    : 'border-amber-500/40 bg-amber-950/30 text-amber-200'
                }`}
              >
                <div className="font-semibold uppercase">Mapping: {resolution.confidence}</div>
                <div className="mt-0.5 opacity-90">{resolution.reason}</div>
              </div>
            )}

            {/* Edit Scope Selector */}
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase opacity-80">
                <Layers className="h-3 w-3" />
                <span>Edit Target &amp; Scope</span>
              </div>
              <VscSelect
                ariaLabel="Edit target scope"
                testId="ve-target-select"
                value={selectedTarget}
                onChange={setSelectedTarget}
                options={[
                  {
                    value: 'inline',
                    label: resolution?.entry
                      ? `Inline style (${resolution.entry.path}:${resolution.entry.line})`
                      : 'Inline style (unavailable)',
                  },
                  ...matchedRules.map((r) => ({
                    value: r.id,
                    label: `${r.selector}${r.mediaQuery ? ` [@media ${r.mediaQuery}]` : ''} (${r.filePath}:${r.line})`,
                  })),
                ]}
              />
              {activeRule?.isShared && (
                <div
                  data-testid="ve-shared-scope-warning"
                  className="rounded-[3px] border border-amber-500/40 bg-amber-950/30 px-2 py-1 text-[10px] text-amber-200"
                >
                  Shared rule: "{activeRule.selector}" matches approximately {activeRule.estimatedMatchCount} elements. Editing requires diff approval.
                </div>
              )}
              {settings.readOnlyMode && (
                <div className="rounded-[3px] border border-[var(--vscode-panel-border,#3c3c3c)] px-2 py-1 text-[10px] opacity-80">
                  Read-only inspection mode is enabled in Settings.
                </div>
              )}
            </div>

            {/* Group filter */}
            <VscSelect
              ariaLabel="Style property group"
              value={groupFilter}
              onChange={setGroupFilter}
              options={[
                { value: 'all', label: 'All properties' },
                ...PROPERTY_GROUPS.map((g) => ({ value: g.id, label: g.label })),
              ]}
            />

            {validationError && (
              <div className="rounded-[3px] border border-red-500/50 bg-red-950/40 px-2 py-1 text-[10px] text-red-200">
                {validationError}
              </div>
            )}

            {/* Style Controls */}
            <div className="space-y-2.5">
              {visibleGroups.map((group) => (
                <div key={group.id} className="space-y-1.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider opacity-70">
                    {group.label}
                  </div>
                  {group.props.map((prop) => {
                    const computed = selectedElement.computedStyles[prop] ?? '';
                    const staged = stagedStyles[prop];
                    const ruleDecl = activeRule?.declarations.find((d) => d.property === prop)?.value ?? '';
                    const inputVal = draftValues[prop] ?? staged ?? (selectedTarget === 'inline' ? '' : ruleDecl);
                    return (
                      <div key={prop} className="space-y-0.5">
                        <div className="flex items-center justify-between text-[10px]">
                          <label htmlFor={`ve-prop-${prop}`} className="font-mono text-sky-200">
                            {prop}
                          </label>
                          <span className="max-w-[140px] truncate opacity-60 font-mono" title={computed}>
                            {computed || 'n/a'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {COLOR_PROPS.has(prop) && (
                            <input
                              type="color"
                              disabled={!canEdit}
                              aria-label={`${prop} color picker`}
                              value={toHexColorOrFallback(inputVal || computed)}
                              onChange={(e) => {
                                const hex = e.target.value;
                                setDraftValues((prev) => ({ ...prev, [prop]: hex }));
                                handlePropCommit(prop, hex);
                              }}
                              className="h-6 w-7 shrink-0 cursor-pointer rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-transparent p-0 disabled:opacity-45"
                            />
                          )}
                          <input
                            id={`ve-prop-${prop}`}
                            type="text"
                            disabled={!canEdit}
                            data-testid={`ve-input-${prop}`}
                            value={inputVal}
                            placeholder={computed || 'value'}
                            onChange={(e) => {
                              const val = e.target.value;
                              setDraftValues((prev) => ({ ...prev, [prop]: val }));
                            }}
                            onBlur={(e) => handlePropCommit(prop, e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handlePropCommit(prop, (e.target as HTMLInputElement).value);
                            }}
                            className="w-full rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1f1f1f)] px-2 py-1 font-mono text-[11px] disabled:opacity-45"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Footer Actions */}
      <div className="shrink-0 space-y-1.5 border-t border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-2.5">
        {stagedChanges.length > 0 && (
          <div className="text-[10px] text-amber-300" data-testid="ve-staged-badge">
            {stagedChanges.length} staged change(s) (unsaved preview only)
          </div>
        )}
        <div className="flex gap-1.5">
          <button
            type="button"
            disabled={stagedChanges.length === 0}
            onClick={() => {
              setDraftValues({});
              setValidationError(null);
              onRevertStaged();
            }}
            data-testid="ve-revert-btn"
            className="flex items-center gap-1 rounded-[3px] border border-[var(--vscode-panel-border,#3c3c3c)] px-2 py-1.5 text-[11px] hover:bg-white/10 disabled:opacity-40"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Revert</span>
          </button>
          <button
            type="button"
            disabled={!canEdit || stagedChanges.length === 0}
            onClick={handleBuildDiff}
            data-testid="ve-review-diff-btn"
            className="flex-1 rounded-[3px] bg-[#0078d4] px-2.5 py-1.5 text-[11px] font-medium text-white disabled:opacity-40"
          >
            Review Diff &amp; Apply
          </button>
        </div>
      </div>
    </div>
  );
};

export default VisualStyleInspectorPanel;
