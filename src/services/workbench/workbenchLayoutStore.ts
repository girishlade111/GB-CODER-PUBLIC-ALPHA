import type {
  WorkbenchLayoutState,
  LayoutPresetId,
  ContainerId,
  ViewId,
  WorkbenchSettings,
  EditorGroupState,
} from './workbenchTypes.ts';
import { WORKBENCH_VIEWS, isViewAllowedInContainer } from './workbenchViewRegistry.ts';
import { readViewState } from '../vscodeWorkspaceStore.ts';

export const WORKBENCH_STORAGE_KEY = 'gb-coder-workbench-layout-v2';

export const DEFAULT_WORKBENCH_SETTINGS: WorkbenchSettings = {
  fontSize: 13,
  lineHeight: 20,
  wordWrap: false,
  minimap: true,
  tabSize: 2,
  terminalFontSize: 13,
  density: 'comfortable',
};

export const DEFAULT_VIEW_LOCATIONS: Record<ViewId, ContainerId> = {
  explorer: 'primary_sidebar',
  'code-assist': 'primary_sidebar',
  search: 'primary_sidebar',
  'source-control': 'primary_sidebar',
  packages: 'primary_sidebar',
  runtimes: 'primary_sidebar',
  database: 'primary_sidebar',
  preview: 'secondary_sidebar',
  terminal: 'bottom_panel',
  problems: 'bottom_panel',
  output: 'bottom_panel',
  ports: 'bottom_panel',
};

export function createDefaultWorkbenchLayout(): WorkbenchLayoutState {
  // Check legacy view state for open tabs
  const legacyViewState = readViewState();
  const initialOpenPaths = legacyViewState.openPaths.length > 0 ? legacyViewState.openPaths : [];
  const initialActivePath = legacyViewState.activePath ?? initialOpenPaths[0] ?? null;

  return {
    version: 2,
    primarySidebar: {
      visible: true,
      width: 280,
      activeViewId: 'code-assist', // Default: GB Assist
    },
    secondarySidebar: {
      visible: true,
      width: 360,
      activeViewId: 'preview', // Default: Live Preview
    },
    bottomPanel: {
      visible: true,
      height: 240,
      activeViewId: 'terminal', // Default: Terminal
      isMaximized: false,
    },
    viewLocations: { ...DEFAULT_VIEW_LOCATIONS },
    editorLayout: {
      mode: 'single',
      splitDirection: 'vertical',
      splitRatio: 50,
      groups: [
        {
          id: 'group-1',
          openPaths: initialOpenPaths,
          activePath: initialActivePath,
        },
      ],
      activeGroupId: 'group-1',
    },
    currentPreset: 'DEFAULT',
    settings: { ...DEFAULT_WORKBENCH_SETTINGS },
    menuBar: { visible: true },
    activityBar: { visible: true },
    secondaryActivityBar: { visible: false },
    statusBar: { visible: true },
    primarySidebarPosition: 'left',
    panelAlignment: 'center',
    quickInputPosition: 'center',
    modes: {
      zenMode: false,
      centeredLayout: false,
    },
  };
}

function clampDimension(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  if (value < min || value > max) return fallback;
  return value;
}

function isValidNonAssistPrimaryView(viewId: unknown): viewId is ViewId {
  if (typeof viewId !== 'string') return false;
  if (viewId === 'code-assist') return false;
  return Boolean(WORKBENCH_VIEWS[viewId as ViewId]) && isViewAllowedInContainer(viewId as ViewId, 'primary_sidebar');
}

export function getAssistDockLocation(layout: Pick<WorkbenchLayoutState, 'viewLocations'>): 'left' | 'right' {
  return layout.viewLocations?.['code-assist'] === 'secondary_sidebar' ? 'right' : 'left';
}

