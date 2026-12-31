import React, { useEffect, useRef } from 'react';
import { ViewId, ContainerId } from '../../services/workbench/workbenchTypes';
import { WorkbenchViewContainer } from './WorkbenchViewContainer';
import Codicon from '../ui/Codicon';

interface WorkbenchSecondarySidebarProps {
  width: number;
  visible: boolean;
  activeViewId: ViewId;
  availableViews: ViewId[];
  isAssistDockedRight?: boolean;
  isOverlay?: boolean;
  onSelectView: (viewId: ViewId) => void;
  onMoveView: (viewId: ViewId, targetContainer: ContainerId) => void;
  onRemoveAssistFromRight?: () => void;
  onClose: () => void;
  onResize: (newWidth: number) => void;
  renderViewContent: (viewId: ViewId) => React.ReactNode;
  extraHeaderActions?: React.ReactNode;
}

export const WorkbenchSecondarySidebar: React.FC<WorkbenchSecondarySidebarProps> = ({
  width,
  visible,
  activeViewId,
  availableViews,
  isAssistDockedRight = false,
  isOverlay = false,
  onSelectView,
  onMoveView,
  onRemoveAssistFromRight,
  onClose,
  onResize,
  renderViewContent,
  extraHeaderActions,
}) => {
  const isDraggingRef = useRef(false);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const showRightPanelTabs = isAssistDockedRight;
  const effectiveActiveTab: ViewId =
    showRightPanelTabs && activeViewId === 'code-assist' ? 'code-assist' : 'preview';

  // Trigger a resize pulse when returning to Preview so responsive layouts re-measure cleanly
  useEffect(() => {
    if (!visible || effectiveActiveTab !== 'preview') return;
    const raf = window.requestAnimationFrame(() => {
      window.dispatchEvent(new Event('resize'));
    });
    return () => window.cancelAnimationFrame(raf);
  }, [visible, effectiveActiveTab]);

  if (!visible) return null;

  const handlePointerDown = (e: React.PointerEvent) => {
    if (isOverlay) return;
    e.preventDefault();
    isDraggingRef.current = true;
    const startX = e.clientX;
    const startWidth = width;

    const handlePointerMove = (moveEvent: PointerEvent) => {
      if (!isDraggingRef.current) return;
      // Invert delta because resizing from left edge
      const deltaX = startX - moveEvent.clientX;
      const nextWidth = Math.min(800, Math.max(240, startWidth + deltaX));
      onResize(nextWidth);
    };

    const handlePointerUp = () => {
      isDraggingRef.current = false;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
  };

  return (
    <aside
      role="region"
      aria-label="Secondary Sidebar"
      style={isOverlay ? undefined : { width: `${width}px`, maxWidth: '100%' }}
      className={`group flex shrink-0 flex-col overflow-hidden rounded-lg border border-[#2b2b2b] bg-[#181818] text-xs select-none shadow-sm ${
        isOverlay
          ? 'fixed top-1 bottom-[calc(3rem+env(safe-area-inset-bottom))] left-1 right-1 sm:bottom-6 sm:left-[52px] sm:right-1 z-40 shadow-2xl border-[#3c3c3c]'
          : 'relative h-full z-10'
      }`}
      data-testid="vscode-right-panel"
    >
      {/* Modern VS Code Smooth Sash Resizer with Centered Pill Grip */}
      {!isOverlay && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize Secondary Sidebar"
          onPointerDown={handlePointerDown}
          className="absolute left-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-[#0078d4]/30 active:bg-[#0078d4] transition-colors z-20 flex items-center justify-center select-none"
          data-testid="secondary-sidebar-resizer"
          title="Drag to resize Secondary Sidebar"
        >
          <div className="h-6 w-0.5 rounded-full bg-[#3c3c3c] group-hover:bg-[#0078d4] transition-colors" />
        </div>
      )}

      <WorkbenchViewContainer
        containerId="secondary_sidebar"
        containerTitle="Secondary Sidebar"
        activeViewId={activeViewId}
        availableViews={availableViews}
        onSelectView={onSelectView}
        onMoveView={onMoveView}
        onClose={onClose}
        extraHeaderActions={extraHeaderActions}
      >
        <div className="flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden">
          {/* Accessible Back-to-Editor bar on compact mobile overlay when tab strip is not shown */}
          {isOverlay && !showRightPanelTabs && (
            <div
              className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-[var(--vscode-panel-border,#2b2b2b)] bg-[var(--vscode-titleBar-activeBackground,#181818)] px-2 select-none"
              data-testid="mobile-preview-overlay-header"
            >
              <button
                type="button"
                onClick={onClose}
                aria-label="Back to Editor"
                data-testid="mobile-preview-back-btn"
                className="flex h-7 items-center gap-1.5 rounded px-2 text-[11px] font-medium text-[var(--vscode-titleBar-activeForeground,#cccccc)] hover:bg-white/10 hover:text-white transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#0078d4]"
              >
                <Codicon name="arrow-left" className="text-[13px] shrink-0" />
                <span>Back to Editor</span>
              </button>
              <span className="text-[11px] font-medium text-[var(--vscode-tab-inactiveForeground,#999999)] truncate">
                Preview
              </span>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close Preview"
                data-testid="mobile-preview-close-btn"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-[var(--vscode-tab-inactiveForeground,#999999)] hover:bg-white/10 hover:text-white transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#0078d4]"
              >
                <Codicon name="close" className="text-[13px]" />
              </button>
            </div>
          )}

          {/* Render tab switcher ONLY when GB Assist is attached to the right sidebar */}
          {showRightPanelTabs && (
            <div
              className="flex h-8 shrink-0 items-center justify-between gap-1 border-b border-[var(--vscode-panel-border,#2b2b2b)] bg-[var(--vscode-titleBar-activeBackground,#181818)] px-1.5 select-none"
              data-testid="right-panel-tab-bar"
            >
              <div
                role="tablist"
                aria-label="Right sidebar panels"
                className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
                onKeyDown={(e) => {
                  const tabs: ViewId[] = ['preview', 'code-assist'];
                  const currentIdx = tabs.indexOf(effectiveActiveTab);
                  if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    const nextIdx = (currentIdx + 1) % tabs.length;
                    onSelectView(tabs[nextIdx]);
                    tabRefs.current[nextIdx]?.focus();
                  } else if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    const nextIdx = (currentIdx - 1 + tabs.length) % tabs.length;
                    onSelectView(tabs[nextIdx]);
                    tabRefs.current[nextIdx]?.focus();
                  } else if (e.key === 'Home') {
                    e.preventDefault();
                    onSelectView(tabs[0]);
                    tabRefs.current[0]?.focus();
                  } else if (e.key === 'End') {
                    e.preventDefault();
                    onSelectView(tabs[tabs.length - 1]);
                    tabRefs.current[tabs.length - 1]?.focus();
                  }
                }}
              >
                {/* Preview Tab */}
                <button
                  key="preview"
                  ref={(el) => {
                    tabRefs.current[0] = el;
                  }}
                  id="right-panel-tab-preview"
                  type="button"
                  role="tab"
                  aria-selected={effectiveActiveTab === 'preview'}
                  aria-controls="right-panel-tabpanel-preview"
                  tabIndex={effectiveActiveTab === 'preview' ? 0 : -1}
                  data-testid="right-panel-tab-preview"
                  title="Show Live Preview"
                  onClick={() => onSelectView('preview')}
                  className={`relative flex h-7 min-w-0 shrink-0 items-center gap-1.5 rounded-t px-2.5 text-[11px] font-medium transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#0078d4] ${
                    effectiveActiveTab === 'preview'
                      ? 'bg-[var(--vscode-editor-background,#1f1f1f)] text-[var(--vscode-tab-activeForeground,#ffffff)]'
                      : 'text-[var(--vscode-tab-inactiveForeground,#999999)] hover:bg-white/5 hover:text-[var(--vscode-tab-activeForeground,#ffffff)]'
                  }`}
                >
                  <Codicon name="play-circle" className="text-[12px] shrink-0" />
                  <span className="truncate">Preview</span>
                  {effectiveActiveTab === 'preview' && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--vscode-activityBar-activeBorder,#0078d4)]"
                    />
                  )}
                </button>

                {/* GB Assist Tab with inline Remove button */}
                <div
                  className={`relative flex h-7 min-w-0 shrink-0 items-center rounded-t transition-colors ${
                    effectiveActiveTab === 'code-assist'
                      ? 'bg-[var(--vscode-editor-background,#1f1f1f)] text-[var(--vscode-tab-activeForeground,#ffffff)]'
                      : 'text-[var(--vscode-tab-inactiveForeground,#999999)] hover:bg-white/5 hover:text-[var(--vscode-tab-activeForeground,#ffffff)]'
                  }`}
                >
                  <button
                    key="code-assist"
                    ref={(el) => {
                      tabRefs.current[1] = el;
                    }}
                    id="right-panel-tab-code-assist"
                    type="button"
                    role="tab"
                    aria-selected={effectiveActiveTab === 'code-assist'}
                    aria-controls="right-panel-tabpanel-code-assist"
                    tabIndex={effectiveActiveTab === 'code-assist' ? 0 : -1}
                    data-testid="right-panel-tab-code-assist"
                    title="Show GB Assist"
                    onClick={() => onSelectView('code-assist')}
                    className="flex h-full min-w-0 items-center gap-1.5 pl-2.5 pr-1 text-[11px] font-medium focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#0078d4]"
                  >
                    <Codicon name="sparkle" className="text-[12px] shrink-0" />
                    <span className="truncate">GB Assist</span>
                  </button>
                  {onRemoveAssistFromRight && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveAssistFromRight();
                      }}
                      data-testid="right-panel-tab-remove-assist"
                      aria-label="Remove GB Assist from Right Sidebar"
                      title="Remove GB Assist from Right Sidebar"
                      className="mr-1 flex h-4 w-4 shrink-0 items-center justify-center rounded hover:bg-white/15 hover:text-white transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#0078d4]"
                    >
                      <Codicon name="close" className="text-[11px]" />
                    </button>
                  )}
                  {effectiveActiveTab === 'code-assist' && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-0 bottom-0 h-[2px] bg-[var(--vscode-activityBar-activeBorder,#0078d4)]"
                    />
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={onClose}
                data-testid="right-panel-hide-btn"
                aria-label="Hide Right Sidebar"
                title="Hide Right Sidebar"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--vscode-tab-inactiveForeground,#999999)] hover:bg-white/10 hover:text-white transition-colors focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#0078d4]"
              >
                <Codicon name="layout-sidebar-right-off" className="text-[13px]" />
              </button>
            </div>
          )}

          {/* Stable Preview slot: always mounted at identical React position so attaching/removing/switching GB Assist NEVER remounts the iframe */}
          <div
            key="preview-slot"
            id="right-panel-tabpanel-preview"
            role={showRightPanelTabs ? 'tabpanel' : undefined}
            aria-labelledby={showRightPanelTabs ? 'right-panel-tab-preview' : undefined}
            aria-hidden={effectiveActiveTab !== 'preview'}
            data-testid="right-panel-view-preview"
            className={
              effectiveActiveTab === 'preview'
                ? 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'
                : 'hidden'
            }
          >
            {renderViewContent('preview')}
          </div>

          {/* Right GB Assist slot: mounted only when GB Assist is attached to the right sidebar */}
          {showRightPanelTabs && (
            <div
              key="assist-slot"
              id="right-panel-tabpanel-code-assist"
              role="tabpanel"
              aria-labelledby="right-panel-tab-code-assist"
              aria-hidden={effectiveActiveTab !== 'code-assist'}
              data-testid="right-panel-view-code-assist"
              className={
                effectiveActiveTab === 'code-assist'
                  ? 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'
                  : 'hidden'
              }
            >
              {renderViewContent('code-assist')}
            </div>
          )}
        </div>
      </WorkbenchViewContainer>
    </aside>
  );
};
