import React, { useState, useEffect, useRef } from 'react';
import {
  WorkbenchLayoutState,
  LayoutPresetId,
  ViewId,
  ContainerId,
} from '../../services/workbench/workbenchTypes';
import { getViewsForContainer } from '../../services/workbench/workbenchViewRegistry';
import { WorkbenchTitleBar } from './WorkbenchTitleBar';
import { WorkbenchActivityBar } from './WorkbenchActivityBar';
import { WorkbenchPrimarySidebar } from './WorkbenchPrimarySidebar';
import { WorkbenchSecondarySidebar } from './WorkbenchSecondarySidebar';
import { WorkbenchBottomPanel } from './WorkbenchBottomPanel';
import { WorkbenchStatusBar } from './WorkbenchStatusBar';
import { WorkbenchEditorArea } from './WorkbenchEditorArea';
import { CustomizeLayoutModal } from './CustomizeLayoutModal';
import {
  getAssistDockLocation,
  moveAssistToContainer,
  removeAssistFromRight,
  showLivePreview,
  showCodeAssist,
} from '../../services/workbench/workbenchLayoutStore';
import type { RuntimeStatusSummary } from '../../services/runtime/ideRuntimeBridge';
import type { CommandDefinition } from '../../services/workbench/commandRegistry';

interface WorkbenchShellProps {
  projectName: string;
  projectTabBar?: React.ReactNode;
  banner?: React.ReactNode;
  layout: WorkbenchLayoutState;
  onUpdateLayout: (updater: (prev: WorkbenchLayoutState) => WorkbenchLayoutState) => void;
  onApplyPreset: (preset: LayoutPresetId) => void;
  onResetLayout: () => void;
  onOpenSettings: () => void;
  onOpenProjects?: () => void;
  onExit?: () => void;
  onOpenQuickOpen: () => void;
  onOpenCommandPalette: () => void;
  renderViewContent: (viewId: ViewId, containerId: ContainerId) => React.ReactNode;
  editorAreaProps: React.ComponentProps<typeof WorkbenchEditorArea>;
  webcontainerState: {
    isSupported: boolean;
    startupStage: string;
    serverPort: number | null;
    serverUrl?: string | null;
    runtimeError?: { message: string } | null;
  };
  dirtyCount?: number;
  isCodeAssistGenerating?: boolean;
  diagnostics?: { errorCount: number; warningCount: number };
  onOpenSnapshots?: () => void;
  onOpenVoiceCommands?: () => void;
  onResetContainer?: () => void;
  onNewTerminal?: () => void;
  onToggleSplitTerminal?: () => void;
  cursor?: { line: number; column: number };
  activeLanguage?: string | null;
  onCloudSync?: () => void;
  isCloudSyncing?: boolean;
  cloudRevision?: number | null;
  onOpenShareBadge?: () => void;
  onOpenExportShare?: () => void;
  onSave?: () => void;
  runtimeSummary?: RuntimeStatusSummary;
  onStartDevServer?: () => void;
  onStopIdleRuntimes?: () => void;
  onStopAllRuntimes?: () => void;
  commands?: readonly CommandDefinition[];
  onExecuteCommand?: (commandId: string) => void | Promise<void>;
}