export function normalizeWorkbenchLayout(state: WorkbenchLayoutState): WorkbenchLayoutState {
  const viewLocations: Record<ViewId, ContainerId> = { ...DEFAULT_VIEW_LOCATIONS };
  if (state.viewLocations && typeof state.viewLocations === 'object') {
    for (const [key, container] of Object.entries(state.viewLocations)) {
      const viewId = key as ViewId;
      const targetContainer = container as ContainerId;
      if (WORKBENCH_VIEWS[viewId] && isViewAllowedInContainer(viewId, targetContainer)) {
        viewLocations[viewId] = targetContainer;
      }
    }
  }

  // GB Assist may only be docked in left (primary_sidebar) or right (secondary_sidebar)
  const assistContainer: 'primary_sidebar' | 'secondary_sidebar' =
    viewLocations['code-assist'] === 'secondary_sidebar' ? 'secondary_sidebar' : 'primary_sidebar';
  viewLocations['code-assist'] = assistContainer;

  // Live Preview must always remain reachable on the secondary sidebar
  if (
    viewLocations.preview !== 'secondary_sidebar' &&
    !isViewAllowedInContainer('preview', viewLocations.preview)
  ) {
    viewLocations.preview = 'secondary_sidebar';
  }

  let primaryActiveViewId: ViewId =
    state.primarySidebar?.activeViewId &&
    WORKBENCH_VIEWS[state.primarySidebar.activeViewId] &&
    isViewAllowedInContainer(state.primarySidebar.activeViewId, 'primary_sidebar')
      ? state.primarySidebar.activeViewId
      : 'explorer';

  let secondaryActiveViewId: ViewId =
    state.secondarySidebar?.activeViewId &&
    WORKBENCH_VIEWS[state.secondarySidebar.activeViewId] &&
    isViewAllowedInContainer(state.secondarySidebar.activeViewId, 'secondary_sidebar')
      ? state.secondarySidebar.activeViewId
      : 'preview';

  const bottomActiveViewId: ViewId =
    state.bottomPanel?.activeViewId &&
    WORKBENCH_VIEWS[state.bottomPanel.activeViewId] &&
    isViewAllowedInContainer(state.bottomPanel.activeViewId, 'bottom_panel')
      ? state.bottomPanel.activeViewId
      : 'terminal';

  const secondaryVisible =
    typeof state.secondarySidebar?.visible === 'boolean' ? state.secondarySidebar.visible : true;

  // Enforce single docking ownership for GB Assist
  if (assistContainer === 'secondary_sidebar') {
    if (primaryActiveViewId === 'code-assist') {
      primaryActiveViewId = 'explorer';
    }
    // Hidden right panel should not retain a stale active assistant on reload
    if (!secondaryVisible && secondaryActiveViewId === 'code-assist') {
      secondaryActiveViewId = 'preview';
    }
  } else if (secondaryActiveViewId === 'code-assist') {
    secondaryActiveViewId = 'preview';
  }

  return {
    ...state,
    version: 2,
    viewLocations,
    primarySidebar: {
      visible:
        typeof state.primarySidebar?.visible === 'boolean' ? state.primarySidebar.visible : true,
      width: clampDimension(state.primarySidebar?.width, 180, 600, 280),
      activeViewId: primaryActiveViewId,
    },
    secondarySidebar: {
      visible: secondaryVisible,
      width: clampDimension(state.secondarySidebar?.width, 240, 800, 360),
      activeViewId: secondaryActiveViewId,
    },
    bottomPanel: {
      visible: typeof state.bottomPanel?.visible === 'boolean' ? state.bottomPanel.visible : true,
      height: clampDimension(state.bottomPanel?.height, 96, 800, 240),
      activeViewId: bottomActiveViewId,
      isMaximized: Boolean(state.bottomPanel?.isMaximized),
    },
  };
}

export function moveAssistToContainer(
  layout: WorkbenchLayoutState,
  targetContainer: 'primary_sidebar' | 'secondary_sidebar',
  fallbackLeftViewId?: ViewId
): WorkbenchLayoutState {
  const nextLocations: Record<ViewId, ContainerId> = {
    ...layout.viewLocations,
    'code-assist': targetContainer,
    preview: 'secondary_sidebar',
  };

  if (targetContainer === 'secondary_sidebar') {
    const nextLeftView: ViewId =
      layout.primarySidebar.activeViewId !== 'code-assist'
        ? layout.primarySidebar.activeViewId
        : isValidNonAssistPrimaryView(fallbackLeftViewId)
          ? fallbackLeftViewId
          : 'explorer';

    return normalizeWorkbenchLayout({
      ...layout,
      viewLocations: nextLocations,
      primarySidebar: {
        ...layout.primarySidebar,
        activeViewId: nextLeftView,
      },
      secondarySidebar: {
        ...layout.secondarySidebar,
        visible: true,
        activeViewId: 'code-assist',
      },
    });
  }

  return normalizeWorkbenchLayout({
    ...layout,
    viewLocations: nextLocations,
    primarySidebar: {
      ...layout.primarySidebar,
      visible: true,
      activeViewId: 'code-assist',
    },
    secondarySidebar: {
      ...layout.secondarySidebar,
      activeViewId:
        layout.secondarySidebar.activeViewId === 'code-assist'
          ? 'preview'
          : layout.secondarySidebar.activeViewId,
    },
  });
}

export function showLivePreview(layout: WorkbenchLayoutState): WorkbenchLayoutState {
  return normalizeWorkbenchLayout({
    ...layout,
    viewLocations: {
      ...layout.viewLocations,
      preview: 'secondary_sidebar',
    },
    secondarySidebar: {
      ...layout.secondarySidebar,
      visible: true,
      activeViewId: 'preview',
    },
    modes: layout.modes ? { ...layout.modes, zenMode: false } : undefined,
  });
}

export function showCodeAssist(layout: WorkbenchLayoutState): WorkbenchLayoutState {
  const dock = getAssistDockLocation(layout);
  if (dock === 'right') {
    return normalizeWorkbenchLayout({
      ...layout,
      secondarySidebar: {
        ...layout.secondarySidebar,
        visible: true,
        activeViewId: 'code-assist',
      },
      modes: layout.modes ? { ...layout.modes, zenMode: false } : undefined,
    });
  }
  return normalizeWorkbenchLayout({
    ...layout,
    primarySidebar: {
      ...layout.primarySidebar,
      visible: true,
      activeViewId: 'code-assist',
    },
    modes: layout.modes ? { ...layout.modes, zenMode: false } : undefined,
  });
}

export function removeAssistFromRight(layout: WorkbenchLayoutState): WorkbenchLayoutState {
  return normalizeWorkbenchLayout({
    ...layout,
    viewLocations: {
      ...layout.viewLocations,
      'code-assist': 'primary_sidebar',
      preview: 'secondary_sidebar',
    },
    secondarySidebar: {
      ...layout.secondarySidebar,
      visible: true,
      activeViewId: 'preview',
    },
  });
}

export function closeCodeAssist(
  layout: WorkbenchLayoutState,
  containerId: 'primary_sidebar' | 'secondary_sidebar',
  fallbackLeftViewId?: ViewId
): WorkbenchLayoutState {
  if (containerId === 'secondary_sidebar') {
    return removeAssistFromRight(layout);
  }
  const nextLeftView: ViewId = isValidNonAssistPrimaryView(fallbackLeftViewId)
    ? fallbackLeftViewId
    : 'explorer';
  return normalizeWorkbenchLayout({
    ...layout,
    primarySidebar: {
      ...layout.primarySidebar,
      activeViewId: nextLeftView,
    },
  });
}

export function resetPanelLayout(current: WorkbenchLayoutState): WorkbenchLayoutState {
  return normalizeWorkbenchLayout({
    ...current,
    currentPreset: 'DEFAULT',
    primarySidebar: {
      visible: true,
      width: 280,
      activeViewId: 'explorer',
    },
    secondarySidebar: {
      visible: true,
      width: 360,
      activeViewId: 'preview',
    },
    bottomPanel: {
      ...current.bottomPanel,
      visible: true,
      height: 240,
      activeViewId: 'terminal',
      isMaximized: false,
    },
    viewLocations: { ...DEFAULT_VIEW_LOCATIONS },
    menuBar: { visible: true },
    activityBar: { visible: true },
    secondaryActivityBar: { visible: false },
    statusBar: { visible: true },
    primarySidebarPosition: 'left',
    panelAlignment: 'center',
    quickInputPosition: 'center',
    modes: {
      zenMode: false,
      centeredLayout: false,
    },
  });
}