export const WorkbenchShell: React.FC<WorkbenchShellProps> = ({
  projectName,
  projectTabBar,
  banner,
  layout,
  onUpdateLayout,
  onApplyPreset,
  onResetLayout,
  onOpenSettings,
  onOpenProjects,
  onExit,
  onOpenQuickOpen,
  onOpenCommandPalette,
  renderViewContent,
  editorAreaProps,
  webcontainerState,
  dirtyCount = 0,
  isCodeAssistGenerating = false,
  diagnostics = { errorCount: 0, warningCount: 0 },
  onOpenSnapshots,
  onOpenVoiceCommands,
  onResetContainer,
  onNewTerminal,
  onToggleSplitTerminal,
  cursor,
  activeLanguage,
  onCloudSync,
  isCloudSyncing,
  cloudRevision,
  onOpenShareBadge,
  onOpenExportShare,
  onSave,
  runtimeSummary,
  onStartDevServer,
  onStopIdleRuntimes,
  onStopAllRuntimes,
  commands,
  onExecuteCommand,
}) => {
  // Viewport width tracking for responsive behavior
  const [viewportWidth, setViewportWidth] = useState<number>(() => {
    return typeof window !== 'undefined' ? window.innerWidth : 1440;
  });

  useEffect(() => {
    const handleResize = () => {
      setViewportWidth(window.innerWidth);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Separate persistent user layout state from temporary responsive overrides
  const [responsiveSecondaryOverride, setResponsiveSecondaryOverride] = useState<boolean | null>(null);
  const [responsivePrimaryOverride, setResponsivePrimaryOverride] = useState<boolean | null>(null);
  const [isCustomizeLayoutOpen, setIsCustomizeLayoutOpen] = useState(false);
  const lastNonAssistLeftViewRef = useRef<ViewId>('explorer');
  const prevFocusBeforeSecondaryOverlayRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (layout.primarySidebar.activeViewId !== 'code-assist') {
      lastNonAssistLeftViewRef.current = layout.primarySidebar.activeViewId;
    }
  }, [layout.primarySidebar.activeViewId]);

  useEffect(() => {
    const handleOpen = () => setIsCustomizeLayoutOpen(true);
    const handleReset = () => onResetLayout();
    window.addEventListener('workbench:customize-layout', handleOpen);
    window.addEventListener('workbench:reset-layout', handleReset);
    return () => {
      window.removeEventListener('workbench:customize-layout', handleOpen);
      window.removeEventListener('workbench:reset-layout', handleReset);
    };
  }, [onResetLayout]);

  useEffect(() => {
    const handleCloseMobile = () => {
      if (viewportWidth < 768) {
        setResponsivePrimaryOverride(false);
      }
    };
    window.addEventListener('workbench:close-mobile-sidebar', handleCloseMobile);
    return () => window.removeEventListener('workbench:close-mobile-sidebar', handleCloseMobile);
  }, [viewportWidth]);

  // Restore desktop layout when viewport expands (> 900px for secondary, > 768px for primary)
  useEffect(() => {
    if (viewportWidth > 900) {
      setResponsiveSecondaryOverride(null);
    }
    if (viewportWidth >= 768) {
      setResponsivePrimaryOverride(null);
    }
  }, [viewportWidth]);

  const isMobile = viewportWidth < 768;
  const isCompactMobile = viewportWidth < 640;

  // Determine effective visibility without mutating persisted preferences
  const effectiveSecondaryVisible = viewportWidth <= 900
    ? (responsiveSecondaryOverride !== null ? responsiveSecondaryOverride : false)
    : layout.secondarySidebar.visible;

  const effectivePrimaryVisible = isMobile
    ? (responsivePrimaryOverride !== null ? responsivePrimaryOverride : false)
    : layout.primarySidebar.visible;

  // Toggle helpers
  const handleTogglePrimarySidebar = () => {
    if (isMobile) {
      setResponsivePrimaryOverride(!effectivePrimaryVisible);
    } else {
      onUpdateLayout((prev) => ({
        ...prev,
        primarySidebar: {
          ...prev.primarySidebar,
          visible: !prev.primarySidebar.visible,
        },
      }));
    }
  };

  const restoreFocusAfterSecondaryOverlay = () => {
    const prevEl = prevFocusBeforeSecondaryOverlayRef.current;
    prevFocusBeforeSecondaryOverlayRef.current = null;
    if (prevEl && typeof prevEl.focus === 'function' && prevEl.isConnected) {
      window.requestAnimationFrame(() => prevEl.focus());
    }
  };

  const handleToggleSecondarySidebar = () => {
    if (viewportWidth <= 900) {
      if (!effectiveSecondaryVisible) {
        prevFocusBeforeSecondaryOverlayRef.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setResponsiveSecondaryOverride(true);
      } else {
        setResponsiveSecondaryOverride(false);
        restoreFocusAfterSecondaryOverlay();
      }
    } else {
      onUpdateLayout((prev) => ({
        ...prev,
        secondarySidebar: {
          ...prev.secondarySidebar,
          visible: !prev.secondarySidebar.visible,
        },
      }));
    }
  };

  // Dismiss mobile Preview overlay on Escape only when no higher menu or dialog handles it
  useEffect(() => {
    if (!isMobile || !effectiveSecondaryVisible) return;
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"]')) {
        return;
      }
      e.preventDefault();
      setResponsiveSecondaryOverride(false);
      restoreFocusAfterSecondaryOverlay();
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [isMobile, effectiveSecondaryVisible]);

  const handleToggleBottomPanel = () => {
    onUpdateLayout((prev) => ({
      ...prev,
      bottomPanel: {
        ...prev.bottomPanel,
        visible: !prev.bottomPanel.visible,
      },
    }));
  };

  // Move view between containers
  const handleMoveView = (viewId: ViewId, targetContainer: ContainerId) => {
    if (viewId === 'code-assist' && (targetContainer === 'primary_sidebar' || targetContainer === 'secondary_sidebar')) {
      onUpdateLayout((prev) => moveAssistToContainer(prev, targetContainer, lastNonAssistLeftViewRef.current));
      return;
    }

    onUpdateLayout((prev) => {
      const nextViewLocations = { ...prev.viewLocations, [viewId]: targetContainer };

      // Ensure target container is visible and has viewId active
      const nextState: WorkbenchLayoutState = {
        ...prev,
        viewLocations: nextViewLocations,
      };

      if (targetContainer === 'primary_sidebar') {
        nextState.primarySidebar = {
          ...prev.primarySidebar,
          visible: true,
          activeViewId: viewId,
        };
      } else if (targetContainer === 'secondary_sidebar') {
        nextState.secondarySidebar = {
          ...prev.secondarySidebar,
          visible: true,
          activeViewId: viewId,
        };
      } else if (targetContainer === 'bottom_panel') {
        nextState.bottomPanel = {
          ...prev.bottomPanel,
          visible: true,
          activeViewId: viewId,
        };
      }

      return nextState;
    });
  };

  const handleShowLivePreview = () => {
    if (viewportWidth <= 900) {
      setResponsiveSecondaryOverride(true);
    }
    onUpdateLayout((prev) => showLivePreview(prev));
  };

  const handleShowCodeAssist = () => {
    const dock = getAssistDockLocation(layout);
    if (dock === 'right' && viewportWidth <= 900) {
      setResponsiveSecondaryOverride(true);
    } else if (dock === 'left' && isMobile) {
      setResponsivePrimaryOverride(true);
    }
    onUpdateLayout((prev) => showCodeAssist(prev));
  };

  const handleMoveAssistLeft = () => {
    if (isMobile) {
      setResponsivePrimaryOverride(true);
    }
    onUpdateLayout((prev) => moveAssistToContainer(prev, 'primary_sidebar', lastNonAssistLeftViewRef.current));
  };

  const handleMoveAssistRight = () => {
    if (viewportWidth <= 900) {
      setResponsiveSecondaryOverride(true);
    }
    onUpdateLayout((prev) => moveAssistToContainer(prev, 'secondary_sidebar', lastNonAssistLeftViewRef.current));
  };

  const handleRemoveAssistFromRight = () => {
    onUpdateLayout((prev) => removeAssistFromRight(prev));
  };

  const assistDockLocation = getAssistDockLocation(layout);
  const isAssistDockedRight = assistDockLocation === 'right';

  const handleOpenRuntimes = () => {
    if (isMobile) {
      setResponsivePrimaryOverride(true);
    }
    onUpdateLayout((prev) => ({
      ...prev,
      primarySidebar: { ...prev.primarySidebar, visible: true, activeViewId: 'runtimes' },
    }));
  };

  // Available views per container
  const primaryViews = getViewsForContainer('primary_sidebar', layout.viewLocations);
  const secondaryViews = getViewsForContainer('secondary_sidebar', layout.viewLocations);
  const bottomViews = getViewsForContainer('bottom_panel', layout.viewLocations);

  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--background)] text-[var(--foreground)] font-sans"
      data-testid="vscode-mode"
    >
      {/* ── Title Bar ── */}
      {layout.menuBar?.visible !== false ? (
        <WorkbenchTitleBar
          projectName={projectName}
          layoutState={{
            ...layout,
            primarySidebar: {
              ...layout.primarySidebar,
              visible: effectivePrimaryVisible,
            },
            secondarySidebar: {
              ...layout.secondarySidebar,
              visible: effectiveSecondaryVisible,
            },
          }}
          onTogglePrimarySidebar={handleTogglePrimarySidebar}
          onToggleSecondarySidebar={handleToggleSecondarySidebar}
          onToggleBottomPanel={handleToggleBottomPanel}
          onShowLivePreview={handleShowLivePreview}
          onShowCodeAssist={handleShowCodeAssist}
          onMoveAssistLeft={handleMoveAssistLeft}
          onMoveAssistRight={handleMoveAssistRight}
          onRemoveAssistFromRight={handleRemoveAssistFromRight}
          onResetLayout={onResetLayout}
          assistDockLocation={assistDockLocation}
          onApplyPreset={onApplyPreset}
          onOpenCustomizeLayout={() => setIsCustomizeLayoutOpen(true)}
          onOpenQuickOpen={onOpenQuickOpen}
          onOpenCommandPalette={onOpenCommandPalette}
          onOpenSettings={onOpenSettings}
          onOpenProjects={onOpenProjects}
          onExit={onExit}
          webcontainerState={webcontainerState}
          onCloudSync={onCloudSync}
          isCloudSyncing={isCloudSyncing}
          cloudRevision={cloudRevision}
          onOpenShareBadge={onOpenShareBadge}
          onOpenExportShare={onOpenExportShare}
          onSave={onSave}
          onStartDevServer={onStartDevServer}
          onOpenRuntimes={handleOpenRuntimes}
          onStopIdleRuntimes={onStopIdleRuntimes}
          onStopAllRuntimes={onStopAllRuntimes}
          commands={commands}
          onExecuteCommand={onExecuteCommand}
        />
      ) : (
        <div
          className="group relative h-1.5 w-full bg-transparent hover:h-9 hover:bg-[var(--background)] transition-all z-20 overflow-hidden shrink-0"
          title="Hover to reveal Menu Bar"
        >
          <div className="hidden group-hover:block w-full h-full">
            <WorkbenchTitleBar
              projectName={projectName}
              layoutState={{
                ...layout,
                primarySidebar: {
                  ...layout.primarySidebar,
                  visible: effectivePrimaryVisible,
                },
                secondarySidebar: {
                  ...layout.secondarySidebar,
                  visible: effectiveSecondaryVisible,
                },
              }}
              onTogglePrimarySidebar={handleTogglePrimarySidebar}
              onToggleSecondarySidebar={handleToggleSecondarySidebar}
              onToggleBottomPanel={handleToggleBottomPanel}
              onShowLivePreview={handleShowLivePreview}
              onShowCodeAssist={handleShowCodeAssist}
              onMoveAssistLeft={handleMoveAssistLeft}
              onMoveAssistRight={handleMoveAssistRight}
              onRemoveAssistFromRight={handleRemoveAssistFromRight}
              onResetLayout={onResetLayout}
              assistDockLocation={assistDockLocation}
              onApplyPreset={onApplyPreset}
              onOpenCustomizeLayout={() => setIsCustomizeLayoutOpen(true)}
              onOpenQuickOpen={onOpenQuickOpen}
              onOpenCommandPalette={onOpenCommandPalette}
              onOpenSettings={onOpenSettings}
              onOpenProjects={onOpenProjects}
              onExit={onExit}
              webcontainerState={webcontainerState}
              onCloudSync={onCloudSync}
              isCloudSyncing={isCloudSyncing}
              cloudRevision={cloudRevision}
              onOpenShareBadge={onOpenShareBadge}
              onOpenExportShare={onOpenExportShare}
              onSave={onSave}
              onStartDevServer={onStartDevServer}
              onOpenRuntimes={handleOpenRuntimes}
              onStopIdleRuntimes={onStopIdleRuntimes}
              onStopAllRuntimes={onStopAllRuntimes}
              commands={commands}
              onExecuteCommand={onExecuteCommand}
            />
          </div>
        </div>
      )}

      {/* ── Multi-Project Tab Bar (optional slot) ── */}
      {projectTabBar}

      {/* ── Non-blocking Workspace Banner (optional slot) ── */}
      {banner}

      {/* ── Main Workbench Body with Modern VS Code Card Grid & Gaps ── */}
      <div className={`flex min-h-0 flex-1 overflow-hidden relative bg-[#181818] ${
        isCompactMobile
          ? 'flex-col-reverse'
          : layout.primarySidebarPosition === 'right'
            ? 'flex-row-reverse'
            : 'flex-row'
      }`}>
        {/* Fixed Activity Bar (vertical rail >= 640px, compact bottom bar < 640px) */}
        {layout.activityBar?.visible !== false && (
          <WorkbenchActivityBar
            orientation={isCompactMobile ? 'horizontal' : 'vertical'}
            activeViewId={layout.primarySidebar.activeViewId}
            isSidebarOpen={effectivePrimaryVisible}
            assistDockLocation={assistDockLocation}
            isSecondaryAssistActive={effectiveSecondaryVisible && layout.secondarySidebar.activeViewId === 'code-assist'}
            onSelectView={(vid) => {
              // BUG-003: Clicking GB Assist in the LEFT Activity Bar ALWAYS opens/focuses GB Assist in the LEFT sidebar,
              // even if it was previously docked right (moving it left and restoring Preview on the right).
              if (vid === 'code-assist' && isAssistDockedRight) {
                handleMoveAssistLeft();
                return;
              }

              if (isMobile) {
                if (effectivePrimaryVisible && layout.primarySidebar.activeViewId === vid) {
                  setResponsivePrimaryOverride(false);
                } else {
                  setResponsivePrimaryOverride(true);
                  onUpdateLayout((prev) => ({
                    ...prev,
                    primarySidebar: { ...prev.primarySidebar, activeViewId: vid },
                  }));
                }
                return;
              }

              onUpdateLayout((prev) => {
                // If already visible and clicked again, toggle visibility
                if (prev.primarySidebar.visible && prev.primarySidebar.activeViewId === vid) {
                  return {
                    ...prev,
                    primarySidebar: {
                      ...prev.primarySidebar,
                      visible: false,
                    },
                  };
                }
                return {
                  ...prev,
                  primarySidebar: {
                    ...prev.primarySidebar,
                    visible: true,
                    activeViewId: vid,
                  },
                };
              });
            }}
            onToggleTerminal={handleToggleBottomPanel}
            isTerminalOpen={layout.bottomPanel.visible}
            dirtyCount={dirtyCount}
            activeRuntimeCount={runtimeSummary?.activeSessionCount ?? 0}
            runtimeConflictCount={runtimeSummary?.conflictCount ?? 0}
            isCodeAssistGenerating={isCodeAssistGenerating}
            onOpenSettings={onOpenSettings}
            onOpenSnapshots={onOpenSnapshots}
            onOpenVoiceCommands={onOpenVoiceCommands}
            onResetContainer={onResetContainer}
            onOpenCommandPalette={onOpenCommandPalette}
          />
        )}

        {/* Floating/Card Grid Container with subtle spacing matching vscode.dev */}
        <div className="flex min-h-0 min-w-0 flex-1 p-1 gap-1 overflow-hidden relative bg-[#181818]">
          {/* Mobile Backdrop Overlay (Primary or Secondary Sidebar) */}
          {isMobile && (effectivePrimaryVisible || effectiveSecondaryVisible) && (
            <div
              className="fixed inset-0 bg-black/60 z-30 transition-opacity backdrop-blur-[1px]"
              onClick={() => {
                if (effectivePrimaryVisible) setResponsivePrimaryOverride(false);
                if (effectiveSecondaryVisible) {
                  setResponsiveSecondaryOverride(false);
                  restoreFocusAfterSecondaryOverlay();
                }
              }}
              aria-hidden="true"
            />
          )}

          {/* Primary Sidebar (Left) */}
          <WorkbenchPrimarySidebar
            width={layout.primarySidebar.width}
            visible={effectivePrimaryVisible}
            isOverlay={isMobile}
            activeViewId={layout.primarySidebar.activeViewId}
            availableViews={primaryViews}
            onSelectView={(vid) => {
              onUpdateLayout((prev) => ({
                ...prev,
                primarySidebar: { ...prev.primarySidebar, activeViewId: vid },
              }));
            }}
            onMoveView={handleMoveView}
            onClose={() => {
              if (isMobile) {
                setResponsivePrimaryOverride(false);
              } else {
                onUpdateLayout((prev) => ({
                  ...prev,
                  primarySidebar: { ...prev.primarySidebar, visible: false },
                }));
              }
            }}
            onResize={(newWidth) => {
              onUpdateLayout((prev) => ({
                ...prev,
                primarySidebar: { ...prev.primarySidebar, width: newWidth },
              }));
            }}
            renderViewContent={(vid) => renderViewContent(vid, 'primary_sidebar')}
          />

          {/* Center: Editor Area + Docked Bottom Panel */}
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden gap-1">
            {/* Editor Area Card */}
            <div
              className={`min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-[#2b2b2b] bg-[#1f1f1f] shadow-sm ${
                layout.bottomPanel.visible && layout.bottomPanel.isMaximized ? 'hidden' : 'flex'
              }`}
            >
              <WorkbenchEditorArea
                {...editorAreaProps}
                isCenteredLayout={Boolean(layout.modes?.centeredLayout)}
              />
            </div>

            {/* Bottom Panel Card */}
            <WorkbenchBottomPanel
              panelAlignment={layout.panelAlignment ?? 'center'}
              height={layout.bottomPanel.height}
              visible={layout.bottomPanel.visible}
              isMaximized={layout.bottomPanel.isMaximized}
              activeViewId={layout.bottomPanel.activeViewId}
              availableViews={bottomViews}
              onSelectView={(vid) => {
                onUpdateLayout((prev) => ({
                  ...prev,
                  bottomPanel: { ...prev.bottomPanel, activeViewId: vid },
                }));
              }}
              onMoveView={handleMoveView}
              onToggleMaximize={() => {
                onUpdateLayout((prev) => ({
                  ...prev,
                  bottomPanel: { ...prev.bottomPanel, isMaximized: !prev.bottomPanel.isMaximized },
                }));
              }}
              onClose={() => {
                onUpdateLayout((prev) => ({
                  ...prev,
                  bottomPanel: { ...prev.bottomPanel, visible: false },
                }));
              }}
              onResize={(newHeight) => {
                onUpdateLayout((prev) => ({
                  ...prev,
                  bottomPanel: { ...prev.bottomPanel, height: newHeight },
                }));
              }}
              renderViewContent={(vid) => renderViewContent(vid, 'bottom_panel')}
              diagnostics={diagnostics}
              onNewTerminal={onNewTerminal}
              onToggleSplitTerminal={onToggleSplitTerminal}
            />
          </div>

          {/* Secondary Sidebar (Right) */}
          <WorkbenchSecondarySidebar
            width={layout.secondarySidebar.width}
            visible={effectiveSecondaryVisible}
            isOverlay={isMobile}
            activeViewId={layout.secondarySidebar.activeViewId}
            availableViews={secondaryViews}
            isAssistDockedRight={isAssistDockedRight}
            onSelectView={(vid) => {
              onUpdateLayout((prev) => ({
                ...prev,
                secondarySidebar: { ...prev.secondarySidebar, activeViewId: vid },
              }));
            }}
            onMoveView={handleMoveView}
            onRemoveAssistFromRight={handleRemoveAssistFromRight}
            onClose={() => {
              if (viewportWidth <= 900) {
                setResponsiveSecondaryOverride(false);
                restoreFocusAfterSecondaryOverlay();
              } else {
                onUpdateLayout((prev) => ({
                  ...prev,
                  secondarySidebar: { ...prev.secondarySidebar, visible: false },
                }));
              }
            }}
            onResize={(newWidth) => {
              if (isMobile) return;
              onUpdateLayout((prev) => ({
                ...prev,
                secondarySidebar: { ...prev.secondarySidebar, width: newWidth },
              }));
            }}
            renderViewContent={(vid) => renderViewContent(vid, 'secondary_sidebar')}
          />
        </div>
      </div>

      {/* ── Status Bar ── */}
      {layout.statusBar?.visible !== false && (
      <WorkbenchStatusBar
        isTerminalOpen={layout.bottomPanel.visible}
        onToggleTerminal={handleToggleBottomPanel}
        onOpenProblems={() => {
          onUpdateLayout((prev) => ({
            ...prev,
            bottomPanel: { ...prev.bottomPanel, visible: true, activeViewId: 'problems' },
          }));
        }}
        onOpenRuntimes={handleOpenRuntimes}
        runtimeSummary={runtimeSummary}
        diagnostics={diagnostics}
        activeLanguage={activeLanguage}
        cursor={cursor}
        dirtyCount={dirtyCount}
        currentPreset={layout.currentPreset}
        webcontainerState={webcontainerState}
      />
      )}

      {/* ── Customize Layout Modal ── */}
      <CustomizeLayoutModal
        isOpen={isCustomizeLayoutOpen}
        onClose={() => setIsCustomizeLayoutOpen(false)}
        layoutState={layout}
        onUpdateLayout={onUpdateLayout}
        onResetLayout={onResetLayout}
      />
    </div>
  );
};