export const WORKBENCH_PRESETS: Record<LayoutPresetId, (current: WorkbenchLayoutState) => WorkbenchLayoutState> = {
  DEFAULT: (current) =>
    normalizeWorkbenchLayout({
      ...current,
      currentPreset: 'DEFAULT',
      viewLocations: {
        ...current.viewLocations,
        'code-assist': 'primary_sidebar',
        preview: 'secondary_sidebar',
      },
      primarySidebar: {
        ...current.primarySidebar,
        visible: true,
        width: 280,
        activeViewId: 'code-assist',
      },
      secondarySidebar: {
        ...current.secondarySidebar,
        visible: true,
        width: 360,
        activeViewId: 'preview',
      },
      bottomPanel: {
        ...current.bottomPanel,
        visible: true,
        height: 240,
        activeViewId: 'terminal',
        isMaximized: false,
      },
    }),
  FOCUS: (current) => ({
    ...current,
    currentPreset: 'FOCUS',
    primarySidebar: {
      ...current.primarySidebar,
      visible: false,
    },
    secondarySidebar: {
      ...current.secondarySidebar,
      visible: false,
    },
    bottomPanel: {
      ...current.bottomPanel,
      visible: false,
    },
  }),
  PREVIEW_FOCUSED: (current) =>
    normalizeWorkbenchLayout({
      ...current,
      currentPreset: 'PREVIEW_FOCUSED',
      viewLocations: {
        ...current.viewLocations,
        preview: 'secondary_sidebar',
      },
      primarySidebar: {
        ...current.primarySidebar,
        visible: false,
      },
      secondarySidebar: {
        ...current.secondarySidebar,
        visible: true,
        width: 580,
        activeViewId: 'preview',
      },
      bottomPanel: {
        ...current.bottomPanel,
        visible: false,
      },
    }),
  AI_WORKFLOW: (current) =>
    normalizeWorkbenchLayout({
      ...current,
      currentPreset: 'AI_WORKFLOW',
      viewLocations: {
        ...current.viewLocations,
        'code-assist': 'primary_sidebar',
      },
      primarySidebar: {
        ...current.primarySidebar,
        visible: true,
        width: 420,
        activeViewId: 'code-assist',
      },
      secondarySidebar: {
        ...current.secondarySidebar,
        visible: false,
      },
      bottomPanel: {
        ...current.bottomPanel,
        visible: false,
      },
    }),
  TERMINAL_FOCUSED: (current) => ({
    ...current,
    currentPreset: 'TERMINAL_FOCUSED',
    primarySidebar: {
      ...current.primarySidebar,
      visible: false,
    },
    secondarySidebar: {
      ...current.secondarySidebar,
      visible: false,
    },
    bottomPanel: {
      ...current.bottomPanel,
      visible: true,
      height: 440,
      activeViewId: 'terminal',
      isMaximized: false,
    },
  }),
};

export function loadWorkbenchLayout(): WorkbenchLayoutState {
  if (typeof window === 'undefined') {
    return createDefaultWorkbenchLayout();
  }

  try {
    const raw = window.localStorage.getItem(WORKBENCH_STORAGE_KEY);
    if (!raw) return createDefaultWorkbenchLayout();

    const parsed = JSON.parse(raw) as Partial<WorkbenchLayoutState>;
    if (parsed.version !== 2) {
      return createDefaultWorkbenchLayout();
    }

    const defaults = createDefaultWorkbenchLayout();

    // Reconcile view locations: ensure valid containers
    const viewLocations: Record<ViewId, ContainerId> = { ...defaults.viewLocations };
    if (parsed.viewLocations && typeof parsed.viewLocations === 'object') {
      for (const [key, container] of Object.entries(parsed.viewLocations)) {
        const viewId = key as ViewId;
        const targetContainer = container as ContainerId;
        if (WORKBENCH_VIEWS[viewId] && isViewAllowedInContainer(viewId, targetContainer)) {
          viewLocations[viewId] = targetContainer;
        }
      }
    }

    return normalizeWorkbenchLayout({
      version: 2,
      primarySidebar: {
        visible: typeof parsed.primarySidebar?.visible === 'boolean' ? parsed.primarySidebar.visible : defaults.primarySidebar.visible,
        width: clampDimension(parsed.primarySidebar?.width, 180, 600, defaults.primarySidebar.width),
        activeViewId: (parsed.primarySidebar?.activeViewId && WORKBENCH_VIEWS[parsed.primarySidebar.activeViewId])
          ? parsed.primarySidebar.activeViewId
          : defaults.primarySidebar.activeViewId,
      },
      secondarySidebar: {
        visible: typeof parsed.secondarySidebar?.visible === 'boolean' ? parsed.secondarySidebar.visible : defaults.secondarySidebar.visible,
        width: clampDimension(parsed.secondarySidebar?.width, 240, 800, defaults.secondarySidebar.width),
        activeViewId: (parsed.secondarySidebar?.activeViewId && WORKBENCH_VIEWS[parsed.secondarySidebar.activeViewId])
          ? parsed.secondarySidebar.activeViewId
          : defaults.secondarySidebar.activeViewId,
      },
      bottomPanel: {
        visible: typeof parsed.bottomPanel?.visible === 'boolean' ? parsed.bottomPanel.visible : defaults.bottomPanel.visible,
        height: clampDimension(parsed.bottomPanel?.height, 96, 800, defaults.bottomPanel.height),
        activeViewId: (parsed.bottomPanel?.activeViewId && WORKBENCH_VIEWS[parsed.bottomPanel.activeViewId])
          ? parsed.bottomPanel.activeViewId
          : defaults.bottomPanel.activeViewId,
        isMaximized: Boolean(parsed.bottomPanel?.isMaximized),
      },
      viewLocations,
      editorLayout: {
        mode: parsed.editorLayout?.mode === 'split' ? 'split' : 'single',
        splitDirection: parsed.editorLayout?.splitDirection === 'horizontal' ? 'horizontal' : 'vertical',
        splitRatio: typeof parsed.editorLayout?.splitRatio === 'number' && Number.isFinite(parsed.editorLayout.splitRatio) ? parsed.editorLayout.splitRatio : 50,
        groups: Array.isArray(parsed.editorLayout?.groups) && parsed.editorLayout!.groups.length > 0
          ? (parsed.editorLayout!.groups as [EditorGroupState, EditorGroupState?])
          : defaults.editorLayout.groups,
        activeGroupId: parsed.editorLayout?.activeGroupId ?? 'group-1',
      },
      currentPreset: (parsed.currentPreset && WORKBENCH_PRESETS[parsed.currentPreset])
        ? parsed.currentPreset
        : 'DEFAULT',
      settings: {
        ...DEFAULT_WORKBENCH_SETTINGS,
        ...(parsed.settings || {}),
      },
      menuBar: {
        visible: typeof parsed.menuBar?.visible === 'boolean' ? parsed.menuBar.visible : true,
      },
      activityBar: {
        visible: typeof parsed.activityBar?.visible === 'boolean' ? parsed.activityBar.visible : true,
      },
      secondaryActivityBar: {
        visible: typeof parsed.secondaryActivityBar?.visible === 'boolean' ? parsed.secondaryActivityBar.visible : false,
      },
      statusBar: {
        visible: typeof parsed.statusBar?.visible === 'boolean' ? parsed.statusBar.visible : true,
      },
      primarySidebarPosition: parsed.primarySidebarPosition === 'right' ? 'right' : 'left',
      panelAlignment: (typeof parsed.panelAlignment === 'string' && ['left', 'right', 'center', 'justify'].includes(parsed.panelAlignment)) ? (parsed.panelAlignment as WorkbenchLayoutState['panelAlignment']) : 'center',
      quickInputPosition: parsed.quickInputPosition === 'top' ? 'top' : 'center',
      modes: {
        zenMode: Boolean(parsed.modes?.zenMode),
        centeredLayout: Boolean(parsed.modes?.centeredLayout),
      },
    });
  } catch (error) {
    console.warn('[Workbench] Failed to load persisted workbench layout, falling back to default:', error);
    return createDefaultWorkbenchLayout();
  }
}

export function saveWorkbenchLayout(state: WorkbenchLayoutState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(WORKBENCH_STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    console.warn('[Workbench] Failed to persist workbench layout:', error);
  }
}
