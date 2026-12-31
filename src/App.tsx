import React, {
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  Suspense,
} from 'react';
/*
 * `lazyWithRecovery` rather than React's `lazy`: a hashed chunk that no longer
 * exists on the server (because a new version was deployed while this tab stayed
 * open) otherwise fails with an unactionable "Failed to fetch dynamically
 * imported module". See src/utils/loadChunk.ts.
 */
import { lazyWithRecovery, loadChunk } from './utils/loadChunk';
// Phase 1: Critical components - loaded immediately (not lazy)
import NavigationBar from './components/NavigationBar';
import LazyFallback from './components/ui/LazyFallback';
import DropZoneOverlay from './components/DropZoneOverlay';
import { useImportDrop } from './hooks/useImportDrop';
/*
 * VS Code mode's route and its persistence layer.
 *
 * Both are imported eagerly, and deliberately: the very first render has to know
 * whether the URL addresses VS Code mode. Neither module names anything
 * from the full-stack feature, so this does not pull that chunk into the initial
 * payload — `npm run verify:bundle` enforces that.
 */
import {
  COLLECTIONS_ROUTE,
  DashboardSection,
  PROJECTS_ROUTE,
  VSCODE_ROUTE,
  collectionDetailUrl,
  getDashboardSection,
  isVSCodeModePath,
  navigateReplace,
  navigateTo,
  parseAppRoute,
  projectIdeUrl,
  publicCollectionUrl,
  routeForDashboardSection,
  type ParsedDirectGitHubRoute,
} from './utils/appRoutes';
import {
  clearWorkspace,
  loadWorkspace,
  saveWorkspace,
  STORAGE_WARNING_EVENT,
  StorageWarningDetail,
} from './services/vscodeWorkspaceStore';
import {
  addOrFocusOpenProject,
  loadMultiProjectSettings,
  loadMultiProjectWorkspace,
  readProjectTabViewState,
  reconcileOpenProjects,
  removeOpenProject,
  saveMultiProjectWorkspace,
  workspaceSessionRegistry,
  writeProjectTabViewState,
  type MultiProjectWorkspaceSettings,
} from './services/workspace/multiProjectWorkspaceStore';
import type { ResourceSnapshot } from './services/runtime/runtimeScheduler';
import { detachProjectMonacoEditors, disposeProjectMonacoModels } from './utils/monacoModelUri';
import { diagnosticsService } from './services/diagnostics/diagnosticsService';
/*
 * The project layer. Eager for the same reason as the route helpers: the first
 * render has to know whether a project is active, because that decides between
 * the dashboard and an editor. None of it names anything from the full-stack
 * feature, so the initial payload is unaffected.
 */
import { isGuestProjectId } from './services/guest/guestIdentity';
import {
  FileSnapshot,
  ProjectRecord,
  createProject as createProjectRecord,
  deleteProject as deleteProjectRecord,
  getProject,
  listProjects,
  readActiveProjectId,
  readProjectFiles,
  readProjectFilesStrict,
  sanitizeFolderPaths,
  saveProjectFiles,
  saveProjectFolders,
  snapshotOf,
  suggestProjectName,
  touchProject,
  updateProject,
  writeActiveProjectId,
} from './services/projects/projectDatabase';
import {
  convertLegacyPlainFilesToWorkspace,
  downloadLegacyProjectZip,
  downloadPortableStaticEditorBackup,
  isLegacyPlainProject,
  migrateLegacyProjectToVSCode,
} from './services/projects/legacyProjectMigration';
import { storagePersistenceService } from './services/storagePersistenceService';
/*
 * Not lazy, deliberately. The dashboard is the first screen on a cold start, so
 * deferring it would trade a smaller bundle for a spinner on the one view
 * everybody sees first.
 */
import ProjectDashboard from './components/projects/ProjectDashboard';
import ProjectNotAvailable from './components/projects/ProjectNotAvailable';
/*
 * Type-only imports from the lazy import chunk. `import type` is erased during
 * compilation, so naming these types does not create a runtime dependency and
 * the chunk stays out of the initial bundle.
 */
import type { ImportPlan as ImportPlanType } from './services/import/importEngine';
import type { DetectedProjectKind as DetectedKind } from './services/import/projectDetection';

// ===== NEW FEATURES IMPORTS =====
import { Toaster, toast } from 'react-hot-toast';
import type { DiffFile } from './components/AiDiffModal';

// Lazy-loaded modal components (only shown when their show* state is true)
const AiDiffModal = lazyWithRecovery(() => import('./components/AiDiffModal'));
const VoiceCommandPanel = lazyWithRecovery(() => import('./components/VoiceCommandPanel'));
const TemplateSelectorModal = lazyWithRecovery(() => import('./components/TemplateSelectorModal'));
const AuthCallback = lazyWithRecovery(() => import('./components/auth/AuthCallback'));
const DirectGitHubImportPage = lazyWithRecovery(
  () => import('./components/github/DirectGitHubImportPage'),
  'GitHub repository import',
);

const ImportModal = lazyWithRecovery(() => import('./components/ImportModal'));
const PreviewSharePage = lazyWithRecovery(() => import('./components/PreviewSharePage'));
const LivePreviewPopoutPage = lazyWithRecovery(
  () => import('./components/preview/LivePreviewPopoutPage'),
  'Live preview popout',
);
const ImportReviewModal = lazyWithRecovery(() => import('./components/ImportReviewModal'));
import type { ImportConfirmationPayload } from './components/ImportReviewModal';
const NewProjectModal = lazyWithRecovery(() => import('./components/projects/NewProjectModal'));
import type {
  NewProjectCreationTab,
  NewProjectSubmitPayload,
} from './components/projects/NewProjectModal';
import type { FrameworkStarterSpec } from './components/projects/dashboardTemplatesSummary';
import type { CodeTemplate, RemoteLoadProgress, TemplatePayload } from './services/templates/unifiedTemplateRegistry';
import {
  DEFAULT_STARTER_CSS,
  DEFAULT_STARTER_HTML,
  DEFAULT_STARTER_JS,
} from './services/templates/starters/defaultWebStarter';

/*
 * The full-stack feature (VS Code mode) behind ONE dynamic import. It is a
 * separate chunk from both the core editor and the import/detection chunk, and
 * is only rendered after a detected full-stack project is confirmed.
 */
const VSCodeMode = lazyWithRecovery(
  () =>
    import('./features/fullstack/fullstackFeature').then((module) => ({
      default: module.VSCodeMode,
    })),
  'Full-stack editor mode',
);

// Phase 2: High priority - lazy loaded after initial render
// (EnhancedConsole is used inside TabbedRightPanel, not here directly)

// Phase 3: Deferred - lazy loaded after high priority components
const AboutPage = lazyWithRecovery(() => import('./components/pages/AboutPage'));
const DocumentationPage = lazyWithRecovery(() => import('./components/pages/DocumentationPage'));
const PrivacyPolicyPage = lazyWithRecovery(() => import('./components/pages/PrivacyPolicyPage'));
const TermsOfServicePage = lazyWithRecovery(() => import('./components/pages/TermsOfServicePage'));
const CookiePolicyPage = lazyWithRecovery(() => import('./components/pages/CookiePolicyPage'));
const DisclaimerPage = lazyWithRecovery(() => import('./components/pages/DisclaimerPage'));
const ContactPage = lazyWithRecovery(() => import('./components/pages/ContactPage'));
const ExternalLibraryManager = lazyWithRecovery(() => import('./components/ExternalLibraryManager'));
const CodeHistoryPage = lazyWithRecovery(() => import('./components/history/CodeHistoryPage'));
import {
  isSupportedHistoryLanguage,
  type CodeFile as CodeHistoryFile,
} from './components/history/codeHistoryUtils';
const KeyboardShortcutsHelp = lazyWithRecovery(() => import('./components/KeyboardShortcutsHelp'));
const CommandPalette = lazyWithRecovery(() => import('./components/CommandPalette'));
const ProjectTabBar = lazyWithRecovery(() => import('./components/workbench/ProjectTabBar'));
const CloseProjectConfirmModal = lazyWithRecovery(
  () => import('./components/workbench/CloseProjectConfirmModal'),
);
const WorkspaceRestorePrompt = lazyWithRecovery(
  () => import('./components/workbench/WorkspaceRestorePrompt'),
);
const WorkspaceResourcePanel = lazyWithRecovery(
  () => import('./components/workbench/WorkspaceResourcePanel'),
);
const ProjectEnvCredentialsModal = lazyWithRecovery(
  () => import('./components/workbench/ProjectEnvCredentialsModal'),
);
const GuestSessionBanner = lazyWithRecovery(
  () => import('./components/guest/GuestSessionBanner'),
);
const StartGuestSessionModal = lazyWithRecovery(
  () => import('./components/guest/GuestSessionModals').then((m) => ({ default: m.StartGuestSessionModal })),
);
const SaveGuestProjectModal = lazyWithRecovery(
  () => import('./components/guest/GuestSessionModals').then((m) => ({ default: m.SaveGuestProjectModal })),
);
const EndGuestSessionModal = lazyWithRecovery(
  () => import('./components/guest/GuestSessionModals').then((m) => ({ default: m.EndGuestSessionModal })),
);
import {
  createGuestFile,
  deleteGuestFile,
  duplicateGuestFile,
  endGuestSession,
  getGuestSession,
  renameGuestFile,
  saveGuestAsNewProject,
  saveGuestSessionSnapshot,
  startGuestSession,
  subscribeGuestSession,
  updateGuestExternalLibraries,
  updateGuestFile,
  type GuestSessionState,
  type GuestStarterKind,
} from './services/guest/guestSessionStore';
import { clearGuestStorageLab } from './services/storageLab/storageStateLabStore';
const CloseAllProjectsModal = lazyWithRecovery(
  () => import('./components/workbench/CloseAllProjectsModal'),
);

import { useLocalStorage } from './hooks/useLocalStorage';
import { useAutoSave } from './hooks/useAutoSave';
import { useSnapshots } from './hooks/useSnapshots';
import { registerRecoveryGuard } from './utils/chunkRecovery';
const SessionRecoveryModal = lazyWithRecovery(() => import('./components/SessionRecoveryModal'));
const SnapshotManagerModal = lazyWithRecovery(() => import('./components/SnapshotManagerModal'));
import { snapshotService, SnapshotProjectState } from './services/snapshotService';
import { useProject } from './hooks/useProject';
import { useSettings } from './hooks/useSettings';
import { useProgressiveLoad } from './hooks/useProgressiveLoad';
import { useAppShortcuts } from './hooks/useAppShortcuts';
import { useFileWorkspace } from './hooks/useFileWorkspace';
import type { ImportResult } from './services/projectImportService';
import { clearShareHash, readShareLink, readShareLinkAsync } from './services/shareLinkService';
import { OfflineWorkspaceBanner } from './components/ui/OfflineWorkspaceBanner';
import { openStorageOfflineModal } from './services/storage/openStorageOfflineEvent';
import {
  MultiFileProject,
  PLAIN_CSS_PATH,
  PLAIN_HTML_PATH,
  PLAIN_JS_PATH,
  ProjectFile,
  ProjectType,
  createPlainProject,
  createProjectOfType,
  getFileContent,
  languageForPath,
  projectToTriple,
  setFileContent,
} from './types/files';
import {
  validateWorkspaceFolder,
  validateWorkspacePath,
} from './utils/workspaceCoordination';
import type { ExternalLibrary } from './services/externalLibraryService';
import { sanitizeExternalLibraries } from './services/externalLibraryValidation';
import type {
  VoiceCommandDetail,
  VoiceExportTarget,
  VoiceModalTarget,
} from './services/voiceCommandService';

const speakVoice = (message: string): void => {
  void import('./services/voiceCommandService').then(({ voiceCommandService }) => {
    voiceCommandService.speak(message);
  });
};
/*
 * PreviewSharePage is intentionally NOT imported here. It is declared with
 * React.lazy below: the standalone share page is only reached via a /preview/:id
 * URL, so bundling it into the entry chunk made every visitor pay for a route
 * almost none of them take.
 */


type AppView = 'editor' | 'history' | 'about' | 'documentation' | 'privacy' | 'terms' | 'cookies' | 'disclaimer' | 'contact' | 'preview-share' | 'preview-share-error' | 'mobile-preview' | 'preview-popout';

/*
 * Fire-and-forget WebContainer VFS writes.
 *
 * The WebContainer runtime is code-split (it pulls in the `@webcontainer/api`
 * WASM loader), so it is reached through `loadChunk` here exactly as the mount
 * paths above do, rather than through a static import that would put the runtime
 * in the entry chunk for every visitor.
 */
const loadWebContainerService = () =>
  loadChunk(() => import('./services/webcontainer/webcontainerService'), 'WebContainer service');

const syncWebContainerFile = (
  path: string,
  content: string,
  ownerProjectId: string | null,
  activeProjectIdRef: React.MutableRefObject<string | null>,
): void => {
  void loadWebContainerService().then(({ webcontainerService }) => {
    if (ownerProjectId && activeProjectIdRef.current !== ownerProjectId) return;
    const scope = webcontainerService.getFileSyncScope();
    if (ownerProjectId && scope.projectId !== null && scope.projectId !== ownerProjectId) return;
    void webcontainerService.syncFile(
      path,
      content,
      ownerProjectId ?? undefined,
      ownerProjectId && scope.projectId === ownerProjectId ? scope.scopeVersion : undefined,
    );
  });
};

/**
 * Minimal starter template. Previously these were an empty `.container` div and
 * an empty rule, which rendered as a blank gray Live Preview on first load and
 * gave no sense that the editor was working. This renders something immediately
 * while staying small enough to read and delete in one pass.
 */
const defaultHTML = DEFAULT_STARTER_HTML;
const defaultCSS = DEFAULT_STARTER_CSS;
const defaultJS = DEFAULT_STARTER_JS;

const EMPTY_VSCODE_PROJECT: MultiFileProject = { projectType: 'plain', files: [] };

/** How long to let edits settle before writing the workspace to storage. */
const WORKSPACE_SAVE_DEBOUNCE_MS = 600;

/**
 * How long to let edits settle before writing them to the active project.
 *
 * Longer than the workspace debounce because this write is larger, and a project
 * save is never the thing standing between the user and their next action —
 * navigating away flushes immediately rather than waiting for this.
 */
const PROJECT_SAVE_DEBOUNCE_MS = 1200;

const APP_TOASTER_OPTIONS = {
  style: {
    background: 'var(--vscode-menu-background)',
    color: 'var(--vscode-menu-foreground)',
    border: '1px solid var(--vscode-menu-border)',
    borderRadius: '4px',
    fontSize: '12px',
    boxShadow: 'var(--vscode-shadow-dropdown)',
  },
} as const;

function App() {
  // Progressive loading phases
  const { isPhase3Ready } = useProgressiveLoad();

  /**
   * The multi-file project is the single source of truth for all code.
   *
   * `html` / `css` / `javascript` below are *derived* from it rather than being
   * independent state. That keeps every existing consumer (export, share,
   * templates, snippets, autosave, history, stats, validation, AI) working
   * against the same three values it always used, while the underlying model can
   * now hold an arbitrary number of React/Vue files.
   */
  const [fileProject, setFileProject] = useState<MultiFileProject>(
    () => {
      const shared = readShareLink();
      if (shared) return shared;
      // Never seed unstyled default starter HTML when booting into an explicit project
      // or VS Code workspace route; authoritative files come from IndexedDB hydration.
      const route = parseAppRoute();
      if (
        route.kind === 'editor' ||
        route.kind === 'ide' ||
        route.kind === 'project' ||
        route.kind === 'legacy-ide' ||
        isVSCodeModePath()
      ) {
        return EMPTY_VSCODE_PROJECT;
      }
      return createPlainProject(defaultHTML, defaultCSS, defaultJS);
    },
  );
  const fileProjectRef = React.useRef(fileProject);
  fileProjectRef.current = fileProject;

  const { html, css, javascript } = useMemo(() => projectToTriple(fileProject), [fileProject]);

  /**
   * Last known plain project, preserved so switching plain -> React -> plain is
   * lossless. A framework project has no index.html/script.js to derive from.
   */
  const lastPlainProjectRef = React.useRef<MultiFileProject | null>(null);
  useEffect(() => {
    if (fileProject.projectType === 'plain') lastPlainProjectRef.current = fileProject;
  }, [fileProject]);

  /*
   * These setters intentionally mirror React's `useState` setter contract:
   * they accept either a value or an updater function, because existing call
   * sites use both (e.g. snippet insertion does `setHtml(prev => prev + ...)`).
   * Extra arguments are ignored, which matters because `codeWriter.writeCode`
   * invokes the setter as `onUpdate(text, progress)`.
   */
  const setHtml = useCallback((value: React.SetStateAction<string>) => {
    setFileProject((current) =>
      setFileContent(
        current,
        PLAIN_HTML_PATH,
        typeof value === 'function' ? value(getFileContent(current, PLAIN_HTML_PATH)) : value,
      ),
    );
  }, []);

  const setCss = useCallback((value: React.SetStateAction<string>) => {
    setFileProject((current) =>
      setFileContent(
        current,
        PLAIN_CSS_PATH,
        typeof value === 'function' ? value(getFileContent(current, PLAIN_CSS_PATH)) : value,
      ),
    );
  }, []);

  const setJavascript = useCallback((value: React.SetStateAction<string>) => {
    setFileProject((current) =>
      setFileContent(
        current,
        PLAIN_JS_PATH,
        typeof value === 'function' ? value(getFileContent(current, PLAIN_JS_PATH)) : value,
      ),
    );
  }, []);
  const [autoSaveEnabled, setAutoSaveEnabled] = useLocalStorage<boolean>('gb-coder-autosave-enabled', true);
  const [currentView, setCurrentView] = useState<AppView>(() => {
    if (typeof window !== 'undefined') {
      const path = window.location.pathname;
      if (path.startsWith('/preview-popout')) return 'preview-popout';
      if (path.startsWith('/mpreview/')) return 'mobile-preview';
      if (path.startsWith('/preview/')) return 'preview-share';
    }
    return 'editor';
  });
  const [previewShareCode, setPreviewShareCode] = useState<{ html: string; css: string; javascript: string } | null>(null);
  const [previewShortId, setPreviewShortId] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [showExternalLibraryManager, setShowExternalLibraryManager] = useState<boolean>(false);
  const [legacyExternalLibraries, setLegacyExternalLibraries] = useState<ExternalLibrary[]>([]);
  const [showKeyboardShortcuts, setShowKeyboardShortcuts] = useState<boolean>(false);
  const [showCommandPalette, setShowCommandPalette] = useState<boolean>(false);
  const [showImport, setShowImport] = useState<boolean>(false);

  // ===== NEW FEATURES STATE =====
  const [showVoiceCommands, setShowVoiceCommands] = useState(false);
  /**
   * Set when a full-stack project is confirmed. Drives VS Code mode, and is kept
   * separate from `fileProject` so leaving the mode cannot disturb the plain /
   * React / Vue editors, which are untouched by this feature.
   */
  const [fullStackProject, setFullStackProject] = useState<MultiFileProject | null>(null);
  /*
   * Synchronous mirror for validation inside event handlers: the file
   * operations below deliberately use functional updates (no stale state), so
   * pre-validation reads the mirror instead of closing over state.
   */
  const fullStackProjectRef = React.useRef(fullStackProject);
  fullStackProjectRef.current = fullStackProject;
  /**
   * What to restore when leaving VS Code mode, set only for a *manual* entry.
   *
   * An auto-detected full-stack import has nothing meaningful to go back to and
   * leaves as a plain project. A manual entry does: a React or Vue project must
   * come back as itself, not be silently flattened to plain on exit.
   */
  const [vsCodeReturn, setVsCodeReturn] = useState<{
    projectType: MultiFileProject['projectType'];
    entry?: string;
  } | null>(null);
  /**
   * Whether the URL addresses VS Code mode.
   *
   * Seeded from `window.location` in the initialiser rather than in an effect,
   * for the same reason `fileProject` reads the share link there: an effect runs
   * after the first paint, so the standard editor would render for a frame and
   * then be replaced — the exact flash this route exists to remove.
   *
   * The URL is the source of truth for *which mode is on screen*. It is the only
   * part of the app's state the browser preserves across a refresh by itself.
   */
  const [isVSCodeRoute, setIsVSCodeRoute] = useState<boolean>(() => {
    const route = parseAppRoute();
    return (
      route.kind === 'ide' ||
      route.kind === 'editor' ||
      route.kind === 'project' ||
      ((route.kind === 'legacy-editor' || route.kind === 'legacy-ide') &&
        readActiveProjectId() !== null) ||
      isVSCodeModePath()
    );
  });
  /**
   * True while the stored workspace is being read back.
   *
   * Distinct from "there is no project": the difference decides whether the mode
   * shows a loading state or tells the user nothing is loaded, and getting it
   * wrong means flashing "No project loaded" over a workspace that is about to
   * appear.
   */
  const [isRestoringWorkspace, setIsRestoringWorkspace] = useState<boolean>(() => {
    const route = parseAppRoute();
    return route.kind === 'ide' || isVSCodeModePath();
  });

  /* ===== PROJECT LAYER =====
   *
   * A project is the unit of work: the editors are only ever shown with one open.
   * `activeProjectId` being null is what puts the dashboard on screen, so it is
   * seeded synchronously — deciding this in an effect would render an editor for
   * a frame before replacing it with the dashboard.
   *
   * Project-first entry: the URL is the source of truth for selection. A
   * project-specific route (`/app/projects/:id/...`) arms that id; dashboard
   * arrivals (`/app`, `/app/projects`, `/app/projects/new`) never auto-open,
   * no matter what the stored pointer says — the pointer is still kept, so the
   * dashboard can surface the recent project and an explicit open re-arms it.
   * Legacy editor routes honour the pointer once, then canonicalize the URL.
   *
   * Only the *pointer* lives in localStorage. Records and files are in IndexedDB,
   * which has no practical size ceiling; see services/projects/projectDatabase.
   */
  const [activeProjectId, setActiveProjectId] = useState<string | null>(() => {
    const route = parseAppRoute();
    return route.kind === 'editor' || route.kind === 'ide' || route.kind === 'project'
      ? route.projectId
      : null;
  });
  const activeProjectIdRef = useRef<string | null>(activeProjectId);
  activeProjectIdRef.current = activeProjectId;
  const openTransitionTargetRef = useRef<string | null>(null);
  const [activeProject, setActiveProject] = useState<ProjectRecord | null>(null);

  // Phase 07: Multi-project open tabs & isolated per-project in-memory buffers.
  const [multiProjectSettings, setMultiProjectSettings] = useState<MultiProjectWorkspaceSettings>(
    () => loadMultiProjectSettings(),
  );
  const multiProjectSettingsRef = useRef(multiProjectSettings);
  multiProjectSettingsRef.current = multiProjectSettings;

  const [openProjectIds, setOpenProjectIds] = useState<string[]>(() => {
    const cfg = loadMultiProjectSettings();
    if (!cfg.enabled || !cfg.restorePreviousSession) return [];
    return loadMultiProjectWorkspace().openProjectIds;
  });
  const openProjectIdsRef = useRef<string[]>(openProjectIds);
  openProjectIdsRef.current = openProjectIds;

  const [dirtyByProject, setDirtyByProject] = useState<Record<string, string[]>>({});
  const dirtyByProjectRef = useRef<Record<string, string[]>>({});
  dirtyByProjectRef.current = dirtyByProject;

  const projectBuffersRef = useRef<
    Map<
      string,
      {
        record: ProjectRecord;
        project: MultiFileProject;
        savedSnapshot: FileSnapshot;
        pendingSave: { projectId: string; files: ProjectFile[] } | null;
        dirtyPaths: string[];
      }
    >
  >(new Map());

  const [closingProjectState, setClosingProjectState] = useState<{
    projectId: string;
    name: string;
    dirtyCount: number;
    error: string | null;
    isSaving: boolean;
  } | null>(null);
  const [isResourcePanelOpen, setIsResourcePanelOpen] = useState(false);
  const [resourceSnapshot, setResourceSnapshot] = useState<ResourceSnapshot>({
    activeCount: 0,
    activeInstanceCount: 0,
    sharedProcessCount: 0,
    idleCount: 0,
    suspendedCount: 0,
    workerCount: 0,
    estimatedTotalMemoryMb: 0,
    memoryValuesAreEstimates: true,
    deviceMemoryGb: null,
    hardwareConcurrency: null,
    warnings: [],
  });
  const [isEnvCredsModalOpen, setIsEnvCredsModalOpen] = useState(false);
  const [isCloseAllModalOpen, setIsCloseAllModalOpen] = useState(false);
  const [isClosingAll, setIsClosingAll] = useState(false);
  const [closeAllFailures, setCloseAllFailures] = useState<
    Array<{ id: string; name: string; reason: string }>
  >([]);
  const [pendingNavTarget, setPendingNavTarget] = useState<{
    projectId: string;
    path: string;
    line?: number;
    column?: number;
    seq: number;
  } | null>(null);
  const [restorePromptProjects, setRestorePromptProjects] = useState<
    Array<{ id: string; name: string }>
  >([]);
  const [restorePromptActiveId, setRestorePromptActiveId] = useState<string | null>(null);
  const restorePromptCheckedRef = useRef(false);

  useEffect(() => {
    const onSettingsUpdated = (e: Event) => {
      const custom = e as CustomEvent<MultiProjectWorkspaceSettings>;
      if (custom.detail) {
        setMultiProjectSettings(custom.detail);
      } else {
        setMultiProjectSettings(loadMultiProjectSettings());
      }
    };
    window.addEventListener('gb-coder:multi-project-settings-updated', onSettingsUpdated);
    return () =>
      window.removeEventListener('gb-coder:multi-project-settings-updated', onSettingsUpdated);
  }, []);
  /**
   * True while the selected project's files are being read back.
   *
   * Also true for legacy editor routes carrying a pointer: the loading screen
   * (not the dashboard) shows while the project resolves and canonicalizes.
   */
  const [isOpeningProject, setIsOpeningProject] = useState<boolean>(() => {
    const route = parseAppRoute();
    return (
      route.kind === 'editor' ||
      route.kind === 'ide' ||
      route.kind === 'project' ||
      ((route.kind === 'legacy-editor' || route.kind === 'legacy-ide') &&
        readActiveProjectId() !== null)
    );
  });
  /**
   * Project id from the URL that has no local record: deleted, mistyped, or a
   * deep link opened in a profile whose IndexedDB never held it. Renders the
   * safe recovery screen — never another project, never an editor.
   */
  const [unavailableProjectId, setUnavailableProjectId] = useState<string | null>(null);
  const [legacyMigrationRecovery, setLegacyMigrationRecovery] = useState<{
    record: ProjectRecord;
    files: ProjectFile[];
    reason: string;
  } | null>(null);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [isProjectListLoading, setIsProjectListLoading] = useState<boolean>(true);
  useEffect(() => {
    const onOpenEmpty = () => {
      setNewProjectInitialTab('empty');
      setShowNewProject(true);
    };
    window.addEventListener('gb-coder:open-new-empty-project', onOpenEmpty);
    return () => window.removeEventListener('gb-coder:open-new-empty-project', onOpenEmpty);
  }, []);

  const [showNewProject, setShowNewProject] = useState<boolean>(
    () => parseAppRoute().kind === 'new',
  );
  // Phase 11B.1: Disposable Guest Session (in-memory only; never mutates activeProjectId or IDB).
  const [guestSession, setGuestSession] = useState<GuestSessionState | null>(() => getGuestSession());
  const [showStartGuestModal, setShowStartGuestModal] = useState(false);
  const [showSaveGuestModal, setShowSaveGuestModal] = useState(false);
  const [showEndGuestModal, setShowEndGuestModal] = useState(false);
  const [isSavingGuestProject, setIsSavingGuestProject] = useState(false);
  const [guestSaveError, setGuestSaveError] = useState<string | null>(null);
  useEffect(() => {
    return subscribeGuestSession(() => {
      setGuestSession(getGuestSession());
    });
  }, []);
  useEffect(() => {
    if (!guestSession || !guestSession.hasUserEdits) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [guestSession]);
  const [dashboardSection, setDashboardSection] = useState<DashboardSection>(() =>
    getDashboardSection(),
  );
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(() => {
    const route = parseAppRoute();
    return route.kind === 'collection-detail' ? route.collectionId : null;
  });
  const [publicCollectionSlug, setPublicCollectionSlug] = useState<string | null>(() => {
    const route = parseAppRoute();
    return route.kind === 'public-collection' ? route.slug : null;
  });
  const [invalidCollectionRawId, setInvalidCollectionRawId] = useState<string | null>(() => {
    const route = parseAppRoute();
    return route.kind === 'collection-invalid' ? route.rawId : null;
  });
  const [directGitHubRoute, setDirectGitHubRoute] = useState<
    | { kind: 'github-import'; target: ParsedDirectGitHubRoute }
    | { kind: 'github-invalid'; rawPath: string; reason: string }
    | null
  >(() => {
    const route = parseAppRoute();
    if (route.kind === 'github-import' || route.kind === 'github-invalid') {
      return route;
    }
    return null;
  });
  const [pendingStarter, setPendingStarter] = useState<FrameworkStarterSpec | null>(null);
  const [newProjectInitialTab, setNewProjectInitialTab] =
    useState<NewProjectCreationTab>('templates');
  const [pendingWebsiteTemplate, setPendingWebsiteTemplate] = useState<{
    meta: CodeTemplate;
    payload?: TemplatePayload;
  } | null>(null);
  const [pendingWebsiteTemplateId, setPendingWebsiteTemplateId] = useState<string | null>(null);
  const [showSnapshotManager, setShowSnapshotManager] = useState<boolean>(false);
  const [storageWriteError, setStorageWriteError] = useState<string | null>(null);
  const [sessionRecoveryData, setSessionRecoveryData] = useState<(SnapshotProjectState & { lastModified: string }) | null>(null);
  
  // Check for auto-save on mount
  useEffect(() => {
    const autoSave = snapshotService.getAutoSave();
    if (!autoSave) return;
    /*
     * An autosave with no recoverable content (every buffer blank, no files)
     * is not recovery data — it is the residue of a Fresh Start. Offering
     * "Restore" for it would loop a phantom prompt after every fresh start,
     * so the slot is dropped silently instead of asked about.
     */
    const hasRecoverableContent = autoSave.project.files.some(
      (f) => f.content.trim().length > 0,
    );
    if (hasRecoverableContent) {
      setSessionRecoveryData(autoSave);
    } else {
      snapshotService.clearAutoSave();
    }
  }, []);

  const [diffData, setDiffData] = useState<{
    isOpen: boolean;
    files: DiffFile[];
    onApplyAll: () => void;
    onApplyFile: (path: string) => void;
    title?: string;
  } | null>(null);
  /**
   * What was last written for the active project, so a save can send only the
   * files that actually changed rather than rewriting the whole tree.
   */
  const savedFilesRef = React.useRef<FileSnapshot | null>(null);
  /** The most recent unsaved state, held so navigation can flush it on demand. */
  const pendingProjectSaveRef = React.useRef<{ projectId: string; files: ProjectFile[] } | null>(
    null,
  );
  /**
   * Late-bound handleOpenProject for effects declared above it (the restore
   * effect). Assigned every render; effects only call it after mount, so the
   * binding is always the current one. Avoids moving the open flow.
   */
  const handleOpenProjectRef = React.useRef<
    ((record: ProjectRecord, options?: { replaceUrl?: boolean }) => Promise<boolean>) | null
  >(null);
  /** Seeded starter array of a recovered-empty project: not auto-persisted until edited. */
  const seededFilesRef = React.useRef<ProjectFile[] | null>(null);
  const [showTemplates, setShowTemplates] = useState(false);

  // Settings
  const { settings, updateSettings, getFontFamilyCSS } = useSettings();

  // Project-scoped external libraries when an IndexedDB project is active;
  // legacy global list is isolated to non-project legacy views only.
  const externalLibraries = React.useMemo(
    () =>
      activeProjectId
        ? sanitizeExternalLibraries(activeProject?.externalLibraries)
        : legacyExternalLibraries,
    [activeProjectId, activeProject?.externalLibraries, legacyExternalLibraries],
  );

  // Project Management
  const project = useProject(html, css, javascript, externalLibraries);

  const workspaceKey = activeProjectId ? `${activeProjectId}:ide` : null;

  const workspace = useFileWorkspace(
    fileProject,
    setFileProject,
    workspaceKey,
  );

  const { markFilesSaved: markFlushedSaved } = workspace;

  const [persistSignal, setPersistSignal] = useState<{
    seq: number;
    projectId: string;
    files: ProjectFile[];
    at: number;
  } | null>(null);

  const snapshotProjectState = React.useMemo(() => ({
    project: fullStackProject ?? fileProject,
    openPaths: workspace.openPaths,
    activePath: workspace.activePath,
    externalLibraries,
    settings: { autoSaveEnabled, theme: settings.theme, editorFontSize: settings.editorFontSize },
  }), [fullStackProject, fileProject, workspace.openPaths, workspace.activePath, externalLibraries, autoSaveEnabled, settings.theme, settings.editorFontSize]);

  useAutoSave({
    projectState: snapshotProjectState,
    intervalMs: 2000,
    enabled:
      autoSaveEnabled &&
      !guestSession &&
      Boolean(
        (activeProjectId && fullStackProject) ||
          (isVSCodeRoute && fullStackProject && fullStackProject.files.length > 0),
      ),
    // Skip writing a localStorage recovery copy when an IndexedDB project has
    // no pending unsaved edits; prevents false-positive recovery prompts on reload.
    shouldSave: () => !guestSession && (!activeProjectId || pendingProjectSaveRef.current !== null),
  });

  const handledForkIdRef = React.useRef<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const loadSharedPreview = async (shortId: string, mode: 'preview' | 'fork') => {
      try {
        const { fetchPreviewByID } = await import('./services/shareExportService');
        const sharedCode = await fetchPreviewByID(shortId);

        if (mode === 'preview') {
          setPreviewShareCode(sharedCode);
          setPreviewError(null);
          setPreviewLoading(false);
          return;
        }

        const forkedPlain = createPlainProject(sharedCode.html, sharedCode.css, sharedCode.javascript);
        const migrated = convertLegacyPlainFilesToWorkspace(forkedPlain.files, {
          projectType: 'plain',
        });
        const forkedProject: MultiFileProject = {
          projectType: 'plain',
          files: migrated.files,
        };
        setFileProject(forkedProject);
        setFullStackProject(forkedProject);
        setVsCodeReturn({ projectType: 'plain' });
        setIsVSCodeRoute(true);
        setIsRestoringWorkspace(false);
        navigateTo(VSCODE_ROUTE);
        toast.success('Preview opened in VS Code IDE.');
      } catch (error: unknown) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        if (mode === 'preview') {
          setPreviewError(
            errorMessage === 'PREVIEW_NOT_FOUND'
              ? "This preview has expired or doesn't exist."
              : 'Failed to load preview. Try again.'
          );
          setPreviewLoading(false);
          return;
        }

        toast.error(
          errorMessage === 'PREVIEW_NOT_FOUND'
            ? "This preview has expired or doesn't exist."
            : 'Failed to load preview. Try again.'
        );
      }
    };

    /*
     * QR mobile preview (`/mpreview/:id`), matched before `/preview/` because a
     * naive prefix test on the shorter path would also match `/mpreview/`.
     *
     * Unlike the share page this fetches nothing here: the page owns its own
     * polling loop, and doing it in App would mount the editor's state machine
     * on a phone just to hand over one string.
     */
    if (window.location.pathname.startsWith('/preview-popout')) {
      setCurrentView('preview-popout');
      return;
    }

    if (window.location.pathname.startsWith('/mpreview/')) {
      setCurrentView('mobile-preview');
      return;
    }

    if (window.location.pathname.startsWith('/preview/')) {
      const shortId = window.location.pathname.split('/preview/')[1]?.split('/')[0] || '';
      setCurrentView('preview-share');
      setPreviewShortId(shortId);
      setPreviewShareCode(null);

      if (shortId.length !== 8) {
        setPreviewError("This preview has expired or doesn't exist.");
        setPreviewLoading(false);
        return;
      }

      setPreviewError(null);
      setPreviewLoading(true);
      loadSharedPreview(shortId, 'preview');
      return;
    }

    if (window.location.pathname === '/preview' || window.location.pathname === '/preview/') {
      setCurrentView('preview-share');
      setPreviewShortId('');
      setPreviewShareCode(null);
      setPreviewError("This preview has expired or doesn't exist.");
      setPreviewLoading(false);
      return;
    }

    const forkId = new URLSearchParams(window.location.search).get('fork') || '';
    if (forkId) {
      if (handledForkIdRef.current === forkId) return;
      handledForkIdRef.current = forkId;
      if (forkId.length !== 8) {
        toast.error("This preview has expired or doesn't exist.");
        return;
      }

      loadSharedPreview(forkId, 'fork');
    }
  }, []);

  // Handle navigation events
  React.useEffect(() => {
    const handleNavigateToAbout = () => setCurrentView('about');
    const handleNavigateToDocumentation = () => setCurrentView('documentation');
    const handleOpenKeyboardShortcuts = () => setShowKeyboardShortcuts(true);
    const handleNavigateToPrivacy = () => setCurrentView('privacy');
    const handleNavigateToTerms = () => setCurrentView('terms');
    const handleNavigateToCookies = () => setCurrentView('cookies');
    const handleNavigateToDisclaimer = () => setCurrentView('disclaimer');
    const handleNavigateToContact = () => setCurrentView('contact');

    window.addEventListener('navigate-to-about', handleNavigateToAbout);
    window.addEventListener('navigate-to-documentation', handleNavigateToDocumentation);
    window.addEventListener('open-keyboard-shortcuts', handleOpenKeyboardShortcuts);
    window.addEventListener('navigate-to-privacy', handleNavigateToPrivacy);
    window.addEventListener('navigate-to-terms', handleNavigateToTerms);
    window.addEventListener('navigate-to-cookies', handleNavigateToCookies);
    window.addEventListener('navigate-to-disclaimer', handleNavigateToDisclaimer);
    window.addEventListener('navigate-to-contact', handleNavigateToContact);

    return () => {
      window.removeEventListener('navigate-to-about', handleNavigateToAbout);
      window.removeEventListener('navigate-to-documentation', handleNavigateToDocumentation);
      window.removeEventListener('open-keyboard-shortcuts', handleOpenKeyboardShortcuts);
      window.removeEventListener('navigate-to-privacy', handleNavigateToPrivacy);
      window.removeEventListener('navigate-to-terms', handleNavigateToTerms);
      window.removeEventListener('navigate-to-cookies', handleNavigateToCookies);
      window.removeEventListener('navigate-to-disclaimer', handleNavigateToDisclaimer);
      window.removeEventListener('navigate-to-contact', handleNavigateToContact);
    };
  }, []);

  // Load external libraries on component mount (deferred to Phase 3)
  useEffect(() => {
    // Don't load libraries until Phase 3 is ready
    if (!isPhase3Ready) return;
    let cancelled = false;

    void import('./services/externalLibraryService')
      .then(({ externalLibraryService }) => {
        if (cancelled) return;
        setLegacyExternalLibraries(externalLibraryService.getLibraries());
      })
      .catch((error) => {
        console.error('Error loading external libraries:', error);
        if (!cancelled) setLegacyExternalLibraries([]);
      });

    return () => {
      cancelled = true;
    };
  }, [isPhase3Ready]);


  // External Library Manager handlers
  const handleExternalLibraryManagerToggle = () => {
    setShowExternalLibraryManager(!showExternalLibraryManager);
  };

  const handleProjectExternalLibrariesChange = useCallback(
    async (
      targetProjectId: string,
      libraries: ExternalLibrary[],
    ): Promise<{ ok: boolean; error?: string }> => {
      const sanitized = sanitizeExternalLibraries(libraries);
      if (!targetProjectId) {
        return { ok: false, error: 'No active project selected.' };
      }
      const updated = await updateProject(targetProjectId, { externalLibraries: sanitized });
      if (!updated) {
        return { ok: false, error: 'Failed to save external libraries to local project storage.' };
      }
      const existingBuffer = projectBuffersRef.current.get(targetProjectId);
      if (existingBuffer) {
        projectBuffersRef.current.set(targetProjectId, {
          ...existingBuffer,
          record: { ...existingBuffer.record, externalLibraries: sanitized },
        });
      }
      setProjects((current) =>
        current.map((item) =>
          item.id === targetProjectId
            ? { ...item, externalLibraries: sanitized }
            : item,
        ),
      );
      if (activeProjectIdRef.current === targetProjectId) {
        setActiveProject((current) =>
          current && current.id === targetProjectId
            ? { ...current, externalLibraries: sanitized }
            : current,
        );
      }
      window.dispatchEvent(
        new CustomEvent('external-libraries-updated', {
          detail: { projectId: targetProjectId, count: sanitized.length },
        }),
      );
      return { ok: true };
    },
    [],
  );

  const handleExternalLibrariesChange = useCallback(
    async (libraries: ExternalLibrary[]): Promise<{ ok: boolean; error?: string }> => {
      const currentProjectId = activeProjectIdRef.current;
      if (currentProjectId) {
        return handleProjectExternalLibrariesChange(currentProjectId, libraries);
      }
      try {
        const { externalLibraryService } = await import('./services/externalLibraryService');
        const saved = externalLibraryService.setLibraries(libraries);
        setLegacyExternalLibraries(saved);
        window.dispatchEvent(new CustomEvent('external-libraries-updated'));
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : 'Failed to save external libraries to local storage.',
        };
      }
    },
    [handleProjectExternalLibrariesChange],
  );

  const handleExportZip = useCallback(async () => {
    try {
      const { createZipBlob, downloadBlob, formatBytes, zipFilename } = await import(
        './services/projectArchiveService'
      );
      const activeFiles = fullStackProject ?? fileProject;
      const blob = await createZipBlob(activeFiles, {
        projectName: activeProject?.name ?? project.currentProject?.name ?? 'gb-coder-project',
        externalLibraries,
        resolvedVersions: {},
      });
      downloadBlob(blob, zipFilename(activeProject?.name ?? project.currentProject?.name));
      toast.success(`Exported ZIP (${formatBytes(blob.size)}).`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Export failed.');
    }
  }, [fullStackProject, fileProject, externalLibraries, activeProject?.name, project.currentProject?.name]);

  const handleImportResult = useCallback(
    (result: ImportResult) => {
      void import('./services/projectImportService').then(({ applyImport }) => {
        const { project: merged, summary } = applyImport(fileProject, result);
        setFileProject(merged);
        toast.success(summary);
      });
    },
    [fileProject],
  );

  /**
   * Writes any pending edits now instead of waiting for the debounce.
   *
   * Every path that leaves a project awaits this. The debounce exists to avoid
   * writing on each keystroke, not to make navigation lossy, and "I clicked away
   * and my last paragraph vanished" is the one failure this layer must not have.
   *
   * Returns null when nothing was pending. On a failed write the pending entry
   * is restored (the editor still holds the content) and `ok: false` is
   * returned so callers can block a destructive transition instead of
   * silently discarding unsaved work.
   *
   * Declared up here, ahead of the import handlers, because they need it too.
   */
  const flushProjectSave = useCallback(async (explicitProjectId?: string): Promise<{
    ok: boolean;
    projectId: string;
    files: ProjectFile[];
  } | null> => {
    const targetId = explicitProjectId ?? pendingProjectSaveRef.current?.projectId ?? activeProjectIdRef.current;
    if (!targetId) return null;

    const isActiveTarget = targetId === activeProjectIdRef.current;
    const buffer = projectBuffersRef.current.get(targetId);

    let pendingSave = isActiveTarget
      ? (pendingProjectSaveRef.current?.projectId === targetId
          ? pendingProjectSaveRef.current
          : buffer?.pendingSave ?? null)
      : (buffer?.pendingSave ?? null);

    if (!pendingSave) {
      // Never fall back to fileProjectRef (which may hold default starter content) when
      // persisting an active IndexedDB project whose authoritative fullStackProject has not
      // finished hydrating yet. Doing so previously overwrote root index.html in place.
      const currentFiles = isActiveTarget
        ? (fullStackProjectRef.current?.files ?? buffer?.project.files ?? null)
        : (buffer?.project.files ?? null);
      if (currentFiles && currentFiles.length > 0 && (buffer || fullStackProjectRef.current)) {
        pendingSave = { projectId: targetId, files: currentFiles };
      }
    }
    if (!pendingSave) return null;

    const baselineSnapshot = isActiveTarget
      ? (buffer?.savedSnapshot ?? savedFilesRef.current)
      : (buffer?.savedSnapshot ?? null);

    // Refuse non-diff blind puts into an existing project without a hydrated baseline buffer
    // when no authoritative project snapshot has been loaded yet.
    if (!baselineSnapshot && !buffer && !fullStackProjectRef.current) {
      return null;
    }

    if (isActiveTarget && pendingProjectSaveRef.current?.projectId === targetId) {
      pendingProjectSaveRef.current = null;
    }
    if (buffer) {
      buffer.pendingSave = null;
    }

    const { snapshot, persisted, conflicts, projectMissing } = await saveProjectFiles(
      pendingSave.projectId,
      pendingSave.files,
      baselineSnapshot,
    );
    if (!persisted) {
      // Restore failed save strictly to its OWN project slot.
      if (buffer && !buffer.pendingSave) {
        buffer.pendingSave = pendingSave;
      }
      if (activeProjectIdRef.current === targetId && !pendingProjectSaveRef.current) {
        pendingProjectSaveRef.current = pendingSave;
      }
      if (conflicts && conflicts.length > 0) {
        const msg = `Save conflict: ${conflicts.join(', ')} changed in another tab. Your local edits remain in memory; export a backup or reload to compare before overwriting.`;
        if (activeProjectIdRef.current === targetId) {
          setStorageWriteError(msg);
        }
      } else if (projectMissing) {
        const msg = 'Save blocked: this project was deleted in another tab. Your local edits remain in memory so you can export a backup.';
        if (activeProjectIdRef.current === targetId) {
          setStorageWriteError(msg);
        }
      }
      return { ok: false, projectId: pendingSave.projectId, files: pendingSave.files };
    }

    if (buffer) {
      buffer.savedSnapshot = snapshot;
      buffer.dirtyPaths = [];
    }
    // Only update active-project refs if the user has NOT switched to another project mid-save!
    if (activeProjectIdRef.current === targetId) {
      savedFilesRef.current = snapshot;
      snapshotService.clearAutoSave();
    }
    setDirtyByProject((prev) => {
      if (!prev[targetId] || prev[targetId].length === 0) return prev;
      return { ...prev, [targetId]: [] };
    });
    return { ok: true, projectId: pendingSave.projectId, files: pendingSave.files };
  }, []);

  // Register a stale-chunk recovery guard so unsaved Monaco/editor edits are
  // flushed to IndexedDB before any automatic recovery reload can proceed.
  useEffect(() => {
    return registerRecoveryGuard(async () => {
      if (!activeProjectId && !pendingProjectSaveRef.current) {
        return { ok: true };
      }
      const result = await flushProjectSave();
      if (result && !result.ok) {
        return {
          ok: false,
          reason: 'pending editor changes could not be saved to IndexedDB',
        };
      }
      return { ok: true };
    });
  }, [activeProjectId, flushProjectSave]);

  /**
   * Generation counter for project transitions (open / create / import /
   * dashboard-return / delete).
   *
   * Async loads race user intent: opening B then C must never let B's slower
   * read win. Every transition bumps the generation first; completions check
   * `isCurrentTransition` after each await and abandon stale work before
   * touching the pointer, the editor, or the file store.
   */
  const openTransitionRef = React.useRef(0);
  const beginTransition = useCallback((): number => {
    openTransitionRef.current += 1;
    return openTransitionRef.current;
  }, []);
  const isCurrentTransition = useCallback((id: number): boolean => {
    return id === openTransitionRef.current;
  }, []);

  /**
   * Puts a project's files in front of the user.
   *
   * `fileProject` is set even for a VS Code style project. Leaving that mode hands
   * its files back through the standard import path, which *merges* — so if the
   * two started out different, exiting would fold starter content into the
   * project. Seeding both makes that merge a no-op.
   */
  const applyProjectToEditor = useCallback(
    (
      record: ProjectRecord,
      files: ProjectFile[],
      options: { navigate: boolean; seededEmpty?: boolean },
    ) => {
      const normalizedFiles =
        record.editorStyle === 'plain' && record.projectType === 'plain' && files.length > 0
          ? convertLegacyPlainFilesToWorkspace(files, {
              projectName: record.name,
              projectType: record.projectType,
            }).files
          : files;

      const project: MultiFileProject = {
        projectType: record.projectType,
        files: normalizedFiles,
        ...(record.folders && record.folders.length > 0 ? { folders: sanitizeFolderPaths(record.folders) } : {}),
        entry: record.entry,
      };

      const truePersistedSnapshot = options.seededEmpty ? new Map<string, string>() : snapshotOf(files);
      savedFilesRef.current = truePersistedSnapshot;
      pendingProjectSaveRef.current = null;
      seededFilesRef.current = options.seededEmpty ? normalizedFiles : null;
      projectBuffersRef.current.set(record.id, {
        record,
        project,
        savedSnapshot: truePersistedSnapshot,
        pendingSave: null,
        dirtyPaths: [],
      });
      diagnosticsService.setProjectId(record.id);

      // Single-IDE conversion: every project opens cleanly in VS Code IDE.
      const canonical = projectIdeUrl(record.id);

      setFileProject(project);
      setUnavailableProjectId(null);
      setLegacyMigrationRecovery(null);
      setFullStackProject(project);
      setVsCodeReturn({ projectType: record.projectType, entry: record.entry });
      setIsVSCodeRoute(true);
      setIsRestoringWorkspace(false);
      if (options.navigate) navigateTo(canonical);
      else navigateReplace(canonical);
    },
    [],
  );

  /*
   * Fresh Start: a genuinely blank static session.
   *
   * The state-ownership fix, not a cosmetic clear: fileProject itself is
   * replaced with empty buffers (the triple, Monaco and Preview all derive
   * from it, so nothing can rehydrate old code), the queued project save is
   * dropped, the dirty baseline is re-taken on the empties, and history is
   * baselined so undo stays coherent.
   *
   * Declared after applyProjectToEditor (which it calls): anything earlier
   * would read the binding before its initialisation and crash first render.
   *
   * Data protection: when a saved project is open it is flushed first (a
   * failed flush blocks, exactly like switching projects), then the blank
   * session gets its OWN draft identity — empty buffers are never persisted
   * over the saved project's files.
   */
  const handleFreshStart = useCallback(async () => {
    if (activeProjectId) {
      const flushed = await flushProjectSave();
      if (flushed && !flushed.ok) {
        toast.error('Could not save the current project. Staying put so no edits are lost.');
        return;
      }
      const record = await createProjectRecord({
        name: suggestProjectName(projects),
        editorStyle: 'vscode',
        projectType: 'plain',
        files: [],
      });
      if (!record) {
        toast.error('Could not start a fresh session. This browser may be blocking local storage.');
        return;
      }
      setProjects((current) => [record, ...current]);
      writeActiveProjectId(record.id);
      setActiveProjectId(record.id);
      setActiveProject(record);
      applyProjectToEditor(record, [], { navigate: true, seededEmpty: true });
      setSessionRecoveryData(null);
      setIsOpeningProject(false);
      toast.success('Started fresh — the previous project was kept intact.');
      return;
    }

    pendingProjectSaveRef.current = null;
    const empty = createPlainProject('', '', '');
    savedFilesRef.current = snapshotOf(empty.files);
    seededFilesRef.current = null;
    setFileProject(empty);
    markFlushedSaved(empty.files);
    setSessionRecoveryData(null);
    toast.success('Started fresh.');
  }, [activeProjectId, flushProjectSave, projects, applyProjectToEditor, markFlushedSaved]);

  /*
   * ===== DRAG & DROP IMPORT =====
   *
   * The plan is built by the lazy import chunk and reviewed before anything is
   * applied, so a wrong detection never silently replaces the user's work.
   */
  const [importPlan, setImportPlan] = useState<ImportPlanType | null>(null);

  /**
   * Whether an import should become a project of its own.
   *
   * A folder or an archive is a whole project, so bringing one in starts one —
   * that is what "open my project" means. Loose files are an addition to whatever
   * is already open.
   */
  const importShouldCreateProject = useCallback(
    (plan: ImportPlanType): boolean => {
      if (plan.source === 'folder' || plan.source === 'zip') return true;

      /*
       * ...except with nothing open, which is a drop straight onto the dashboard.
       * There is no project to add to, and the alternative is quietly discarding
       * what was just dropped.
       */
      return activeProjectId === null;
    },
    [activeProjectId],
  );

  /**
   * Names a project after whatever was imported.
   *
   * An archive's own extension is not part of its name; everything else already
   * arrives as a bare folder or file name.
   */
  const projectNameFromImport = (plan: ImportPlanType): string => {
    const raw = plan.source === 'zip' ? plan.sourceName.replace(/\.zip$/i, '') : plan.sourceName;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : 'Imported Project';
  };

  /**
   * Turns a confirmed import into a new project and opens it.
   *
   * The editor style comes from the detection the user just confirmed rather than
   * from a separate question: a project with a server side needs the mode that can
   * run one, and asking again about something already decided is noise.
   */
  const createProjectFromImport = useCallback(
    async (
      plan: ImportPlanType,
      kind: DetectedKind,
      customName?: string,
      trustDecision: 'trusted' | 'untrusted' = 'untrusted',
    ) => {
      const transition = beginTransition();

      const flushed = await flushProjectSave();
      if (flushed && !flushed.ok) {
        toast.error('Could not save the current project. Staying put so no edits are lost.');
        return;
      }
      if (!isCurrentTransition(transition)) return;

      const projectName = customName || projectNameFromImport(plan);
      const projectType: ProjectType =
        kind === 'react' ? 'react' : kind === 'vue' ? 'vue' : 'plain';
      const entry = kind === 'fullstack' || projectType !== 'plain' ? plan.result.entry : undefined;
      const normalizedFiles = plan.result.files;
      const importSource = {
        provider: plan.source === 'zip' ? ('archive' as const) : ('local' as const),
        importKind: plan.source === 'zip' ? ('archive' as const) : ('local' as const),
        importedAt: Date.now(),
      };

      // Inspect imported manifests for npm install lifecycle hooks; require explicit
      // trust consent before executing scripts when hooks are present.
      const {
        inspectPackageLifecycleHooks,
        computeExecutionConfigHash,
        runtimeTrustRegistry,
      } = await import('./services/webcontainer/runtimeTrust');
      const hookInfo = inspectPackageLifecycleHooks(normalizedFiles);
      const userConsented = !hookInfo.hasLifecycleHooks && trustDecision === 'trusted';
      const executionConfigHash = computeExecutionConfigHash(normalizedFiles);

      // Persist external imports as 'untrusted' with config-hash-scoped consent so
      // unchanged reopens run seamlessly while package/build-config mutations
      // trigger automatic revalidation.
      const record = await createProjectRecord({
        name: projectName,
        editorStyle: 'vscode',
        projectType,
        entry,
        files: normalizedFiles,
        importSource,
        trustLevel: 'untrusted',
      });

      if (!record) {
        toast.error('Could not save that import as a project. This browser may be blocking storage.');
        return;
      }

      runtimeTrustRegistry.setTrust(record.id, 'untrusted', {
        source: importSource.provider,
        executionConfigHash,
        userConsented,
      });
      if (!isCurrentTransition(transition)) {
        // Stale completion: the record is stored and listed, but must not
        // seize the editor from the newer selection.
        setProjects((current) => [record, ...current]);
        return;
      }

      setProjects((current) => [record, ...current]);
      writeActiveProjectId(record.id);
      setActiveProjectId(record.id);
      setActiveProject(record);
      applyProjectToEditor(record, normalizedFiles, { navigate: true });
      setIsOpeningProject(false);
      toast.success(`Imported "${record.name}" as a new project.`);
    },
    [applyProjectToEditor, flushProjectSave, beginTransition, isCurrentTransition],
  );

  const handleImportPlan = useCallback(
    (plan: ImportPlanType) => {
      if (plan.result.files.length === 0 && plan.detection.kind !== 'fullstack') {
        /*
         * Reached by the pickers as well as by a drop, so the wording stays
         * neutral about how the files arrived.
         */
        toast.error('No supported files were found. Expected .html, .css, .js, .jsx, .ts, .tsx, .vue or .json.');
        return;
      }

      /*
       * A single HTML/CSS/JS file dropped into a plain project needs no
       * ceremony: it routes straight to its panel. The review step exists to
       * catch a *mode change* the user did not ask for, and there is none here.
       */
      const isSingleCoreFile =
        /*
         * An import that becomes its own project never takes this shortcut, even
         * when it happens to hold one file: a folder containing only `index.html`
         * is still a folder the user asked to open, and it goes to review so the
         * project it creates is the one they confirmed.
         */
        !importShouldCreateProject(plan) &&
        plan.result.files.length === 1 &&
        plan.detection.kind === 'simple' &&
        fileProject.projectType === 'plain' &&
        ['html', 'css', 'javascript'].includes(plan.result.files[0].language);

      // Whichever surface started the import, it is finished with now.
      setShowImport(false);

      if (isSingleCoreFile) {
        handleImportResult({ ...plan.result, projectType: 'plain', entry: undefined });
        return;
      }

      setImportPlan(plan);
    },
    [fileProject.projectType, handleImportResult, importShouldCreateProject],
  );

  const {
    isDragging: isImportDragging,
    isPreparing: isImportPreparing,
    importFiles,
  } = useImportDrop({
    onPlan: handleImportPlan,
    onError: (message) => toast.error(message),
    // A drop while the review modal is open would race with the pending plan.
    disabled: importPlan !== null,
  });

  /** Applies a reviewed plan, honouring any override the user chose. */
  const handleConfirmImport = useCallback(
    async (input: DetectedKind | ImportConfirmationPayload) => {
      if (!importPlan) return;

      const kind: DetectedKind = typeof input === 'string' ? input : input.kind;
      const trustDecision: 'trusted' | 'untrusted' =
        typeof input === 'object' && input.trustDecision === 'trusted' ? 'trusted' : 'untrusted';
      const isNewProject =
        typeof input === 'object'
          ? input.isNewProject
          : importShouldCreateProject(importPlan);
      const chosenName =
        typeof input === 'object' && input.projectName
          ? input.projectName
          : projectNameFromImport(importPlan);

      if (isNewProject) {
        const plan = importPlan;
        setImportPlan(null);
        void createProjectFromImport(plan, kind, chosenName, trustDecision);
        return;
      }

      const projectType: ProjectType =
        kind === 'react' ? 'react' : kind === 'vue' ? 'vue' : 'plain';
      const incoming = importPlan.result.files;

      const entry =
        kind === 'fullstack' || projectType !== 'plain'
          ? importPlan.result.entry
          : undefined;

      const prevFullStack = fullStackProjectRef.current;
      const mergedFiles =
        kind === 'fullstack' || !prevFullStack
          ? incoming
          : (() => {
              const byPath = new Map(prevFullStack.files.map((file) => [file.path, file]));
              for (const file of incoming) byPath.set(file.path, file);
              return Array.from(byPath.values());
            })();
      const nextProjectType: ProjectType =
        kind === 'fullstack' || !prevFullStack
          ? projectType
          : prevFullStack.projectType === 'plain'
            ? projectType
            : prevFullStack.projectType;
      const nextEntry =
        kind === 'fullstack' || !prevFullStack
          ? entry
          : prevFullStack.entry ?? entry;

      setFullStackProject((current) => {
        if (kind === 'fullstack' || !current) {
          return {
            projectType,
            files: incoming,
            entry,
          };
        }
        const byPath = new Map(current.files.map((file) => [file.path, file]));
        for (const file of incoming) byPath.set(file.path, file);
        return {
          projectType: current.projectType === 'plain' ? projectType : current.projectType,
          files: Array.from(byPath.values()),
          entry: current.entry ?? entry,
        };
      });
      const { applyImport } = await import('./services/projectImportService');
      setFileProject((current) => {
        if (kind === 'fullstack') {
          return { projectType, files: incoming, entry };
        }
        return applyImport(current, {
          ...importPlan.result,
          files: incoming,
          projectType,
          entry,
        }).project;
      });
      setVsCodeReturn({ projectType: nextProjectType, entry: nextEntry });
      setIsVSCodeRoute(true);
      setIsRestoringWorkspace(false);
      if (!activeProjectId) {
        navigateTo(VSCODE_ROUTE);
      }

      const {
        inspectPackageLifecycleHooks: inspectOverwriteHooks,
        computeExecutionConfigHash: computeOverwriteHash,
        runtimeTrustRegistry: overwriteTrustRegistry,
      } = await import('./services/webcontainer/runtimeTrust');
      const overwriteHooks = inspectOverwriteHooks(mergedFiles);
      const overwriteConsented = !overwriteHooks.hasLifecycleHooks && trustDecision === 'trusted';
      const mountOwnerProjectId = activeProjectIdRef.current ?? undefined;
      if (mountOwnerProjectId) {
        overwriteTrustRegistry.setTrust(mountOwnerProjectId, 'untrusted', {
          source: importPlan.source === 'zip' ? 'archive' : 'local',
          executionConfigHash: computeOverwriteHash(mergedFiles),
          userConsented: overwriteConsented,
        });
      }
      if (mountOwnerProjectId && activeProject && activeProject.projectType !== nextProjectType) {
        void updateProject(mountOwnerProjectId, {
          projectType: nextProjectType,
          entry: nextEntry,
        }).then((updated) => {
          if (updated && activeProjectIdRef.current === mountOwnerProjectId) {
            setActiveProject(updated);
            setProjects((list) => list.map((p) => (p.id === updated.id ? updated : p)));
          }
        });
      }
      if (overwriteConsented) {
        void loadWebContainerService().then(async ({ webcontainerService }) => {
          if (mountOwnerProjectId && activeProjectIdRef.current !== mountOwnerProjectId) return;
          await webcontainerService.mountProject(
            mergedFiles,
            undefined,
            nextProjectType,
            mountOwnerProjectId,
          );
          if (mountOwnerProjectId && activeProjectIdRef.current !== mountOwnerProjectId) return;
          webcontainerService.requestRestart(
            kind === 'fullstack' ? 'Full-stack project detected' : 'Imported files loaded',
          );
        });
      }

      setImportPlan(null);
      toast.success(
        !overwriteConsented
          ? `Imported ${incoming.length} file${incoming.length === 1 ? '' : 's'} in Restricted Mode.`
          : kind === 'fullstack'
            ? 'Full-stack project detected — WebContainer environment ready.'
            : `Imported ${incoming.length} file${incoming.length === 1 ? '' : 's'} into VS Code IDE.`,
      );
    },
    [
      importPlan,
      importShouldCreateProject,
      createProjectFromImport,
      activeProjectId,
      activeProject,
    ],
  );

  /** Applies an edit made in VS Code mode, scoped to its originating project. */
  const handleFullStackFileChange = useCallback(
    (path: string, content: string, ownerProjectId?: string) => {
      const activeId = activeProjectIdRef.current;
      const targetId = ownerProjectId ?? activeId;
      // Delayed write from a previously active project: route only to its own buffer
      // and never mutate the currently active project state.
      if (ownerProjectId && activeId && ownerProjectId !== activeId) {
        const foreignBuf = projectBuffersRef.current.get(ownerProjectId);
        if (foreignBuf) {
          const nextFiles = foreignBuf.project.files.map((file) =>
            file.path === path ? { ...file, content } : file,
          );
          foreignBuf.project = { ...foreignBuf.project, files: nextFiles };
          foreignBuf.pendingSave = { projectId: ownerProjectId, files: nextFiles };
        }
        return;
      }
      setFullStackProject((current) => {
        if (!current) return current;
        const next = {
          ...current,
          files: current.files.map((file) => (file.path === path ? { ...file, content } : file)),
        };
        fullStackProjectRef.current = next;
        if (targetId) {
          const buf = projectBuffersRef.current.get(targetId);
          if (buf) {
            buf.project = next;
            buf.pendingSave = { projectId: targetId, files: next.files };
          }
        }
        return next;
      });
    },
    [],
  );

  /** Creates a new file in VS Code mode and syncs to WebContainer VFS. */
  const syncFoldersForActiveProject = useCallback((nextFolders: string[]) => {
    const clean = sanitizeFolderPaths(nextFolders);
    const pid = activeProjectIdRef.current;
    if (pid && !isGuestProjectId(pid)) {
      void saveProjectFolders(pid, clean);
      setActiveProject((prev) => (prev && prev.id === pid ? { ...prev, folders: clean } : prev));
      setProjects((prev) => prev.map((p) => (p.id === pid ? { ...p, folders: clean } : p)));
      const buf = projectBuffersRef.current.get(pid);
      if (buf) {
        buf.record = { ...buf.record, folders: clean };
        buf.project = { ...buf.project, folders: clean };
      }
    }
    return clean;
  }, []);

  const handleFullStackCreateFolder = useCallback((folderPath: string): boolean => {
    const current = fullStackProjectRef.current;
    if (!current) return false;
    const existing = [
      ...current.files.map((f) => f.path),
      ...(current.folders ?? []),
    ];
    const checked = validateWorkspaceFolder(folderPath, existing);
    if (!checked.valid) {
      toast.error(checked.error ?? 'Invalid folder name.');
      return false;
    }
    const nextFolders = syncFoldersForActiveProject([...(current.folders ?? []), checked.path]);
    const nextProject = { ...current, folders: nextFolders };
    fullStackProjectRef.current = nextProject;
    setFullStackProject(nextProject);
    return true;
  }, [syncFoldersForActiveProject]);

  const handleFullStackCreateFile = useCallback((path: string, content = ''): boolean => {
    const current = fullStackProjectRef.current;
    if (!current) return false;
    // Central strict validation: the tree's own checks are a first pass only,
    // so traversal, extensions and case-insensitive collisions are enforced
    // here where the project files are actually owned. Rejections never reach
    // the store and report false so no phantom tab opens.
    const checked = validateWorkspacePath(
      path,
      current.projectType,
      current.files.map((f) => f.path),
    );
    if (!checked.valid) {
      toast.error(checked.error ?? 'Invalid file name.');
      return false;
    }
    const safePath = checked.path;
    setFullStackProject((prev) => {
      if (!prev) return prev;
      if (prev.files.some((f) => f.path === safePath)) {
        const next = {
          ...prev,
          files: prev.files.map((f) => (f.path === safePath ? { ...f, content } : f)),
        };
        fullStackProjectRef.current = next;
        return next;
      }
      const next = {
        ...prev,
        files: [...prev.files, { path: safePath, content, language: languageForPath(safePath) }],
      };
      fullStackProjectRef.current = next;
      return next;
    });
    const ownerId = activeProjectIdRef.current;
    syncWebContainerFile(safePath, content, ownerId, activeProjectIdRef);
    return true;
  }, []);

  /** Renames a file or folder in VS Code mode and syncs to WebContainer VFS. */
  const handleFullStackRenameFile = useCallback((oldPath: string, newPath: string): boolean => {
    const current = fullStackProjectRef.current;
    if (!current) return false;
    const existing = current.files.map((f) => f.path);
    const isFolderRename = !current.files.some((f) => f.path === oldPath);
    // Same central validation as creation: renames onto an existing,
    // case-colliding, traversal or wrong-extension path are rejected before
    // any store or tab update, so no silent overwrite or duplicate records.
    // Folders carry no extension, so they validate under folder rules.
    const checked = isFolderRename
      ? validateWorkspaceFolder(newPath, existing, oldPath)
      : validateWorkspacePath(newPath, current.projectType, existing, oldPath);
    if (!checked.valid) {
      toast.error(checked.error ?? 'Invalid file name.');
      return false;
    }
    const safeNewPath = checked.path;
    setFullStackProject((prev) => {
      if (!prev) return prev;
      const fileToRename = prev.files.find((f) => f.path === oldPath);
      if (fileToRename) {
        const next = {
          ...prev,
          files: prev.files.map((f) =>
            f.path === oldPath
              ? { ...f, path: safeNewPath, language: languageForPath(safeNewPath) }
              : f,
          ),
        };
        fullStackProjectRef.current = next;
        return next;
      }
      // Folder rename: remap both descendant files and explicit folder metadata
      const oldClean = oldPath.replace(/\/+$/, '');
      const newClean = safeNewPath.replace(/\/+$/, '');
      const oldPrefix = `${oldClean}/`;
      const newPrefix = `${newClean}/`;
      const nextFolders = syncFoldersForActiveProject(
        (prev.folders ?? []).map((dir) => {
          if (dir === oldClean) return newClean;
          if (dir.startsWith(oldPrefix)) return newPrefix + dir.slice(oldPrefix.length);
          return dir;
        }),
      );
      const next = {
        ...prev,
        folders: nextFolders,
        files: prev.files.map((f) => {
          if (f.path.startsWith(oldPrefix)) {
            const renamed = newPrefix + f.path.slice(oldPrefix.length);
            return { ...f, path: renamed, language: languageForPath(renamed) };
          }
          return f;
        }),
      };
      fullStackProjectRef.current = next;
      return next;
    });
    return true;
  }, [syncFoldersForActiveProject]);

  /** Deletes a file or directory in VS Code mode and removes from WebContainer VFS. */
  const handleFullStackDeleteFile = useCallback((path: string): boolean => {
    const clean = path.replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!clean || clean === '.' || clean.startsWith('../')) return false;

    setFullStackProject((current) => {
      if (!current) return current;
      const isExactFile = current.files.some((f) => f.path === clean);
      if (isExactFile) {
        const next = {
          ...current,
          files: current.files.filter((f) => f.path !== clean),
        };
        fullStackProjectRef.current = next;
        return next;
      }
      // Folder delete: remove descendant files and matching/nested explicit folder entries
      const folderClean = clean.replace(/\/+$/, '');
      const folderPrefix = `${folderClean}/`;
      const nextFolders = syncFoldersForActiveProject(
        (current.folders ?? []).filter((dir) => dir !== folderClean && !dir.startsWith(folderPrefix)),
      );
      const next = {
        ...current,
        folders: nextFolders,
        files: current.files.filter((f) => !f.path.startsWith(folderPrefix)),
      };
      fullStackProjectRef.current = next;
      return next;
    });
    return true;
  }, [syncFoldersForActiveProject]);

  /** Duplicates a file in VS Code mode and syncs to WebContainer VFS. */
  const handleFullStackDuplicateFile = useCallback((path: string) => {
    setFullStackProject((current) => {
      if (!current) return current;
      const original = current.files.find((f) => f.path === path);
      if (!original) return current;

      const lastDot = path.lastIndexOf('.');
      let newPath: string;
      if (lastDot !== -1) {
        const base = path.slice(0, lastDot);
        const ext = path.slice(lastDot);
        newPath = `${base}.copy${ext}`;
        let counter = 1;
        while (current.files.some((f) => f.path === newPath)) {
          counter += 1;
          newPath = `${base}.copy-${counter}${ext}`;
        }
      } else {
        newPath = `${path}.copy`;
      }

      const ownerId = activeProjectIdRef.current;
      syncWebContainerFile(newPath, original.content, ownerId, activeProjectIdRef);
      const next = {
        ...current,
        files: [
          ...current.files,
          { path: newPath, content: original.content, language: languageForPath(newPath) },
        ],
      };
      fullStackProjectRef.current = next;
      if (ownerId) {
        const buf = projectBuffersRef.current.get(ownerId);
        if (buf) {
          buf.project = next;
          buf.pendingSave = { projectId: ownerId, files: next.files };
        }
      }
      return next;
    });
  }, []);

  const handleReturnToDashboardRef = React.useRef<(() => Promise<void>) | null>(null);

  /** Exits the VS Code workspace cleanly back to the Projects Dashboard. */
  const handleExitFullStack = useCallback(() => {
    if (handleReturnToDashboardRef.current) {
      void handleReturnToDashboardRef.current();
      return;
    }
    setFullStackProject(null);
    setVsCodeReturn(null);
    setIsVSCodeRoute(false);
    setIsRestoringWorkspace(false);
    if (!activeProjectId) {
      void clearWorkspace();
    }
    navigateTo(PROJECTS_ROUTE);
  }, [activeProjectId]);

  /**
   * Adds files into the project already open in VS Code mode.
   *
   * Runs the *same* `buildImportPlan` pipeline as every other import path, so
   * extension filtering, `node_modules` pruning, zip expansion and folder
   * traversal all behave identically — then merges the result instead of
   * replacing the project, because the Explorer's Load/drop affordances mean "add
   * to what I am looking at", not "start again". Files at an existing path are
   * overwritten, which is what re-importing an edited file should do.
   */
  const handleAddToFullStackProject = useCallback(
    async (input: {
      files?: File[];
      entries?: unknown[];
      handles?: Promise<unknown>[];
      unreadableDirectories?: string[];
    }) => {
      try {
        const engine = await loadChunk(
          () => import('./services/import/importEngine'),
          'The import engine',
        );
        const plan = await engine.buildImportPlan(input);
        const incoming = plan.result.files;

        if (incoming.length === 0) {
          toast.error('No supported files were found in that drop.');
          return;
        }

        const isFolderOrZip = plan.source === 'folder' || plan.source === 'zip';
        const hasPackageJson = incoming.some((f) => /(^|\/)package\.json$/i.test(f.path));

        setFullStackProject((current) => {
          if (isFolderOrZip) {
            // When opening a new folder/project, cleanly replace the workspace files
            return {
              projectType: plan.result.projectType ?? 'plain',
              entry: plan.result.entry,
              files: incoming,
            };
          }
          const byPath = new Map((current?.files ?? []).map((file) => [file.path, file]));
          for (const file of incoming) byPath.set(file.path, file);
          return {
            projectType: current?.projectType ?? 'plain',
            entry: current?.entry ?? plan.result.entry,
            files: Array.from(byPath.values()),
          };
        });

        const existingPaths = new Set((fullStackProjectRef.current?.files ?? []).map((file) => file.path));
        const added = incoming.filter((file) => !existingPaths.has(file.path)).length;
        const replaced = incoming.length - added;

        // Automatically mount clean source files into WebContainer virtual filesystem
        // and trigger automatic dependencies installation & dev server startup!
        const mountOwnerProjectId = activeProjectIdRef.current ?? undefined;
        void loadChunk(
          () => import('./services/webcontainer/webcontainerService'),
          'WebContainer service',
        ).then(async ({ webcontainerService }) => {
          if (mountOwnerProjectId && activeProjectIdRef.current !== mountOwnerProjectId) return;
          const baseFiles = fullStackProjectRef.current?.files ?? [];
          const filesToMount = isFolderOrZip
            ? incoming
            : baseFiles
                .map((f) => {
                  const updated = incoming.find((inc) => inc.path === f.path);
                  return updated ?? f;
                })
                .concat(incoming.filter((inc) => !baseFiles.some((f) => f.path === inc.path)));

          await webcontainerService.mountProject(
            filesToMount,
            undefined,
            plan.result.projectType,
            mountOwnerProjectId,
          );
          if (mountOwnerProjectId && activeProjectIdRef.current !== mountOwnerProjectId) return;

          if (isFolderOrZip || hasPackageJson) {
            webcontainerService.requestRestart(
              isFolderOrZip ? 'New folder loaded' : 'Dependencies updated',
            );
          }
        });

        toast.success(
          isFolderOrZip
            ? `Loaded folder "${plan.sourceName}" (${incoming.length} files). Installing dependencies...`
            : replaced > 0
              ? `Added ${added} file${added === 1 ? '' : 's'}, updated ${replaced}.`
              : `Added ${added} file${added === 1 ? '' : 's'}.`,
        );
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Those files could not be added.');
      }
    },
    [],
  );

  /*
   * Rebuilds the workspace after a refresh, or on a direct visit to the route.
   *
   * Files only. Runtime processes are not auto-resumed on reload; execution
   * remains strictly browser-only and requires valid project trust.
   */
  useEffect(() => {
    if (!isRestoringWorkspace) return;

    /*
     * A project owns its own files, so the standalone workspace copy must not be
     * read back over them. That copy still matters for `/ide` reached without a
     * project, which is why it is skipped here rather than removed.
     */
    if (activeProjectId) {
      if (fullStackProject) {
        // Memory intact: nothing to restore.
        setIsRestoringWorkspace(false);
        return;
      }
      /*
       * A cold-start load (isOpeningProject) is already reading this project
       * from the route; it owns the flag and clears it when the files land.
       * Clearing it here would mount the mode with an empty project before
       * the load completes — and the file tree, initialized once from that
       * empty tree, keeps every nested folder collapsed even after the real
       * files arrive. So: wait, don't clear.
       */
      if (isOpeningProject) return;
      /*
       * Forward navigation back into the mode after a leave dropped the
       * in-memory project: reload it from IndexedDB through the guarded open
       * path. Without this the route renders an empty shell over an intact
       * store, and the next refresh would reopen that same emptiness.
       */
      const projectId = activeProjectId;
      const transition = beginTransition();
      void (async () => {
        const record = await getProject(projectId);
        // A newer user navigation started while reading: abandon the restore
        // rather than seizing the editor from under it.
        if (!isCurrentTransition(transition)) return;
        if (!record) {
          writeActiveProjectId(null);
          setActiveProjectId(null);
          setIsRestoringWorkspace(false);
          navigateTo(PROJECTS_ROUTE);
          return;
        }
        setIsRestoringWorkspace(false);
        const opener = handleOpenProjectRef.current;
        if (opener) await opener(record);
      })();
      return;
    }

    let cancelled = false;
    const finish = () => {
      if (!cancelled) setIsRestoringWorkspace(false);
    };

    void loadWorkspace().then((stored) => {
      if (cancelled) return;

      if (stored && stored.files.length > 0) {
        setFullStackProject({
          projectType: stored.projectType,
          files: stored.files,
          entry: stored.entry,
        });
        // Restores "leaving returns this to React/Vue" across the refresh.
        if (stored.returnTo) setVsCodeReturn(stored.returnTo);

        // Mount files and trigger WebContainer dev server startup on reload
        void loadChunk(
          () => import('./services/webcontainer/webcontainerService'),
          'WebContainer service',
        ).then(async ({ webcontainerService }) => {
          if (cancelled) return;
          await webcontainerService.mountProject(stored.files, undefined, stored.projectType);
          webcontainerService.requestRestart('Workspace restored on reload');
        });
      }

      finish();
    }, finish);

    return () => {
      cancelled = true;
    };
  }, [isRestoringWorkspace, activeProjectId, fullStackProject, isOpeningProject, beginTransition, isCurrentTransition]);

  /*
   * Records the workspace as it changes, debounced so typing does not write on
   * every keystroke.
   *
   * The `isRestoringWorkspace` guard is load-bearing: without it the empty
   * starting state would be written over the stored workspace before the read
   * that is about to replace it has even resolved.
   */
  useEffect(() => {
    if (!isVSCodeRoute || isRestoringWorkspace) return;
    if (!fullStackProject || fullStackProject.files.length === 0) return;
    // With a project open, the project autosave is the one writer. Two writers for
    // the same files would each restore a different version on the next visit.
    if (activeProjectId) return;

    const timer = window.setTimeout(() => {
      void saveWorkspace(fullStackProject, vsCodeReturn);
    }, WORKSPACE_SAVE_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [isVSCodeRoute, isRestoringWorkspace, fullStackProject, vsCodeReturn, activeProjectId]);

  /*
   * Back and Forward across dashboard, project, and editor routes.
   *
   * The URL is truth: every branch resolves the newly arrived-at address
   * without pushing (navigation already happened — pushing would stack a
   * duplicate the user must press through twice). Project switches reuse the
   * guarded open path, so failed saves block the switch and repair the URL
   * instead of stranding the screen and the address in disagreement. No branch
   * starts saves, resets, or installs: `popstate` only ever moves selection.
   */
  useEffect(() => {
    // Where Back/Forward should land the user if a guarded switch refuses.
    const fallbackUrl = activeProjectId
      ? projectIdeUrl(activeProjectId)
      : PROJECTS_ROUTE;

    const leaveToNonProject = async (unavailable: string | null): Promise<boolean> => {
      const transition = beginTransition();
      const flushed = await flushProjectSave();
      if (flushed && !flushed.ok) {
        toast.error('Could not save the current project. Staying put so no edits are lost.');
        navigateReplace(fallbackUrl);
        return false;
      }
      if (!isCurrentTransition(transition)) return false;
      const { webcontainerService: wc } = await loadWebContainerService();
      await wc.flushFileSync();
      if (!isCurrentTransition(transition)) return false;
      wc.detachProject();
      savedFilesRef.current = null;
      setActiveProjectId(null);
      setActiveProject(null);
      setFullStackProject(null);
      setVsCodeReturn(null);
      setIsVSCodeRoute(false);
      setIsRestoringWorkspace(false);
      setUnavailableProjectId(unavailable);
      setProjects(await listProjects());
      return true;
    };

    const openUrlProject = async (
      projectId: string,
    ): Promise<void> => {
      const transition = beginTransition();
      setIsOpeningProject(true);
      const flushed = await flushProjectSave();
      if (flushed && !flushed.ok) {
        toast.error('Could not save the current project. Staying put so no edits are lost.');
        setIsOpeningProject(false);
        navigateReplace(fallbackUrl);
        return;
      }
      if (!isCurrentTransition(transition)) {
        setIsOpeningProject(false);
        return;
      }
      const record = await getProject(projectId);
      if (!isCurrentTransition(transition)) {
        setIsOpeningProject(false);
        return;
      }
      if (!record) {
        if (readActiveProjectId() === projectId) writeActiveProjectId(null);
        setActiveProjectId(null);
        setActiveProject(null);
        setFullStackProject(null);
        setVsCodeReturn(null);
        setIsVSCodeRoute(false);
        setIsRestoringWorkspace(false);
        setUnavailableProjectId(projectId);
        setIsOpeningProject(false);
        return;
      }
      const opener = handleOpenProjectRef.current;
      if (opener) {
        const ok = await opener(record, { replaceUrl: true });
        if (!ok) navigateReplace(fallbackUrl);
      } else {
        setIsOpeningProject(false);
      }
    };

    const handlePopState = () => {
      const route = parseAppRoute();

      if (route.kind === 'github-import' || route.kind === 'github-invalid') {
        setShowNewProject(false);
        setUnavailableProjectId(null);
        setDirectGitHubRoute(route);
        if (isVSCodeRoute || fullStackProject || activeProjectId) {
          void leaveToNonProject(null);
        }
        return;
      }

      setDirectGitHubRoute(null);

      // Canonical project screens (explicit id in the URL) — always route into VS Code IDE.
      if (route.kind === 'editor' || route.kind === 'ide' || route.kind === 'project') {
        if (activeProjectId === route.projectId) {
          if (!isVSCodeRoute || !fullStackProject) {
            // Re-hydrate from IndexedDB rather than copying fileProject (which may hold starter content).
            void openUrlProject(route.projectId);
            return;
          }
          navigateReplace(projectIdeUrl(route.projectId));
          return;
        }
        void openUrlProject(route.projectId);
        return;
      }

      // Unresolvable project URL: recovery screen, never another project.
      if (route.kind === 'invalid') {
        void leaveToNonProject(route.rawId);
        return;
      }

      // Creation screen: dashboard state plus the modal.
      if (route.kind === 'new') {
        setDashboardSection(getDashboardSection());
        if (activeProjectId || fullStackProject || isVSCodeRoute) {
          void leaveToNonProject(null).then((left) => {
            if (left) setShowNewProject(true);
          });
        } else {
          setUnavailableProjectId(null);
          setShowNewProject(true);
        }
        return;
      }

      // Dashboard shell section routes (Home, Projects, Collections, Templates, Settings, Docs).
      if (
        route.kind === 'dashboard' ||
        route.kind === 'collections' ||
        route.kind === 'collection-detail' ||
        route.kind === 'public-collection' ||
        route.kind === 'collection-invalid' ||
        route.kind === 'templates' ||
        route.kind === 'settings' ||
        route.kind === 'docs'
      ) {
        setShowNewProject(false);
        setDashboardSection(getDashboardSection());
        setActiveCollectionId(route.kind === 'collection-detail' ? route.collectionId : null);
        setPublicCollectionSlug(route.kind === 'public-collection' ? route.slug : null);
        setInvalidCollectionRawId(route.kind === 'collection-invalid' ? route.rawId : null);
        if (isVSCodeRoute || fullStackProject || activeProjectId || unavailableProjectId) {
          void leaveToNonProject(null);
        }
        return;
      }

      // Legacy static editor: resolve through pointer into VS Code IDE, or return to dashboard.
      if (route.kind === 'legacy-editor') {
        if (activeProjectId) {
          navigateReplace(projectIdeUrl(activeProjectId));
          return;
        }
        const id = readActiveProjectId();
        if (!id) {
          navigateReplace(PROJECTS_ROUTE);
          return;
        }
        void openUrlProject(id);
        return;
      }

      // Legacy IDE: resolve through pointer/memory, else the idle shell.
      if (route.kind === 'legacy-ide' || isVSCodeModePath()) {
        if (activeProjectId || readActiveProjectId()) {
          const id = activeProjectId ?? readActiveProjectId()!;
          if (activeProjectId === id && (isVSCodeRoute || fullStackProject)) return;
          void openUrlProject(id);
          return;
        }
        setIsVSCodeRoute(true);
        /*
         * Forward into the mode after having left it. Leaving cleared the
         * in-memory project, so it has to be read back rather than assumed.
         */
        if (!fullStackProject) setIsRestoringWorkspace(true);
        return;
      }

      // Dashboard (or anything else): leave any editor in memory. The stored
      // pointer is deliberately kept — only an explicit dashboard return or a
      // new open rewrites it — so Forward re-arms the same project.
      if (isVSCodeRoute || fullStackProject || activeProjectId || unavailableProjectId) {
        void leaveToNonProject(null);
      }
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [isVSCodeRoute, fullStackProject, activeProjectId, unavailableProjectId, fileProject, flushProjectSave, beginTransition, isCurrentTransition]);

  /**
   * Opens a project from the dashboard (or a deep link).
   *
   * Returns true when the switch completed; false when it was blocked (failed
   * flush) or superseded, so navigation-driven callers can repair the URL
   * instead of leaving the address and the screen in disagreement.
   */
  const persistOpenProjectsMetadata = useCallback(
    (ids: string[], nextActiveId: string | null) => {
      const existing = loadMultiProjectWorkspace();
      saveMultiProjectWorkspace({
        openProjectIds: ids,
        activeProjectId: nextActiveId,
        tabsByProject: existing.tabsByProject,
      });
    },
    [],
  );

  const handleDirtyPathsChange = useCallback((projectId: string, nextDirty: string[]) => {
    const buf = projectBuffersRef.current.get(projectId);
    if (buf) {
      buf.dirtyPaths = nextDirty;
    }
    setDirtyByProject((prev) => {
      const prevArr = prev[projectId] ?? [];
      if (
        prevArr.length === nextDirty.length &&
        prevArr.every((p, idx) => p === nextDirty[idx])
      ) {
        return prev;
      }
      return { ...prev, [projectId]: nextDirty };
    });
  }, []);

  const snapshotActiveProjectBuffer = useCallback(() => {
    const curId = activeProjectIdRef.current;
    const curProject = fullStackProjectRef.current;
    if (!curId || !curProject) return;
    const existing = projectBuffersRef.current.get(curId);
    const dirtyPaths = dirtyByProjectRef.current[curId] ?? existing?.dirtyPaths ?? [];
    const curRecord = existing?.record ?? activeProject;
    if (!curRecord) return;
    projectBuffersRef.current.set(curId, {
      record: curRecord,
      project: curProject,
      savedSnapshot: existing?.savedSnapshot ?? savedFilesRef.current ?? snapshotOf(curProject.files),
      pendingSave:
        pendingProjectSaveRef.current?.projectId === curId
          ? pendingProjectSaveRef.current
          : (existing?.pendingSave ?? null),
      dirtyPaths,
    });
  }, [activeProject]);

  const handleOpenProject = useCallback(
    async (
      record: ProjectRecord,
      options?: { replaceUrl?: boolean },
    ): Promise<boolean> => {
      const transition = beginTransition();
      setIsOpeningProject(true);
      openTransitionTargetRef.current = record.id;

      try {
        const mpCfg = multiProjectSettingsRef.current;
        const prevActiveId = activeProjectIdRef.current;

        if (mpCfg.enabled && prevActiveId && prevActiveId !== record.id) {
          // Preserve outgoing project's unsaved buffers & Monaco models instead of flushing/discarding!
          snapshotActiveProjectBuffer();
          const result = addOrFocusOpenProject(
            openProjectIdsRef.current,
            record.id,
            mpCfg.maxOpenProjects,
          );
          if (result.limitReached) {
            toast.error(
              `Open project limit reached (${result.openProjectIds.length}/${result.maxOpenProjects}). Close a project tab first.`,
            );
            return false;
          }

          // Honest singleton runtime handling: stop inactive runtime instead of faking suspension.
          const { webcontainerService: wc } = await loadWebContainerService();
          if (!isCurrentTransition(transition)) return false;
          if (mpCfg.inactiveRuntimePolicy === 'stop-and-restart' && wc.getState().activeProjectId === prevActiveId) {
            wc.detachProject(prevActiveId);
          }

          // If target project is ALREADY open in memory, switch instantly preserving dirty edits & undo stacks!
          const cached = projectBuffersRef.current.get(record.id);
          if (cached) {
            writeActiveProjectId(cached.record.id);
            setActiveProjectId(cached.record.id);
            setActiveProject(cached.record);
            savedFilesRef.current = cached.savedSnapshot;
            pendingProjectSaveRef.current = cached.pendingSave;
            seededFilesRef.current = null;
            setFullStackProject(cached.project);
            setFileProject(cached.project);
            setVsCodeReturn({ projectType: cached.record.projectType, entry: cached.record.entry });
            setIsVSCodeRoute(true);
            setIsRestoringWorkspace(false);
            setUnavailableProjectId(null);
            diagnosticsService.setProjectId(cached.record.id);
            setRestorePromptProjects([]);
            setOpenProjectIds(result.openProjectIds);
            persistOpenProjectsMetadata(result.openProjectIds, cached.record.id);
            wc.attachProject(cached.record.id);
            const canonical = projectIdeUrl(cached.record.id);
            if (!options?.replaceUrl) navigateTo(canonical);
            else navigateReplace(canonical);
            return true;
          }

          let opened = (await touchProject(record.id)) ?? record;
          const hydrated = await readProjectFilesStrict(record.id);
          if (!isCurrentTransition(transition)) return false;
          if (!hydrated.ok) {
            const msg = `Could not read files for "${opened.name}" from browser storage (${hydrated.error}). Your saved data was not modified.`;
            setStorageWriteError(msg);
            toast.error(msg, { id: 'project-hydration-error' });
            return false;
          }
          let files = hydrated.files;

          if (isLegacyPlainProject(opened)) {
            const migration = await migrateLegacyProjectToVSCode(opened.id);
            if (!isCurrentTransition(transition)) return false;
            if (!migration.ok || !migration.record || !migration.files) {
              toast.error('Legacy project needs manual export before opening.');
              return false;
            }
            opened = migration.record;
            files = migration.files;
          }

          const recoveredEmpty = files.length === 0;
          writeActiveProjectId(opened.id);
          setActiveProjectId(opened.id);
          setActiveProject(opened);
          setProjects((current) => [opened, ...current.filter((item) => item.id !== opened.id)]);
          setOpenProjectIds(result.openProjectIds);
          persistOpenProjectsMetadata(result.openProjectIds, opened.id);
          wc.attachProject(opened.id);
          applyProjectToEditor(opened, files, {
            navigate: !options?.replaceUrl,
            seededEmpty: recoveredEmpty,
          });
          return true;
        }

        const flushed = await flushProjectSave();
        if (flushed && !flushed.ok) {
          toast.error('Could not save the current project. Staying put so no edits are lost.');
          return false;
        }
        if (!isCurrentTransition(transition)) return false;

        const { webcontainerService: wc } = await loadWebContainerService();
        if (!isCurrentTransition(transition)) return false;
        const wcFlush = await wc.flushFileSync();
        if (!wcFlush.ok && wcFlush.failed.length > 0) {
          console.warn('[Navigation] Some pending writes failed to flush to WebContainer:', wcFlush.failed);
          toast.error('Could not flush pending changes to WebContainer filesystem. Staying put to protect edits.');
          return false;
        }
        if (!isCurrentTransition(transition)) return false;

        let opened = (await touchProject(record.id)) ?? record;
        const hydrated = await readProjectFilesStrict(record.id);
        if (!isCurrentTransition(transition)) return false;
        if (!hydrated.ok) {
          const msg = `Could not read files for "${opened.name}" from browser storage (${hydrated.error}). Your saved data was not modified.`;
          setStorageWriteError(msg);
          toast.error(msg, { id: 'project-hydration-error' });
          return false;
        }
        let files = hydrated.files;

        if (isLegacyPlainProject(opened)) {
          const migration = await migrateLegacyProjectToVSCode(opened.id);
          if (!isCurrentTransition(transition)) return false;
          if (!migration.ok || !migration.record || !migration.files) {
            setActiveProjectId(null);
            setActiveProject(null);
            setFullStackProject(null);
            setVsCodeReturn(null);
            setIsVSCodeRoute(false);
            setIsRestoringWorkspace(false);
            setLegacyMigrationRecovery({
              record: opened,
              files,
              reason: migration.reason ?? 'Project could not be migrated automatically.',
            });
            navigateReplace(PROJECTS_ROUTE);
            toast.error('Legacy project needs manual export before opening.');
            return false;
          }
          opened = migration.record;
          files = migration.files;
          toast.success(`Opened legacy project "${opened.name}" in VS Code IDE.`);
        }

        const recoveredEmpty = files.length === 0;
        const restored = files;
        if (recoveredEmpty && opened.fileCount > 0) {
          toast(`"${opened.name}" has no stored files — opened an empty workspace.`);
        }

        const nextOpenResult = mpCfg.enabled
          ? addOrFocusOpenProject(openProjectIdsRef.current, opened.id, mpCfg.maxOpenProjects)
          : { openProjectIds: [opened.id], activeProjectId: opened.id, alreadyOpen: false, limitReached: false, maxOpenProjects: 1 };

        writeActiveProjectId(opened.id);
        setActiveProjectId(opened.id);
        setActiveProject(opened);
        setProjects((current) => [opened, ...current.filter((item) => item.id !== opened.id)]);
        setOpenProjectIds(nextOpenResult.openProjectIds);
        if (mpCfg.enabled) {
          persistOpenProjectsMetadata(nextOpenResult.openProjectIds, opened.id);
        }

        wc.attachProject(opened.id);
        setRestorePromptProjects([]);
        applyProjectToEditor(opened, restored, {
          navigate: !options?.replaceUrl,
          seededEmpty: recoveredEmpty,
        });
        return true;
      } finally {
        if (openTransitionTargetRef.current === record.id) {
          openTransitionTargetRef.current = null;
        }
        if (isCurrentTransition(transition)) {
          setIsOpeningProject(false);
        }
      }
    },
    [
      applyProjectToEditor,
      flushProjectSave,
      beginTransition,
      isCurrentTransition,
      persistOpenProjectsMetadata,
      snapshotActiveProjectBuffer,
    ],
  );
  handleOpenProjectRef.current = handleOpenProject;

  const finalizeCloseProjectTab = useCallback(
    async (closingId: string) => {
      // Clear non-Monaco session/diagnostic caches immediately; detach editor before async awaits.
      const win = typeof window !== 'undefined'
        ? (window as unknown as {
            monaco?: Parameters<typeof disposeProjectMonacoModels>[0];
            currentEditor?: Parameters<typeof detachProjectMonacoEditors>[2];
          })
        : undefined;
      detachProjectMonacoEditors(win?.monaco, closingId, win?.currentEditor);
      workspaceSessionRegistry.clearProject(closingId);
      diagnosticsService.clearProjectDiagnostics(closingId);
      projectBuffersRef.current.delete(closingId);
      setDirtyByProject((prev) => {
        if (!(closingId in prev)) return prev;
        const copy = { ...prev };
        delete copy[closingId];
        return copy;
      });
      if (pendingProjectSaveRef.current?.projectId === closingId) {
        pendingProjectSaveRef.current = null;
      }

      const { webcontainerService: wc } = await loadWebContainerService();
      if (wc.getState().activeProjectId === closingId) {
        wc.detachProject(closingId);
      }

      const { openProjectIds: nextIds, activeProjectId: nextActiveId } = removeOpenProject(
        openProjectIdsRef.current,
        activeProjectIdRef.current,
        closingId,
      );
      setOpenProjectIds(nextIds);
      persistOpenProjectsMetadata(nextIds, nextActiveId);

      // Defer disposal until after React detaches/unmounts the closing project's editor view.
      // Re-check openProjectIdsRef so an immediate reopen never loses its fresh models.
      const scheduleDispose = () => {
        if (!openProjectIdsRef.current.includes(closingId)) {
          disposeProjectMonacoModels(win?.monaco, closingId, win?.currentEditor);
        }
      };

      if (activeProjectIdRef.current !== closingId) {
        if (typeof window !== 'undefined') window.setTimeout(scheduleDispose, 0);
        else scheduleDispose();
        return;
      }

      if (nextActiveId) {
        const nextRec =
          projectBuffersRef.current.get(nextActiveId)?.record ??
          projects.find((p) => p.id === nextActiveId) ??
          (await getProject(nextActiveId));
        if (nextRec) {
          await handleOpenProject(nextRec, { replaceUrl: true });
          if (typeof window !== 'undefined') window.setTimeout(scheduleDispose, 0);
          else scheduleDispose();
          return;
        }
      }

      savedFilesRef.current = null;
      writeActiveProjectId(null);
      setActiveProjectId(null);
      setActiveProject(null);
      setFullStackProject(null);
      setVsCodeReturn(null);
      setIsVSCodeRoute(false);
      setIsRestoringWorkspace(false);
      setDashboardSection('projects');
      navigateTo(PROJECTS_ROUTE);
      if (typeof window !== 'undefined') window.setTimeout(scheduleDispose, 0);
      else scheduleDispose();
    },
    [handleOpenProject, persistOpenProjectsMetadata, projects],
  );

  const handleRequestCloseProject = useCallback(
    (closingId: string) => {
      if (closingId === activeProjectIdRef.current) {
        snapshotActiveProjectBuffer();
      }
      const buf = projectBuffersRef.current.get(closingId);
      const dirtyPaths = dirtyByProjectRef.current[closingId] ?? buf?.dirtyPaths ?? [];
      const hasPendingDiff = Boolean(
        buf?.pendingSave &&
          buf.pendingSave.files.some((f) => buf.savedSnapshot.get(f.path) !== f.content),
      );
      const dirtyCount = dirtyPaths.length || (hasPendingDiff ? 1 : 0);
      if (dirtyCount > 0) {
        const name =
          buf?.record.name ?? projects.find((p) => p.id === closingId)?.name ?? 'Project';
        setClosingProjectState({
          projectId: closingId,
          name,
          dirtyCount,
          error: null,
          isSaving: false,
        });
        return;
      }
      void finalizeCloseProjectTab(closingId);
    },
    [finalizeCloseProjectTab, projects, snapshotActiveProjectBuffer],
  );

  const handleConfirmSaveAndClose = useCallback(async () => {
    if (!closingProjectState) return;
    const { projectId } = closingProjectState;
    setClosingProjectState((prev) => (prev ? { ...prev, isSaving: true, error: null } : null));
    const saved = await flushProjectSave(projectId);
    if (saved && !saved.ok) {
      setClosingProjectState((prev) =>
        prev
          ? {
              ...prev,
              isSaving: false,
              error: 'Failed to save changes to IndexedDB. Project tab remains open to protect your work.',
            }
          : null,
      );
      return;
    }
    setClosingProjectState(null);
    await finalizeCloseProjectTab(projectId);
  }, [closingProjectState, finalizeCloseProjectTab, flushProjectSave]);

  const handleConfirmDiscardAndClose = useCallback(async () => {
    if (!closingProjectState) return;
    const { projectId } = closingProjectState;
    setClosingProjectState(null);
    await finalizeCloseProjectTab(projectId);
  }, [closingProjectState, finalizeCloseProjectTab]);

  const handleOpenResourcePanel = useCallback(async () => {
    setIsResourcePanelOpen(true);
    try {
      const { resourceScheduler } = await import('./services/runtime/runtimeScheduler');
      setResourceSnapshot(resourceScheduler.getSnapshot());
    } catch {
      // Keep safe empty snapshot when scheduler chunk cannot load.
    }
  }, []);

  const handleOpenProjectById = useCallback(
    async (projectId: string) => {
      const existing =
        projectBuffersRef.current.get(projectId)?.record ??
        projects.find((p) => p.id === projectId) ??
        (await getProject(projectId));
      if (!existing) {
        toast.error('That project could not be found (it may have been deleted).');
        return;
      }
      await handleOpenProject(existing);
    },
    [handleOpenProject, projects],
  );

  const handleNavigateToProjectLocation = useCallback(
    async (projectId: string, path: string, line?: number, column?: number) => {
      const seq = Date.now();
      setPendingNavTarget({ projectId, path, line, column, seq });
      if (projectId !== activeProjectIdRef.current) {
        await handleOpenProjectById(projectId);
      }
    },
    [handleOpenProjectById],
  );

  const handleCopiedFileToProject = useCallback(
    (result: { destinationProjectId?: string; copiedFile?: ProjectFile }) => {
      const dstId = result.destinationProjectId;
      const copied = result.copiedFile;
      if (!dstId || !copied) return;
      const buf = projectBuffersRef.current.get(dstId);
      if (buf) {
        const exists = buf.project.files.some((f) => f.path === copied.path);
        const nextFiles = exists
          ? buf.project.files.map((f) => (f.path === copied.path ? copied : f))
          : [...buf.project.files, copied];
        buf.project = { ...buf.project, files: nextFiles };
        buf.savedSnapshot = new Map(buf.savedSnapshot).set(copied.path, copied.content);
        if (activeProjectIdRef.current === dstId) {
          setFullStackProject(buf.project);
        }
      }
    },
    [],
  );

  const handleCloseAllSaveAndClose = useCallback(async () => {
    snapshotActiveProjectBuffer();
    const ids = [...openProjectIdsRef.current];
    setIsClosingAll(true);
    setCloseAllFailures([]);
    const failures: Array<{ id: string; name: string; reason: string }> = [];

    for (const id of ids) {
      const buf = projectBuffersRef.current.get(id);
      const dirty = (dirtyByProjectRef.current[id] ?? buf?.dirtyPaths ?? []).length > 0;
      if (dirty || buf?.pendingSave) {
        const saved = await flushProjectSave(id);
        if (saved && !saved.ok) {
          const name = buf?.record.name ?? projects.find((p) => p.id === id)?.name ?? id;
          failures.push({ id, name, reason: 'Failed to persist changes to IndexedDB.' });
        }
      }
    }

    setIsClosingAll(false);
    if (failures.length > 0) {
      setCloseAllFailures(failures);
      toast.error(`${failures.length} project(s) could not be saved and remain open.`);
      return;
    }

    const { webcontainerService: wc } = await loadWebContainerService();
    wc.detachProject();

    const win =
      typeof window !== 'undefined'
        ? (window as unknown as {
            monaco?: Parameters<typeof disposeProjectMonacoModels>[0];
            currentEditor?: Parameters<typeof detachProjectMonacoEditors>[2];
          })
        : undefined;
    for (const id of ids) {
      detachProjectMonacoEditors(win?.monaco, id, win?.currentEditor);
      workspaceSessionRegistry.clearProject(id);
      diagnosticsService.clearProjectDiagnostics(id);
      projectBuffersRef.current.delete(id);
    }

    setDirtyByProject({});
    setOpenProjectIds([]);
    persistOpenProjectsMetadata([], null);
    pendingProjectSaveRef.current = null;
    savedFilesRef.current = null;
    writeActiveProjectId(null);
    setActiveProjectId(null);
    setActiveProject(null);
    setFullStackProject(null);
    setVsCodeReturn(null);
    setIsVSCodeRoute(false);
    setIsCloseAllModalOpen(false);
    setDashboardSection('projects');
    navigateTo(PROJECTS_ROUTE);
    // Dispose closing models on the next macrotask after React unmounts VSCodeMode/Editor
    // to prevent in-flight Monaco worker RPCs from rejecting with unhandled `Canceled` errors.
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        for (const id of ids) {
          if (!openProjectIdsRef.current.includes(id)) {
            disposeProjectMonacoModels(win?.monaco, id, win?.currentEditor);
          }
        }
      }, 0);
    } else {
      for (const id of ids) {
        disposeProjectMonacoModels(win?.monaco, id, win?.currentEditor);
      }
    }
    toast.success('Closed all project tabs. Saved projects remain in your dashboard.');
  }, [flushProjectSave, persistOpenProjectsMetadata, projects, snapshotActiveProjectBuffer]);

  const handleCloseAllDiscardAndClose = useCallback(async () => {
    const ids = [...openProjectIdsRef.current];
    const { webcontainerService: wc } = await loadWebContainerService();
    wc.detachProject();
    const win =
      typeof window !== 'undefined'
        ? (window as unknown as {
            monaco?: Parameters<typeof disposeProjectMonacoModels>[0];
            currentEditor?: Parameters<typeof detachProjectMonacoEditors>[2];
          })
        : undefined;
    for (const id of ids) {
      detachProjectMonacoEditors(win?.monaco, id, win?.currentEditor);
      workspaceSessionRegistry.clearProject(id);
      diagnosticsService.clearProjectDiagnostics(id);
      projectBuffersRef.current.delete(id);
    }
    setDirtyByProject({});
    setOpenProjectIds([]);
    persistOpenProjectsMetadata([], null);
    pendingProjectSaveRef.current = null;
    savedFilesRef.current = null;
    writeActiveProjectId(null);
    setActiveProjectId(null);
    setActiveProject(null);
    setFullStackProject(null);
    setVsCodeReturn(null);
    setIsVSCodeRoute(false);
    setIsCloseAllModalOpen(false);
    setCloseAllFailures([]);
    setDashboardSection('projects');
    navigateTo(PROJECTS_ROUTE);
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        for (const id of ids) {
          if (!openProjectIdsRef.current.includes(id)) {
            disposeProjectMonacoModels(win?.monaco, id, win?.currentEditor);
          }
        }
      }, 0);
    } else {
      for (const id of ids) {
        disposeProjectMonacoModels(win?.monaco, id, win?.currentEditor);
      }
    }
  }, [persistOpenProjectsMetadata]);



  /** Creates a project from the New Project modal and opens it. */
  const handleCreateProject = useCallback(
    async (
      {
        name,
        template,
        unifiedTemplateId,
        selectedTemplate,
      }: NewProjectSubmitPayload,
      options?: { signal?: AbortSignal; onProgress?: (progress: RemoteLoadProgress) => void },
    ): Promise<boolean | void> => {
      const transition = beginTransition();
      if (template !== 'empty') setIsOpeningProject(true);

      const flushed = await flushProjectSave();
      if (flushed && !flushed.ok) {
        toast.error('Could not save the current project. Staying put so no edits are lost.');
        setIsOpeningProject(false);
        return false;
      }
      if (!isCurrentTransition(transition)) {
        setIsOpeningProject(false);
        return false;
      }

      let projectType: ProjectType = 'plain';
      let entry: string | undefined;
      let files: ProjectFile[];
      let trustLevel: 'trusted' | 'untrusted' = 'trusted';
      let createdTemplateId: string | undefined;
      let remoteSourceRevision: string | undefined;

      if (template === 'unified' && unifiedTemplateId) {
        try {
          const {
            generateTemplateProjectFiles,
            unifiedTemplateRegistry,
          } = await import('./services/templates/unifiedTemplateRegistry');
          const result = await generateTemplateProjectFiles(unifiedTemplateId, {
            signal: options?.signal,
            onProgress: options?.onProgress,
          });
          const descriptor = result.descriptor;
          projectType = descriptor.projectType ?? 'plain';
          files = result.files;
          createdTemplateId = descriptor.id;
          trustLevel = result.trustVerified ? 'trusted' : 'untrusted';
          remoteSourceRevision = result.verifiedSha256 || descriptor.remoteMetadata?.sha256;
          entry =
            (descriptor.entry && files.some((f) => f.path === descriptor.entry)
              ? descriptor.entry
              : undefined) ??
            files.find(
              (f) =>
                f.path === 'main.jsx' ||
                f.path === 'main.js' ||
                f.path === 'src/main.tsx' ||
                f.path === 'src/main.ts' ||
                f.path === 'bin/cli.js' ||
                f.path === 'index.html',
            )?.path ??
            files[0]?.path;
          unifiedTemplateRegistry.recordRecentTemplate(descriptor.id);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Failed to load template workspace.';
          toast.error(msg);
          setIsOpeningProject(false);
          throw err;
        }
      } else if (template === 'template' && selectedTemplate) {
        const rawType = selectedTemplate.meta.projectType || 'plain';
        projectType = rawType === 'nextjs' ? 'react' : rawType;
        if (selectedTemplate.payload && 'files' in selectedTemplate.payload) {
          files = selectedTemplate.payload.files.map((f) => ({
            path: f.path,
            content: f.content,
            language: languageForPath(f.path),
          }));
          entry = files.find((f) => f.path === (projectType === 'vue' ? 'main.js' : 'main.jsx'))?.path;
        } else if (selectedTemplate.payload && 'html' in selectedTemplate.payload) {
          files = createPlainProject(
            selectedTemplate.payload.html || '',
            selectedTemplate.payload.css || '',
            selectedTemplate.payload.javascript || '',
          ).files;
        } else {
          const { unifiedTemplateRegistry } = await import('./services/templates/unifiedTemplateRegistry');
          const fetched = await unifiedTemplateRegistry.loadPayload(selectedTemplate.meta.id);
          if (fetched && 'files' in fetched) {
            files = fetched.files.map((f) => ({
              path: f.path,
              content: f.content,
              language: languageForPath(f.path),
            }));
            if (
              (projectType === 'react' || projectType === 'vue') &&
              !files.some((f) => f.path.toLowerCase() === 'package.json')
            ) {
              const generated = await import('./services/templates/unifiedTemplateRegistry').then((m) =>
                m.generateTemplateFiles(selectedTemplate.meta.id),
              );
              if (generated['package.json']) {
                files.push({
                  path: 'package.json',
                  content: generated['package.json'],
                  language: 'json',
                });
              }
            }
            entry = files.find((f) => f.path === (projectType === 'vue' ? 'main.js' : 'main.jsx'))?.path;
          } else if (fetched && 'html' in fetched) {
            files = createPlainProject(fetched.html || '', fetched.css || '', fetched.javascript || '').files;
          } else {
            files = createPlainProject(defaultHTML, defaultCSS, defaultJS).files;
          }
        }
      } else if (template === 'react' || template === 'vue') {
        const scaffold = createProjectOfType(template);
        projectType = scaffold.projectType;
        entry = scaffold.entry;
        files = scaffold.files;
      } else if (template === 'empty') {
        entry = undefined;
        files = [];
      } else if (template === 'blank') {
        files = createPlainProject('', '', '').files;
      } else {
        files = createPlainProject(defaultHTML, defaultCSS, defaultJS).files;
      }

      if (projectType === 'plain' && files.length > 0) {
        files = convertLegacyPlainFilesToWorkspace(files, {
          projectName: name,
          projectType,
        }).files;
      }

      const record = await createProjectRecord({
        name,
        editorStyle: 'vscode',
        projectType,
        entry,
        files,
        trustLevel,
      });

      if (record && trustLevel === 'untrusted') {
        const { computeExecutionConfigHash, runtimeTrustRegistry } = await import(
          './services/webcontainer/runtimeTrust'
        );
        runtimeTrustRegistry.setTrust(record.id, 'untrusted', {
          source: createdTemplateId ? `remote-template:${createdTemplateId}` : 'remote-template',
          sourceRevision: remoteSourceRevision,
          executionConfigHash: computeExecutionConfigHash(files),
          userConsented: false,
        });
      }

      if (!record) {
        toast.error('Could not create the project. This browser may be blocking local storage.');
        setIsOpeningProject(false);
        return false;
      }
      if (!isCurrentTransition(transition)) {
        setProjects((current) => [record, ...current]);
        setShowNewProject(false);
        setPendingStarter(null);
        setPendingWebsiteTemplate(null);
        setPendingWebsiteTemplateId(null);
        if (parseAppRoute().kind === 'new') navigateReplace(PROJECTS_ROUTE);
        return true;
      }

      if (template === 'empty' && files.length === 0) {
        writeProjectTabViewState(record.id, {
          openPaths: [],
          activePath: null,
          splitOpenPaths: [],
          splitActivePath: null,
        });
      }
      setShowNewProject(false);
      setNewProjectInitialTab('templates');
      setRestorePromptProjects([]);
      setPendingStarter(null);
      setPendingWebsiteTemplate(null);
      setPendingWebsiteTemplateId(null);
      setProjects((current) => [record, ...current]);
      if (parseAppRoute().kind === 'new') navigateReplace(PROJECTS_ROUTE);
      writeActiveProjectId(record.id);
      setActiveProjectId(record.id);
      setActiveProject(record);
      applyProjectToEditor(record, files, {
        navigate: true,
        seededEmpty: template === 'empty' && files.length === 0,
      });
      setIsOpeningProject(false);
      toast.success(`Created "${record.name}".`);
      return true;
    },
    [applyProjectToEditor, flushProjectSave, beginTransition, isCurrentTransition],
  );

  /** Creates a project directly from the template library without touching current project. */
  const handleCreateProjectFromTemplate = useCallback(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    async (meta: any, payload: any, projectName: string) => {
      const transition = beginTransition();
      setIsOpeningProject(true);

      const flushed = await flushProjectSave();
      if (flushed && !flushed.ok) {
        toast.error('Could not save the current project. Staying put so no edits are lost.');
        setIsOpeningProject(false);
        return;
      }
      if (!isCurrentTransition(transition)) {
        setIsOpeningProject(false);
        return;
      }

      const rawType = meta.projectType || 'plain';
      const projectType: ProjectType = rawType === 'nextjs' ? 'react' : rawType;
      let files: ProjectFile[];
      let entry: string | undefined;

      if ('files' in payload) {
        files = payload.files.map((f: { path: string; content: string }) => ({
          path: f.path,
          content: f.content,
          language: languageForPath(f.path),
        }));
        if (
          (projectType === 'react' || projectType === 'vue') &&
          !files.some((f) => f.path.toLowerCase() === 'package.json')
        ) {
          const { generateTemplateFiles } = await import(
            './services/templates/unifiedTemplateRegistry'
          );
          const generated = await generateTemplateFiles(meta.id).catch(() => null);
          if (generated?.['package.json']) {
            files.push({
              path: 'package.json',
              content: generated['package.json'],
              language: 'json',
            });
          }
        }
        entry = files.find((f) => f.path === (projectType === 'vue' ? 'main.js' : 'main.jsx'))?.path;
      } else {
        files = createPlainProject(payload.html || '', payload.css || '', payload.javascript || '').files;
      }

      if (projectType === 'plain' && files.length > 0) {
        files = convertLegacyPlainFilesToWorkspace(files, {
          projectName,
          projectType,
        }).files;
      }

      const record = await createProjectRecord({
        name: projectName,
        editorStyle: 'vscode',
        projectType,
        entry,
        files,
      });

      if (!record) {
        toast.error('Could not create project in storage.');
        setIsOpeningProject(false);
        return;
      }

      if (!isCurrentTransition(transition)) {
        setProjects((current) => [record, ...current]);
        return;
      }

      setProjects((current) => [record, ...current]);
      writeActiveProjectId(record.id);
      setActiveProjectId(record.id);
      setActiveProject(record);
      applyProjectToEditor(record, files, { navigate: true });
      setIsOpeningProject(false);
      toast.success(`Created "${record.name}" from ${meta.name}.`);
    },
    [applyProjectToEditor, flushProjectSave, beginTransition, isCurrentTransition],
  );

  const handleDeleteProject = useCallback(
    async (record: ProjectRecord) => {
      // Invalidate in-flight open ONLY if this specific project is being opened:
      // deleting an unrelated project must not cancel an open of another project.
      if (openTransitionTargetRef.current === record.id) {
        beginTransition();
        openTransitionTargetRef.current = null;
      }

      // Drop any queued write first, or a save for the project being deleted
      // could be flushed afterwards and recreate its files.
      if (pendingProjectSaveRef.current?.projectId === record.id) {
        pendingProjectSaveRef.current = null;
      }

      const deleted = await deleteProjectRecord(record.id);
      if (!deleted) {
        toast.error(`Could not delete "${record.name}". Storage operation failed.`);
        return;
      }
      setProjects((current) => current.filter((item) => item.id !== record.id));
      setRestorePromptProjects((current) => {
        if (!current.some((item) => item.id === record.id)) return current;
        const remaining = current.filter((item) => item.id !== record.id);
        return remaining.length >= 2 ? remaining : [];
      });
      setRestorePromptActiveId((current) => (current === record.id ? null : current));
      projectBuffersRef.current.delete(record.id);
      const win = typeof window !== 'undefined' ? (window as unknown as { monaco?: Parameters<typeof disposeProjectMonacoModels>[0] }) : undefined;
      disposeProjectMonacoModels(win?.monaco, record.id);
      workspaceSessionRegistry.clearProject(record.id);
      diagnosticsService.clearProjectDiagnostics(record.id);
      void import('./services/ai/aiOperationHistoryStore')
        .then(({ deleteAiOperationsForProject }) => deleteAiOperationsForProject(record.id))
        .catch(() => {});
      void import('./services/visualRegression/visualRegressionStore')
        .then(({ deleteProjectVisualRegression }) => deleteProjectVisualRegression(record.id))
        .catch(() => {});
      void import('./services/designLab/designLabStore')
        .then(({ deleteProjectDesignLab }) => deleteProjectDesignLab(record.id))
        .catch(() => {});
      void import('./services/projectTools/projectToolsStore')
        .then(({ deleteProjectToolsState }) => deleteProjectToolsState(record.id))
        .catch(() => {});
      void import('./services/projectTools/localFolderService')
        .then(({ disconnectLocalFolder }) => disconnectLocalFolder(record.id))
        .catch(() => {});
      if (openProjectIdsRef.current.includes(record.id)) {
        const reconciled = removeOpenProject(
          openProjectIdsRef.current,
          activeProjectIdRef.current,
          record.id,
        );
        setOpenProjectIds(reconciled.openProjectIds);
        persistOpenProjectsMetadata(reconciled.openProjectIds, reconciled.activeProjectId);
      }

      // Re-check identity AFTER the await: a concurrent project-open could have changed
      // activeProjectIdRef.current between `deleteProjectRecord` awaiting and returning.
      // Only detach and clear state if the deleted project is still the active one.
      if (activeProjectIdRef.current === record.id) {
        const { webcontainerService: wc } = await loadWebContainerService();
        // Second re-check after await: another open may have raced ahead during loadWebContainerService()
        if (activeProjectIdRef.current === record.id) {
          wc.detachProject(record.id);
          savedFilesRef.current = null;
          writeActiveProjectId(null);
          setActiveProjectId(null);
          setActiveProject(null);
        }
      }
      // A deleted recovery-screen id must not linger: the honesty effect
      // would otherwise keep correcting around a stale address.
      if (unavailableProjectId === record.id) setUnavailableProjectId(null);

      toast.success(`Deleted "${record.name}".`);
    },
    [unavailableProjectId, beginTransition, persistOpenProjectsMetadata],
  );


  /** Leaves the active project and returns to the dashboard. */
  const handleReturnToDashboard = useCallback(async () => {
    const transition = beginTransition();

    const flushed = await flushProjectSave();
    if (flushed && !flushed.ok) {
      toast.error('Could not save the current project. Staying put so no edits are lost.');
      return;
    }
    if (!isCurrentTransition(transition)) return;

    // Flush any pending debounced WebContainer writes and detach project dev server
    const { webcontainerService: wc } = await loadWebContainerService();
    await wc.flushFileSync();
    if (!isCurrentTransition(transition)) return;
    wc.detachProject();

    savedFilesRef.current = null;
    writeActiveProjectId(null);
    setActiveProjectId(null);
    setActiveProject(null);
    setFullStackProject(null);
    setVsCodeReturn(null);
    setIsVSCodeRoute(false);
    setIsRestoringWorkspace(false);
    setUnavailableProjectId(null);
    setDashboardSection('projects');
    navigateTo(PROJECTS_ROUTE);

    // Re-read so the list reflects the lastOpenedAt just written.
    setProjects(await listProjects());
  }, [flushProjectSave, beginTransition, isCurrentTransition]);
  handleReturnToDashboardRef.current = handleReturnToDashboard;

  const handleRequestStartGuestSession = useCallback(() => {
    setShowStartGuestModal(true);
  }, []);

  const handleConfirmStartGuestSession = useCallback(
    async (options: { name: string; starterKind: GuestStarterKind }) => {
      // Protect any active normal project's unsaved edits before switching into guest mode.
      if (activeProjectIdRef.current && !guestSession) {
        const flushed = await flushProjectSave();
        if (flushed && !flushed.ok) {
          toast.error('Could not save the current project. Staying put so no edits are lost.');
          return;
        }
        snapshotActiveProjectBuffer();
        const { webcontainerService: wc } = await loadWebContainerService();
        wc.detachProject(activeProjectIdRef.current);
      }
      setShowStartGuestModal(false);
      setShowSaveGuestModal(false);
      setShowEndGuestModal(false);
      setGuestSaveError(null);
      startGuestSession({ name: options.name, starterKind: options.starterKind });
      toast.success('Started disposable guest session (in-memory only).');
    },
    [flushProjectSave, guestSession, snapshotActiveProjectBuffer],
  );

  const cleanupGuestMonacoAndDiagnostics = useCallback((endedProjectId: string | null) => {
    if (!endedProjectId) return;
    const win = window as unknown as {
      monaco?: Parameters<typeof disposeProjectMonacoModels>[0];
      currentEditor?: Parameters<typeof detachProjectMonacoEditors>[2];
    };
    try {
      detachProjectMonacoEditors(win?.monaco, endedProjectId, win?.currentEditor);
      disposeProjectMonacoModels(win?.monaco, endedProjectId, win?.currentEditor);
    } catch {
      // Safe fallback if Monaco is not yet loaded.
    }
    try {
      diagnosticsService.clearProjectDiagnostics(endedProjectId);
    } catch {
      // Ignore diagnostics cleanup errors.
    }
    try {
      clearGuestStorageLab(endedProjectId);
    } catch {
      // Ignore guest storage lab cleanup errors.
    }
    void import('./services/visualRegression/visualRegressionStore')
      .then((m) => m.clearGuestVisualRegression(endedProjectId))
      .catch(() => {
        // Ignore if lazy visual regression module was never loaded.
      });
    void import('./services/debugLab/debugLabStore')
      .then((m) => m.clearGuestDebugLab(endedProjectId))
      .catch(() => {
        // Ignore if lazy debug lab module was never loaded.
      });
    void import('./services/designLab/designLabStore')
      .then((m) => m.clearGuestDesignLab(endedProjectId))
      .catch(() => {
        // Ignore if lazy design lab module was never loaded.
      });
    void import('./services/projectTools/projectToolsStore')
      .then((m) => m.clearGuestProjectTools(endedProjectId))
      .catch(() => {
        // Ignore if lazy project tools module was never loaded.
      });
    void import('./services/projectTools/localFolderService')
      .then((m) => m.clearGuestLocalFolder(endedProjectId))
      .catch(() => {
        // Ignore if lazy local folder module was never loaded.
      });
    void Promise.all([
      import('./services/dataTools/databaseLab'),
      import('./services/database/databaseManager').catch(() => null),
    ])
      .then(([lab, dbMod]) => {
        const mgr = dbMod?.defaultDatabaseManager;
        const adapter =
          mgr && mgr.getState().projectId === endedProjectId ? mgr.getActiveAdapter() : null;
        lab.clearGuestDatabaseExperiments(endedProjectId, adapter);
      })
      .catch(() => {
        // Ignore if lazy database lab module was never loaded.
      });
    void import('./services/perfTools/perfToolsStore')
      .then((m) => m.clearGuestPerfTools(endedProjectId))
      .catch(() => {
        // Ignore if lazy perf tools module was never loaded.
      });
  }, []);

  const handleConfirmEndGuestSession = useCallback(() => {
    const summary = endGuestSession();
    cleanupGuestMonacoAndDiagnostics(summary.endedProjectId);
    setShowEndGuestModal(false);
    setShowSaveGuestModal(false);
    setGuestSaveError(null);
    toast.success('Ended disposable guest session and cleared temporary files.');
  }, [cleanupGuestMonacoAndDiagnostics]);

  const handleExportGuestZip = useCallback(async () => {
    const current = getGuestSession();
    if (!current) return;
    try {
      const { createZipBlob, downloadBlob, formatBytes, zipFilename } = await import(
        './services/projectArchiveService'
      );
      const blob = await createZipBlob(
        { projectType: 'plain', files: current.files },
        {
          projectName: current.name,
          externalLibraries: current.externalLibraries,
          resolvedVersions: {},
        },
      );
      downloadBlob(blob, zipFilename(current.name));
      toast.success(`Exported guest ZIP (${formatBytes(blob.size)}).`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to export guest ZIP.');
    }
  }, []);

  const handleConfirmSaveGuestProject = useCallback(
    async (name: string) => {
      setIsSavingGuestProject(true);
      setGuestSaveError(null);
      const result = await saveGuestAsNewProject({
        name,
        existingProjects: projects,
        createProjectFn: (input) => createProjectRecord(input),
        verifyProjectFilesFn: (id) => readProjectFiles(id),
      });
      setIsSavingGuestProject(false);
      if (!result.ok || !result.projectId) {
        setGuestSaveError(result.error ?? 'Failed to save guest project.');
        return;
      }
      const savedId = result.projectId;
      const summary = endGuestSession();
      cleanupGuestMonacoAndDiagnostics(summary.endedProjectId);
      setShowSaveGuestModal(false);
      setShowEndGuestModal(false);
      setGuestSaveError(null);

      const refreshedList = await listProjects();
      setProjects(refreshedList);
      const createdRecord = refreshedList.find((p) => p.id === savedId);
      if (createdRecord) {
        await handleOpenProject(createdRecord);
      }
      toast.success(`Saved "${result.projectName}" as a new permanent project.`);
    },
    [projects, cleanupGuestMonacoAndDiagnostics, handleOpenProject],
  );

  /* The dashboard's list, loaded once. */
  useEffect(() => {
    void listProjects().then((list) => {
      setProjects(list);
      setIsProjectListLoading(false);
      // Gracefully drop missing or deleted project IDs from persisted workspace metadata.
      const existingWs = loadMultiProjectWorkspace();
      if (existingWs.openProjectIds.length > 0) {
        const { workspace: cleaned, missingProjectIds } = reconcileOpenProjects(
          existingWs,
          list.map((p) => p.id),
        );
        if (missingProjectIds.length > 0) {
          saveMultiProjectWorkspace(cleaned);
          setOpenProjectIds(cleaned.openProjectIds);
        }
        // Show non-destructive restore prompt on dashboard when previous multi-project session exists.
        const cfg = multiProjectSettingsRef.current;
        if (
          !restorePromptCheckedRef.current &&
          cfg.enabled &&
          cfg.restorePreviousSession &&
          !activeProjectIdRef.current &&
          cleaned.openProjectIds.length >= 2
        ) {
          restorePromptCheckedRef.current = true;
          const byId = new Map(list.map((p) => [p.id, p]));
          const recoverable = cleaned.openProjectIds
            .map((id) => byId.get(id))
            .filter((p): p is ProjectRecord => Boolean(p))
            .map((p) => ({ id: p.id, name: p.name }));
          if (recoverable.length >= 2) {
            setRestorePromptProjects(recoverable);
            setRestorePromptActiveId(cleaned.activeProjectId ?? recoverable[0].id);
          }
        }
      }
    });
  }, []);

  /*
   * Cold start: resolve the URL, not the pointer.
   *
   * A project-specific route (`/app/projects/:id/...`) arms that id; legacy
   * editor routes fall back to the stored pointer once, then canonicalize.
   * Dashboard arrivals never open anything. A dead id (deleted, mistyped, or
   * from another profile's IndexedDB) shows the safe recovery screen instead
   * of any other project — and a dead pointer is cleared so the dashboard's
   * "active project" affordances cannot chase a ghost.
   *
   * Runs once: `isOpeningProject` starts true only for project URLs and for
   * legacy editor routes carrying a pointer.
   */
  useEffect(() => {
    if (!isOpeningProject) return;

    let cancelled = false;

    void (async () => {
      const route = parseAppRoute();
      const routeId =
        route.kind === 'editor' || route.kind === 'ide' || route.kind === 'project'
          ? route.projectId
          : null;
      const id = routeId ?? readActiveProjectId();
      const record = id ? await getProject(id) : null;
      if (cancelled) return;

      if (!record) {
        if (routeId) {
          setActiveProjectId(null);
          setActiveProject(null);
          setFullStackProject(null);
          setVsCodeReturn(null);
          setIsVSCodeRoute(false);
          setIsRestoringWorkspace(false);
          setUnavailableProjectId(id ?? routeId);
          if (readActiveProjectId() === (id ?? routeId)) writeActiveProjectId(null);
        } else {
          writeActiveProjectId(null);
          setActiveProjectId(null);
          setFullStackProject(null);
          setVsCodeReturn(null);
          setIsVSCodeRoute(false);
          setIsRestoringWorkspace(false);
        }
        setIsOpeningProject(false);
        return;
      }

      let opened = (await touchProject(record.id)) ?? record;
      const hydrated = await readProjectFilesStrict(record.id);
      if (cancelled) return;
      if (!hydrated.ok) {
        const msg = `Could not read files for "${opened.name}" from browser storage (${hydrated.error}). Your saved data was not modified.`;
        setStorageWriteError(msg);
        toast.error(msg, { id: 'project-hydration-error' });
        setActiveProjectId(null);
        setActiveProject(null);
        setFullStackProject(null);
        setVsCodeReturn(null);
        setIsVSCodeRoute(false);
        setIsRestoringWorkspace(false);
        navigateReplace(PROJECTS_ROUTE);
        setIsOpeningProject(false);
        return;
      }
      let files = hydrated.files;

      if (isLegacyPlainProject(opened)) {
        const migration = await migrateLegacyProjectToVSCode(opened.id);
        if (cancelled) return;
        if (!migration.ok || !migration.record || !migration.files) {
          setActiveProjectId(null);
          setActiveProject(null);
          setFullStackProject(null);
          setVsCodeReturn(null);
          setIsVSCodeRoute(false);
          setIsRestoringWorkspace(false);
          setLegacyMigrationRecovery({
            record: opened,
            files,
            reason: migration.reason ?? 'Project could not be migrated automatically.',
          });
          navigateReplace(PROJECTS_ROUTE);
          setIsOpeningProject(false);
          return;
        }
        opened = migration.record;
        files = migration.files;
      }

      writeActiveProjectId(opened.id);
      setActiveProjectId(opened.id);
      setActiveProject(opened);
      setProjects((current) => [opened, ...current.filter((item) => item.id !== opened.id)]);
      applyProjectToEditor(opened, files, {
        navigate: false,
        seededEmpty: files.length === 0,
      });
      setIsOpeningProject(false);
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /*
   * URL honesty: the address must always name the screen on display.
   *
   * With canonical project URLs, the only honest corrections left are for
   * stale generic addresses: a legacy editor URL (or a project URL left over
   * from a delete) with no project open and no open in flight resolves back
   * to the dashboard with replace, not push, so Back still leaves the app
   * rather than looping. The idle IDE shell (`/app/ide`, `/ide`) is a valid
   * destination on its own and is never "corrected" away.
   */
  useEffect(() => {
    if (activeProjectId || isOpeningProject || unavailableProjectId || legacyMigrationRecovery) return;
    const route = parseAppRoute();
    if (
      route.kind === 'legacy-editor' ||
      route.kind === 'editor' ||
      route.kind === 'ide' ||
      route.kind === 'project'
    ) {
      navigateReplace(PROJECTS_ROUTE);
    }
  }, [activeProjectId, isOpeningProject, unavailableProjectId, legacyMigrationRecovery]);

  /*
   * Autosave. Records the pending state on every change and writes it once edits
   * settle.
   *
   * The files come from `fullStackProject` when VS Code mode owns them and from
   * `fileProject` otherwise, so both editors persist through one path rather than
   * each needing its own.
   */
  const projectFilesToPersist = fullStackProject?.files ?? null;

  useEffect(() => {
    if (!autoSaveEnabled || !activeProjectId || isOpeningProject || !fullStackProject || !projectFilesToPersist) return;
    // Only persist when the active project's authoritative buffer has been hydrated.
    if (!projectBuffersRef.current.has(activeProjectId)) return;
    // A recovered-empty seed is a draft: never auto-persist the scaffold
    // itself. The first real edit swaps the array identity and persists.
    if (seededFilesRef.current && projectFilesToPersist === seededFilesRef.current) return;

    const saveOwnerId = activeProjectId;
    pendingProjectSaveRef.current = { projectId: saveOwnerId, files: projectFilesToPersist };
    const buf = projectBuffersRef.current.get(saveOwnerId);
    if (buf) {
      buf.pendingSave = { projectId: saveOwnerId, files: projectFilesToPersist };
    }
    const timer = window.setTimeout(() => {
      void flushProjectSave(saveOwnerId).then((result) => {
        if (!result?.ok) return;
        // The commit landed. Adopt the flushed revision as the clean baseline
        // only if the user is still viewing the owning project.
        if (result.projectId === activeProjectIdRef.current) {
          markFlushedSaved(result.files);
          setPersistSignal((previous) => {
            const nextSignal = {
              seq: (previous?.seq ?? 0) + 1,
              projectId: result.projectId,
              files: result.files,
              at: Date.now(),
            };
            if (typeof window !== 'undefined') {
              (window as unknown as Record<string, unknown>).__GBCODER_LAST_PERSIST__ = nextSignal;
              window.dispatchEvent(
                new CustomEvent('gb-coder:autosave-complete', {
                  detail: { projectId: result.projectId, timestamp: nextSignal.at },
                }),
              );
            }
            return nextSignal;
          });
        }
      });
    }, PROJECT_SAVE_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [autoSaveEnabled, activeProjectId, isOpeningProject, fullStackProject, projectFilesToPersist, flushProjectSave, markFlushedSaved]);

  /*
   * Flush when the tab stops being visible.
   *
   * `visibilitychange` rather than `beforeunload`: it fires on tab switches and on
   * mobile backgrounding, where `beforeunload` is unreliable, and it is the last
   * moment an async write is still allowed to start.
   */
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        if (activeProjectId) {
          void flushProjectSave();
        } else if (fullStackProject && fullStackProject.files.length > 0) {
          void saveWorkspace(fullStackProject, vsCodeReturn);
        }
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('beforeunload', handleVisibilityChange);
    window.addEventListener('pagehide', handleVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', handleVisibilityChange);
      window.removeEventListener('pagehide', handleVisibilityChange);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [flushProjectSave, activeProjectId, fullStackProject, vsCodeReturn]);

  /* Non-blocking storage warnings (e.g. quota limit reached) and persistence request. */
  useEffect(() => {
    const handleStorageWarning = (e: Event) => {
      const detail = (e as CustomEvent<StorageWarningDetail>).detail;
      const reason =
        detail?.reason ||
        (detail?.quotaExceeded
          ? 'Local storage quota limit reached. Unsaved changes remain in memory.'
          : 'Could not save to local browser storage. Unsaved changes remain in memory.');
      setStorageWriteError(reason);
      if (detail?.quotaExceeded) {
        toast.error('Local storage quota limit reached. Earlier projects may need cleanup.', {
          id: 'storage-quota-warning',
        });
      }
    };

    window.addEventListener(STORAGE_WARNING_EVENT, handleStorageWarning);
    void storagePersistenceService.requestStoragePersistence();
    return () => window.removeEventListener(STORAGE_WARNING_EVENT, handleStorageWarning);
  }, []);

  const handleFlushBeforeUpdate = useCallback(async (): Promise<boolean> => {
    if (activeProjectId) {
      const result = await flushProjectSave();
      if (result && !result.ok) {
        setStorageWriteError((prev) => prev || 'Could not flush pending project changes.');
        return false;
      }
      setStorageWriteError(null);
      return true;
    }
    if (fullStackProject && fullStackProject.files.length > 0) {
      const saved = await saveWorkspace(fullStackProject, vsCodeReturn);
      if (!saved) {
        setStorageWriteError('Could not save active workspace before reload.');
        return false;
      }
      setStorageWriteError(null);
      return true;
    }
    return true;
  }, [activeProjectId, flushProjectSave, fullStackProject, vsCodeReturn]);

  const handleRetryStorageSave = useCallback(() => {
    void handleFlushBeforeUpdate().then((ok) => {
      if (ok) {
        toast.success('Project saved locally.');
      }
    });
  }, [handleFlushBeforeUpdate]);

  /*
   * Editor style preference is managed explicitly on mode transitions
   * (handleEnterVSCodeMode, leaveVSCodeMode, applyProjectToEditor)
   * rather than reactive effects, preserving user choice reliably.
   */

  useAppShortcuts({
    // Inside VS Code IDE mode, Ctrl/Cmd+Shift+E is owned exclusively by Explorer.
    onOpenExport: isVSCodeRoute ? undefined : () => void handleExportZip(),
    onOpenImport: () => setShowImport(true),
    onQuickScreenshot: () => toast('Use browser or Preview tools to capture screenshots.'),
    onSave: () => {
      void flushProjectSave(activeProjectIdRef.current ?? undefined);
    },
    onOpenCommandPalette: () => setShowCommandPalette(true),
    onOpenShortcutsHelp: () => setShowKeyboardShortcuts(true),
  });

  const { createSnapshot } = useSnapshots();

  const handleSaveSnapshot = useCallback(() => {
    const name = prompt('Enter snapshot name:', `Snapshot ${new Date().toLocaleString()}`);
    if (name) {
      const res = createSnapshot(name, snapshotProjectState, false);
      if (res.success) {
        toast.success(`Snapshot '${name}' saved`);
      } else {
        toast.error(`Failed to save snapshot: ${res.error}`);
      }
    }
  }, [createSnapshot, snapshotProjectState]);

  const commandPaletteActions = [
    { id: 'save-snapshot', title: 'Save Snapshot', section: 'Files', perform: () => handleSaveSnapshot() },
    { id: 'open-snapshot-manager', title: 'Open Project Time Machine / Checkpoints', section: 'Navigation', perform: () => setShowSnapshotManager(true) },
    { id: 'open-storage-explorer', title: 'Storage: Open Storage Footprint Explorer', section: 'Storage & Offline', keywords: ['storage', 'quota', 'footprint', 'cache', 'cleanup'], perform: () => openStorageOfflineModal('storage') },
    { id: 'open-offline-readiness', title: 'Offline: Check Offline Readiness', section: 'Storage & Offline', keywords: ['offline', 'readiness', 'pwa', 'cache', 'prepare'], perform: () => openStorageOfflineModal('offline') },
    { id: 'new-file', title: 'New Project', section: 'Files', perform: () => setShowNewProject(true) },
    { id: 'open-project', title: 'Open Project', section: 'Files', perform: () => void handleReturnToDashboard() },
    { id: 'open-templates', title: 'Open Templates Library', section: 'Navigation', perform: () => setShowTemplates(true) },
    { id: 'show-shortcuts', title: 'Show Keyboard Shortcuts', section: 'Help', perform: () => setShowKeyboardShortcuts(true) },
  ];

  /*
   * Self-contained share links (`#project=...`).
   */
  useEffect(() => {
    const applySharedProject = (shared: MultiFileProject) => {
      const normalized =
        shared.projectType === 'plain' && shared.files.length > 0
          ? {
              ...shared,
              files: convertLegacyPlainFilesToWorkspace(shared.files, {
                projectType: 'plain',
              }).files,
            }
          : shared;
      setFileProject(normalized);
      setFullStackProject(normalized);
      setVsCodeReturn({ projectType: normalized.projectType, entry: normalized.entry });
      setIsVSCodeRoute(true);
      setIsRestoringWorkspace(false);
      clearShareHash();
      toast.success('Opened a shared project.');
    };

    const initialShared = readShareLink();
    if (initialShared) {
      applySharedProject(initialShared);
    } else if (typeof window !== 'undefined' && window.location.hash.includes('project=')) {
      void readShareLinkAsync().then((shared) => {
        if (shared) applySharedProject(shared);
      });
    }

    const onHashChange = () => {
      void readShareLinkAsync().then((shared) => {
        if (shared) applySharedProject(shared);
      });
    };

    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const handleCommand = async (command: string) => {
    const [cmd, ...args] = command.toLowerCase().split(' ');

    switch (cmd) {
      case 'download':
        void handleExportZip();
        break;
      case 'toggle':
        if (args[0] === 'theme') {
          toast('Theme settings are available inside VS Code IDE.');
        }
        break;
      case 'history':
        setCurrentView('history');
        break;
      case 'editor':
        setCurrentView('editor');
        break;
      case 'about':
        setCurrentView('about');
        break;
      case 'documentation':
      case 'docs':
        setCurrentView('documentation');
        break;
      case 'autosave':
        if (args[0] === 'toggle') {
          setAutoSaveEnabled(!autoSaveEnabled);
        }
        break;
      default:
        break;
    }
  };

  const handleClearAll = async () => {
    setHtml('');
    setCss('');
    setJavascript('');
    localStorage.removeItem('gb-coder-autosave');
    if (project.currentProject) {
      localStorage.removeItem(`gb-coder-project-autosave-${project.currentProject.id}`);
      await project.updateProjectName('Untitled Project');
    }
  };

  // ===== NEW FEATURES HANDLERS =====
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handleLoadTemplate = useCallback((payload: any, meta: any) => {
    const rawType = meta?.projectType || 'plain';
    const projectType: ProjectType = rawType === 'nextjs' ? 'react' : rawType;
    let newProject: MultiFileProject;

    if (payload.files) {
      const files = (payload.files as Array<Pick<ProjectFile, 'path' | 'content'>>).map(
        (file) => ({
          path: file.path,
          content: file.content,
          language: languageForPath(file.path),
        }),
      );
      const entry = files.find((f) => f.path === (projectType === 'vue' ? 'main.js' : 'main.jsx'))?.path;
      newProject = {
        projectType,
        files:
          projectType === 'plain'
            ? convertLegacyPlainFilesToWorkspace(files, {
                projectName: meta?.name,
                projectType,
              }).files
            : files,
        entry,
      };
    } else {
      const plain = createPlainProject(
        payload.html || '',
        payload.css || '',
        payload.javascript || '',
      );
      newProject = {
        projectType: 'plain',
        files: convertLegacyPlainFilesToWorkspace(plain.files, {
          projectName: meta?.name,
          projectType: 'plain',
        }).files,
      };
    }

    setFileProject(newProject);
    setFullStackProject(newProject);
    setVsCodeReturn({ projectType: newProject.projectType, entry: newProject.entry });
    setIsVSCodeRoute(true);
    setIsRestoringWorkspace(false);
  }, []);



  const handleLoadHistoryCode = useCallback(
    (codeFile: CodeHistoryFile) => {
      if (!codeFile || typeof codeFile.code_content !== 'string' || !isSupportedHistoryLanguage(codeFile.language)) {
        toast.error('This history entry uses an unsupported language or invalid content.');
        return;
      }

      const targetPath =
        codeFile.language === 'html'
          ? PLAIN_HTML_PATH
          : codeFile.language === 'css'
            ? PLAIN_CSS_PATH
            : PLAIN_JS_PATH;

      if (activeProjectIdRef.current && !fullStackProject) {
        toast.error('Wait for the active project to finish loading before inserting history code.');
        return;
      }
      const baseProject = fullStackProject ?? fileProjectRef.current;
      const currentContent = getFileContent(baseProject, targetPath);
      if (currentContent.length > 0 && currentContent !== codeFile.code_content) {
        const label = codeFile.title.trim() || 'Untitled snippet';
        const confirmed = window.confirm(
          `Replace the current ${targetPath} buffer with "${label}"? Unrelated buffers will remain unchanged.`,
        );
        if (!confirmed) {
          return;
        }
      }

      const updatedProject = setFileContent(baseProject, targetPath, codeFile.code_content);
      if (codeFile.language === 'html') {
        setHtml(codeFile.code_content);
      } else if (codeFile.language === 'css') {
        setCss(codeFile.code_content);
      } else {
        setJavascript(codeFile.code_content);
      }
      setFullStackProject(updatedProject);
      setIsVSCodeRoute(true);
      setIsRestoringWorkspace(false);
      setCurrentView('editor');
      toast.success(`Loaded "${codeFile.title.trim() || 'Untitled snippet'}" into ${targetPath}`);
    },
    [fullStackProject, setCss, setHtml, setJavascript],
  );

  /** "Export as HTML / ZIP". */
  const runVoiceExport = useCallback(
    async (target: VoiceExportTarget) => {
      switch (target) {
        case 'html': {
          const activeFiles = fullStackProject ?? fileProject;
          if (activeFiles.projectType !== 'plain') {
            toast.success('Multi-file projects export as a ZIP — building it now.');
            await handleExportZip();
            return;
          }
          try {
            const { buildStandaloneHtml, downloadBlob, htmlFilename } = await import(
              './services/projectArchiveService'
            );
            const standalone = buildStandaloneHtml(activeFiles, {
              projectName: activeProject?.name ?? project.currentProject?.name ?? 'GB Coder Project',
              externalLibraries,
            });
            downloadBlob(
              standalone,
              htmlFilename(activeProject?.name ?? project.currentProject?.name),
              'text/html;charset=utf-8',
            );
            toast.success('Exported standalone HTML.');
            speakVoice('Export complete');
          } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Export failed.');
            speakVoice('Export failed');
          }
          return;
        }
        case 'zip':
          await handleExportZip();
          speakVoice('Export complete');
          return;
        default:
          await handleExportZip();
      }
    },
    [
      handleExportZip,
      fullStackProject,
      fileProject,
      externalLibraries,
      activeProject?.name,
      project.currentProject?.name,
    ],
  );

  /** "Open templates / shortcuts / import / voice" */
  const runVoiceOpen = useCallback((target: VoiceModalTarget) => {
    switch (target) {
      case 'templates':
        setShowTemplates(true);
        return 'Templates';
      case 'import':
        setShowImport(true);
        return 'Import';
      case 'history':
        setCurrentView('history');
        return 'History';
      case 'shortcuts':
        setShowKeyboardShortcuts(true);
        return 'Keyboard shortcuts';
      case 'libraries':
        setShowExternalLibraryManager(true);
        return 'External libraries';
      case 'voice':
        setShowVoiceCommands(true);
        return 'Voice commands';
      default:
        return null;
    }
  }, []);

  /** Copies the runnable single-file bundle to the clipboard. */
  const runVoiceCopy = useCallback(async () => {
    try {
      const { buildStandaloneHtml } = await import('./services/projectArchiveService');
      const standalone = buildStandaloneHtml(fullStackProject ?? fileProject, {
        projectName: activeProject?.name ?? project.currentProject?.name ?? 'GB Coder Project',
        externalLibraries,
      });
      await navigator.clipboard.writeText(standalone);
      toast.success('Copied the full page to the clipboard.');
      speakVoice('Copied');
    } catch {
      toast.error('Clipboard access was blocked by the browser.');
      speakVoice('Copy failed');
    }
  }, [fullStackProject, fileProject, externalLibraries, activeProject?.name, project.currentProject?.name]);

  const handleVoiceCommandDetail = async (detail: VoiceCommandDetail) => {
    const { action, param } = detail;

    switch (action) {
      case 'run':
        await handleCommand('run');
        toast.success('Running code.');
        speakVoice('Running code');
        return;

      case 'export':
        await runVoiceExport((param as VoiceExportTarget) ?? 'zip');
        return;

      case 'save_project':
        await handleExportZip();
        speakVoice('Project saved');
        return;

      case 'open_modal': {
        const opened = runVoiceOpen(param as VoiceModalTarget);
        if (!opened) {
          const { UNRECOGNIZED_MESSAGE } = await import('./services/voiceCommandService');
          toast.error(UNRECOGNIZED_MESSAGE);
          return;
        }
        toast.success(`Opened ${opened}.`);
        speakVoice(`${opened} open`);
        return;
      }

      case 'copy':
        await runVoiceCopy();
        return;

      case 'set_language':
        if (param) updateSettings({ voiceLanguage: param });
        return;

      case 'start_listening':
      case 'help':
        setShowVoiceCommands(true);
        return;

      case 'sandbox_connect':
      case 'sandbox_stop':
        toast('In-browser WebContainer is active.');
        speakVoice('WebContainer is active');
        return;

      case 'unrecognized': {
        const { UNRECOGNIZED_MESSAGE } = await import('./services/voiceCommandService');
        toast.error(UNRECOGNIZED_MESSAGE);
        return;
      }

      default:
        return;
    }
  };

  const voiceHandlerRef = useRef(handleVoiceCommandDetail);
  useEffect(() => {
    voiceHandlerRef.current = handleVoiceCommandDetail;
  });

  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<VoiceCommandDetail>).detail;
      if (!detail) return;
      void voiceHandlerRef.current(detail);
    };

    window.addEventListener('voice-command', listener);
    return () => window.removeEventListener('voice-command', listener);
  }, []);

  const voiceLanguageReconciled = useRef(false);
  useEffect(() => {
    if (!showVoiceCommands && !voiceLanguageReconciled.current && !settings.voiceFeedback && !settings.voiceContinuous) {
      return;
    }
    let cancelled = false;
    void import('./services/voiceCommandService').then(({ voiceCommandService }) => {
      if (cancelled) return;
      voiceCommandService.setCapabilities({ sandbox: false });
      voiceCommandService.setVoiceFeedback(settings.voiceFeedback);
      voiceCommandService.setContinuous(settings.voiceContinuous);

      if (!voiceLanguageReconciled.current) {
        voiceLanguageReconciled.current = true;
        const restored = voiceCommandService.getState().language;
        if (restored && restored !== settings.voiceLanguage) {
          updateSettings({ voiceLanguage: restored });
          return;
        }
      }

      voiceCommandService.setLanguage(settings.voiceLanguage);
    });
    return () => {
      cancelled = true;
    };
  }, [showVoiceCommands, settings.voiceFeedback, settings.voiceContinuous, settings.voiceLanguage, updateSettings]);


  /*
   * Legacy QR mobile preview (/mpreview/:id). The legacy Static Editor mobile
   * preview endpoint is retired in GB Coder; direct visitors safely to Dashboard.
   */
  if (currentView === 'mobile-preview') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface-canvas p-6 text-center">
        <div className="max-w-md rounded-xl border border-stroke-subtle bg-surface-raised p-6">
          <h1 className="font-sans mb-2 text-lg font-semibold text-content-primary">
            Legacy Mobile Preview Retired
          </h1>
          <p className="mb-5 text-sm text-content-secondary">
            Standalone Static Editor preview links are no longer served in GB Coder.
            Open the Projects Dashboard to launch projects in the VS Code IDE.
          </p>
          <button
            type="button"
            onClick={() => {
              setCurrentView('editor');
              navigateReplace(PROJECTS_ROUTE);
            }}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-medium text-white hover:opacity-90"
          >
            Go to Projects Dashboard
          </button>
        </div>
      </div>
    );
  }

  /*
   * Detached live preview (/preview-popout). Renders standalone live preview
   * page with responsive controls, refresh, and live HMR sync.
   */
  if (currentView === 'preview-popout') {
    return (
      <Suspense fallback={<LazyFallback label="live preview" variant="overlay" />}>
        <LivePreviewPopoutPage />
      </Suspense>
    );
  }

  // Render standalone live-preview share page (/preview/:id) - must come
  // first so it bypasses all editor chrome.
  if (currentView === 'preview-share') {
    return (
      <Suspense fallback={<LazyFallback label="shared preview" variant="overlay" />}>
  <PreviewSharePage
          html={previewShareCode?.html || ''}
          css={previewShareCode?.css || ''}
          javascript={previewShareCode?.javascript || ''}
          shortId={previewShortId}
          isLoading={previewLoading}
          error={previewError}
        />
      </Suspense>
    );
  }

  if (currentView === 'preview-share-error') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface-canvas p-6 text-center">
        <div className="max-w-md">
          <h1 className="font-sans mb-3 text-display-md text-content-primary">Invalid preview link</h1>
          <p className="mb-6 text-sm text-content-muted">The code could not be loaded.</p>
          <a
            href="https://code.ladestack.in"
            className="quiet-btn-accent no-underline"
          >
            Open LadeStack Coder
          </a>
        </div>
      </div>
    );
  }

  // Render about page
  if (currentView === 'about') {
    return (
      <div className={`min-h-screen flex flex-col bg-surface-canvas`}>
        <NavigationBar
          onAutoSaveToggle={() => setAutoSaveEnabled(!autoSaveEnabled)}
          onRun={() => handleCommand('run')}
              onExternalLibraryManagerToggle={handleExternalLibraryManagerToggle}
            onClear={handleClearAll}
          onNavigateHome={activeProjectId ? () => void handleReturnToDashboard() : undefined}
          autoSaveEnabled={autoSaveEnabled}
          customActions={
            <div className="flex items-center gap-4">
              <button
                onClick={() => setCurrentView('editor')}
                className="px-3 py-1.5 bg-vscode-statusbar hover:bg-blue-700 text-white rounded-lg transition-colors"
              >
                Back to Editor
              </button>
              <button
                onClick={() => setCurrentView('history')}
                className="px-4 py-2 bg-gray-600 hover:bg-gray-700 text-white rounded-lg transition-colors"
              >
                History
              </button>
            </div>
          }
        />
        <div className="flex-1">
          <Suspense fallback={
            <div className="flex items-center justify-center p-12">
              <div className="text-center">
                <div className="w-8 h-8 border-4 border-blue-400 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
                <p className="text-gray-400">Loading About Page...</p>
              </div>
            </div>
          }>
            <AboutPage />
          </Suspense>
        </div>

        {/* External Library Manager for About page - Phase 3 */}
        {isPhase3Ready && (
          <Suspense fallback={null}>
            <ExternalLibraryManager
              isOpen={showExternalLibraryManager}
              onClose={() => setShowExternalLibraryManager(false)}
              libraries={externalLibraries}
              onLibrariesChange={handleExternalLibrariesChange}
              persistenceMode={activeProjectId ? 'project' : 'legacy'}
              projectName={activeProject?.name}
              projectType={activeProject?.projectType}
            />
          </Suspense>
        )}
      </div>
    );
  }

  // Render documentation page
  if (currentView === 'documentation') {
    return (
      <div className={`min-h-screen flex flex-col bg-surface-canvas`}>
        <NavigationBar
          onAutoSaveToggle={() => setAutoSaveEnabled(!autoSaveEnabled)}
          onRun={() => handleCommand('run')}
              onExternalLibraryManagerToggle={handleExternalLibraryManagerToggle}
            onClear={handleClearAll}
          onNavigateHome={activeProjectId ? () => void handleReturnToDashboard() : undefined}
          autoSaveEnabled={autoSaveEnabled}
          customActions={
            <div className="flex items-center gap-4">
              <button
                onClick={() => setCurrentView('editor')}
                className="px-3 py-1.5 bg-vscode-statusbar hover:bg-blue-700 text-white rounded-lg transition-colors"
              >
                Back to Editor
              </button>
              <button
                onClick={() => setCurrentView('about')}
                className="px-4 py-2 bg-gray-600 hover:bg-gray-700 text-white rounded-lg transition-colors"
              >
                About
              </button>
            </div>
          }
        />
        <div className="flex-1">
          <Suspense fallback={
            <div className="flex items-center justify-center p-12">
              <div className="text-center">
                <div className="w-8 h-8 border-4 border-blue-400 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
                <p className="text-gray-400">Loading Documentation...
                </p>
              </div>
            </div>
          }>
            <DocumentationPage />
          </Suspense>
        </div>

        {/* External Library Manager for Documentation page - Phase 3 */}
        {isPhase3Ready && (
          <Suspense fallback={null}>
            <ExternalLibraryManager
              isOpen={showExternalLibraryManager}
              onClose={() => setShowExternalLibraryManager(false)}
              libraries={externalLibraries}
              onLibrariesChange={handleExternalLibrariesChange}
              persistenceMode={activeProjectId ? 'project' : 'legacy'}
              projectName={activeProject?.name}
              projectType={activeProject?.projectType}
            />
          </Suspense>
        )}
      </div>
    );
  }

  // Render history view
  if (currentView === 'history') {
    return (
      <div className={`min-h-screen flex flex-col bg-surface-canvas`}>
        <NavigationBar
          onAutoSaveToggle={() => setAutoSaveEnabled(!autoSaveEnabled)}
          onRun={() => handleCommand('run')}
              onExternalLibraryManagerToggle={handleExternalLibraryManagerToggle}
            onClear={handleClearAll}
          onNavigateHome={activeProjectId ? () => void handleReturnToDashboard() : undefined}
          autoSaveEnabled={autoSaveEnabled}
          customActions={
            <div className="flex items-center gap-4">
              <button
                onClick={() => setCurrentView('editor')}
                className="px-3 py-1.5 bg-vscode-statusbar hover:bg-blue-700 text-white rounded-lg transition-colors"
              >
                Back to Editor
              </button>
              <button
                onClick={() => setCurrentView('history')}
                className="px-4 py-2 bg-gray-600 hover:bg-gray-700 text-white rounded-lg transition-colors"
              >
                History
              </button>
            </div>
          }
        />
        <div className="flex-1">
          <Suspense fallback={
            <div className="flex items-center justify-center p-12">
              <div className="text-center">
                <div className="w-8 h-8 border-4 border-blue-400 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
                <p className="text-gray-400">Loading History...</p>
              </div>
            </div>
          }>
            <CodeHistoryPage
              onLoadCode={handleLoadHistoryCode}
              selectionHistory={[]}
              activeProjectId={activeProjectId}
              projects={projects.map((p) => ({ id: p.id, name: p.name }))}
            />
          </Suspense>
        </div>

        {/* External Library Manager for History page - Phase 3 */}
        {isPhase3Ready && (
          <Suspense fallback={null}>
            <ExternalLibraryManager
              isOpen={showExternalLibraryManager}
              onClose={() => setShowExternalLibraryManager(false)}
              libraries={externalLibraries}
              onLibrariesChange={handleExternalLibrariesChange}
              persistenceMode={activeProjectId ? 'project' : 'legacy'}
              projectName={activeProject?.name}
              projectType={activeProject?.projectType}
            />
          </Suspense>
        )}
      </div>
    );
  }

  // Render Privacy Policy page
  if (currentView === 'privacy') {
    return (
      <div className={`min-h-screen flex flex-col transition-colors bg-surface-canvas`}>
        <NavigationBar
          onAutoSaveToggle={() => setAutoSaveEnabled(!autoSaveEnabled)}
          onRun={() => handleCommand('run')}
              onExternalLibraryManagerToggle={handleExternalLibraryManagerToggle}
            onClear={handleClearAll}
          onNavigateHome={activeProjectId ? () => void handleReturnToDashboard() : undefined}
          autoSaveEnabled={autoSaveEnabled}
          customActions={
            <div className="flex items-center gap-4">
              <button
                onClick={() => setCurrentView('editor')}
                className="px-3 py-1.5 bg-vscode-statusbar hover:bg-blue-700 text-white rounded-lg transition-colors"
              >
                Back to Editor
              </button>
            </div>
          }
        />
        <div className="flex-1">
          <Suspense fallback={<div className="p-8 text-center">Loading Privacy Policy...</div>}>
            <PrivacyPolicyPage />
          </Suspense>
        </div>
      </div>
    );
  }

  // Render Terms of Service page
  if (currentView === 'terms') {
    return (
      <div className={`min-h-screen flex flex-col transition-colors bg-surface-canvas`}>
        <NavigationBar
          onAutoSaveToggle={() => setAutoSaveEnabled(!autoSaveEnabled)}
          onRun={() => handleCommand('run')}
              onExternalLibraryManagerToggle={handleExternalLibraryManagerToggle}
            onClear={handleClearAll}
          onNavigateHome={activeProjectId ? () => void handleReturnToDashboard() : undefined}
          autoSaveEnabled={autoSaveEnabled}
          customActions={
            <div className="flex items-center gap-4">
              <button
                onClick={() => setCurrentView('editor')}
                className="px-3 py-1.5 bg-vscode-statusbar hover:bg-blue-700 text-white rounded-lg transition-colors"
              >
                Back to Editor
              </button>
            </div>
          }
        />
        <div className="flex-1">
          <Suspense fallback={<div className="p-8 text-center">Loading Terms of Service...</div>}>
            <TermsOfServicePage />
          </Suspense>
        </div>
      </div>
    );
  }

  // Render Cookie Policy page
  if (currentView === 'cookies') {
    return (
      <div className={`min-h-screen flex flex-col transition-colors bg-surface-canvas`}>
        <NavigationBar
          onAutoSaveToggle={() => setAutoSaveEnabled(!autoSaveEnabled)}
          onRun={() => handleCommand('run')}
              onExternalLibraryManagerToggle={handleExternalLibraryManagerToggle}
            onClear={handleClearAll}
          onNavigateHome={activeProjectId ? () => void handleReturnToDashboard() : undefined}
          autoSaveEnabled={autoSaveEnabled}
          customActions={
            <div className="flex items-center gap-4">
              <button
                onClick={() => setCurrentView('editor')}
                className="px-3 py-1.5 bg-vscode-statusbar hover:bg-blue-700 text-white rounded-lg transition-colors"
              >
                Back to Editor
              </button>
            </div>
          }
        />
        <div className="flex-1">
          <Suspense fallback={<div className="p-8 text-center">Loading Cookie Policy...</div>}>
            <CookiePolicyPage />
          </Suspense>
        </div>
      </div>
    );
  }

  // Render Disclaimer page
  if (currentView === 'disclaimer') {
    return (
      <div className={`min-h-screen flex flex-col transition-colors bg-surface-canvas`}>
        <NavigationBar
          onAutoSaveToggle={() => setAutoSaveEnabled(!autoSaveEnabled)}
          onRun={() => handleCommand('run')}
              onExternalLibraryManagerToggle={handleExternalLibraryManagerToggle}
            onClear={handleClearAll}
          onNavigateHome={activeProjectId ? () => void handleReturnToDashboard() : undefined}
          autoSaveEnabled={autoSaveEnabled}
          customActions={
            <div className="flex items-center gap-4">
              <button
                onClick={() => setCurrentView('editor')}
                className="px-3 py-1.5 bg-vscode-statusbar hover:bg-blue-700 text-white rounded-lg transition-colors"
              >
                Back to Editor
              </button>
            </div>
          }
        />
        <div className="flex-1">
          <Suspense fallback={<div className="p-8 text-center">Loading Disclaimer...</div>}>
            <DisclaimerPage />
          </Suspense>
        </div>
      </div>
    );
  }

  // Render Contact page
  if (currentView === 'contact') {
    return (
      <div className={`min-h-screen flex flex-col transition-colors bg-surface-canvas`}>
        <NavigationBar
          onAutoSaveToggle={() => setAutoSaveEnabled(!autoSaveEnabled)}
          onRun={() => handleCommand('run')}
              onExternalLibraryManagerToggle={handleExternalLibraryManagerToggle}
            onClear={handleClearAll}
          onNavigateHome={activeProjectId ? () => void handleReturnToDashboard() : undefined}
          autoSaveEnabled={autoSaveEnabled}
          customActions={
            <div className="flex items-center gap-4">
              <button
                onClick={() => setCurrentView('editor')}
                className="px-3 py-1.5 bg-vscode-statusbar hover:bg-blue-700 text-white rounded-lg transition-colors"
              >
                Back to Editor
              </button>
            </div>
          }
        />
        <div className="flex-1">
          <Suspense fallback={<div className="p-8 text-center">Loading Contact...</div>}>
            <ContactPage />
          </Suspense>
        </div>
      </div>
    );
  }

  // Render main editor view
  /*
   * Full-stack projects get the VS Code style mode. Returned before the standard
   * editor view so the multi-panel layout is bypassed entirely — the other
   * project modes are completely unaffected by this branch.
   */
  /*
   * Chosen by the *route*, not by whether a project happens to be in memory —
   * that is what lets a refresh land back here. `fullStackProject` is still
   * honoured alongside it so any existing way into the mode keeps working even if
   * it did not move the URL.
   */
  // Render Guest Session in a completely isolated branch so normal project state & localStorage pointers are never mutated.
  if (guestSession) {
    const guestMultiFileProject: MultiFileProject = {
      projectType: 'plain',
      files: guestSession.files,
    };
    return (
      <div
        className="flex h-screen flex-col overflow-hidden bg-vsc-editor"
        data-testid="guest-session-workspace"
      >
        <div className="min-h-0 flex-1">
          <Suspense fallback={<LazyFallback label="Guest Session" variant="panel" />}>
            <VSCodeMode
              key={guestSession.projectId}
              project={guestMultiFileProject}
              projectName={guestSession.name}
              entryReason="manual"
              isGuestSession={true}
              onChangeFile={(path, content) => {
                updateGuestFile(path, content);
              }}
              onCreateFile={(path, content = '') => {
                const res = createGuestFile(path, content);
                if (!res.ok) {
                  toast.error(res.error ?? 'Invalid file name.');
                  return false;
                }
                return true;
              }}
              onRenameFile={(oldPath, newPath) => {
                const res = renameGuestFile(oldPath, newPath);
                if (!res.ok) {
                  toast.error(res.error ?? 'Invalid file name.');
                  return false;
                }
                return true;
              }}
              onDeleteFile={(path) => {
                const res = deleteGuestFile(path);
                if (!res.ok) {
                  toast.error(res.error ?? 'Could not delete file.');
                  return false;
                }
                return true;
              }}
              onDuplicateFile={(path) => {
                const res = duplicateGuestFile(path);
                if (!res.ok) toast.error(res.error ?? 'Could not duplicate file.');
              }}
              onExit={() => setShowEndGuestModal(true)}
              onOpenProjects={() => setShowEndGuestModal(true)}
              onOpenVoiceCommands={() => setShowVoiceCommands(true)}
              fontFamily={getFontFamilyCSS(settings.editorFontFamily)}
              fontSize={settings.editorFontSize}
              activeProjectId={guestSession.projectId}
              initialDirtyPaths={guestSession.dirtyPaths}
              externalLibraries={guestSession.externalLibraries}
              onExternalLibrariesChange={(_pid, libs) => updateGuestExternalLibraries(libs)}
              onSaveGuestAsProject={() => {
                setGuestSaveError(null);
                setShowSaveGuestModal(true);
              }}
              onExportGuestZip={() => void handleExportGuestZip()}
              onEndGuestSession={() => setShowEndGuestModal(true)}
              onGuestSaveSnapshot={(files) => saveGuestSessionSnapshot(files)}
              projectTabBar={
                <Suspense fallback={null}>
                  <GuestSessionBanner
                    sessionName={guestSession.name}
                    fileCount={guestSession.files.length}
                    dirtyCount={guestSession.dirtyPaths.length}
                    lastSavedAt={guestSession.lastSavedAt}
                    onSaveAsProject={() => {
                      setGuestSaveError(null);
                      setShowSaveGuestModal(true);
                    }}
                    onExportZip={() => void handleExportGuestZip()}
                    onOpenStorageLab={() => {
                      window.dispatchEvent(new CustomEvent('gb-coder:open-storage-lab'));
                    }}
                    onEndSession={() => setShowEndGuestModal(true)}
                  />
                </Suspense>
              }
            />
          </Suspense>
        </div>

        {showSaveGuestModal && (
          <Suspense fallback={null}>
            <SaveGuestProjectModal
              isOpen={showSaveGuestModal}
              defaultName={guestSession.name}
              fileCount={guestSession.files.length}
              error={guestSaveError}
              isSaving={isSavingGuestProject}
              onClose={() => {
                if (!isSavingGuestProject) {
                  setGuestSaveError(null);
                  setShowSaveGuestModal(false);
                }
              }}
              onConfirm={(name) => void handleConfirmSaveGuestProject(name)}
            />
          </Suspense>
        )}

        {showEndGuestModal && (
          <Suspense fallback={null}>
            <EndGuestSessionModal
              isOpen={showEndGuestModal}
              sessionName={guestSession.name}
              fileCount={guestSession.files.length}
              hasUserEdits={guestSession.hasUserEdits}
              onCancel={() => setShowEndGuestModal(false)}
              onExportZip={() => void handleExportGuestZip()}
              onSaveAsProject={() => {
                setShowEndGuestModal(false);
                setGuestSaveError(null);
                setShowSaveGuestModal(true);
              }}
              onConfirmEnd={handleConfirmEndGuestSession}
            />
          </Suspense>
        )}

        <Toaster position="bottom-right" toastOptions={APP_TOASTER_OPTIONS} />
      </div>
    );
  }

  if (isVSCodeRoute || fullStackProject) {
    return (
      /*
       * No NavigationBar here, deliberately. VS Code mode is a full-screen shell
       * with its own top bar, so the app's normal chrome would be a second,
       * redundant header eating vertical space. `overflow-hidden` on a `h-screen`
       * box is what stops the page itself from scrolling, which is the
       * precondition for the mode's four independent scroll regions.
       */
      <div className="flex h-screen flex-col overflow-hidden bg-vsc-editor">
        <div className="min-h-0 flex-1">
          {isRestoringWorkspace ? (
            /*
             * The stored workspace is still being read. A loading state rather
             * than the mode's empty state, because "No project loaded" would be
             * wrong for a workspace that is one tick from appearing — and a
             * message that contradicts itself a moment later is worse than a
             * spinner.
             */
            <LazyFallback label="Restoring your workspace" variant="panel" />
          ) : (
            <Suspense fallback={<LazyFallback label="VS Code mode" variant="panel" />}>
              <VSCodeMode
                key={activeProjectId || 'vscode'}
                project={fullStackProject ?? EMPTY_VSCODE_PROJECT}
                projectName={activeProject?.name}
                importSource={activeProject?.importSource}
                trustLevel={activeProject?.trustLevel}
                entryReason={vsCodeReturn ? 'manual' : 'detected'}
                onChangeFile={handleFullStackFileChange}
                onCreateFile={handleFullStackCreateFile}
                onCreateFolder={handleFullStackCreateFolder}
                onRenameFile={handleFullStackRenameFile}
                onDeleteFile={handleFullStackDeleteFile}
                onDuplicateFile={handleFullStackDuplicateFile}
                onExit={handleExitFullStack}
                onAddImport={handleAddToFullStackProject}
                onOpenVoiceCommands={() => setShowVoiceCommands(true)}
                onOpenProjects={() => void handleReturnToDashboard()}
                fontFamily={getFontFamilyCSS(settings.editorFontFamily)}
                fontSize={settings.editorFontSize}
                autoSaveEnabled={autoSaveEnabled}
                onToggleAutoSave={() => setAutoSaveEnabled(!autoSaveEnabled)}
                persistSignal={persistSignal}
                activeProjectId={activeProjectId}
                initialPersistedSnapshot={activeProjectId ? (projectBuffersRef.current.get(activeProjectId)?.savedSnapshot ?? savedFilesRef.current) : null}
                initialDirtyPaths={activeProjectId ? (dirtyByProject[activeProjectId] ?? []) : []}
                onDirtyPathsChange={handleDirtyPathsChange}
                openProjectTabs={openProjectIds.map((id) => ({
                  id,
                  name:
                    projectBuffersRef.current.get(id)?.record.name ??
                    projects.find((p) => p.id === id)?.name ??
                    'Project',
                  dirtyCount: (dirtyByProject[id] ?? []).length,
                }))}
                onSelectOpenProject={(id) => void handleOpenProjectById(id)}
                onCloseOpenProject={(id) => handleRequestCloseProject(id)}
                onOpenAdditionalProject={() => void handleReturnToDashboard()}
                onOpenEnvCredentials={() => setIsEnvCredsModalOpen(true)}
                onProjectFilesRecovered={async ({ projectId, nextFiles, updatedRecord }) => {
                  const resolvedRecord = updatedRecord ?? activeProject;
                  const nextType = resolvedRecord?.projectType ?? fullStackProjectRef.current?.projectType ?? 'plain';
                  const nextEntry = resolvedRecord?.entry ?? fullStackProjectRef.current?.entry;
                  const nextProject: MultiFileProject = {
                    projectType: nextType,
                    entry: nextEntry,
                    files: nextFiles,
                  };
                  const persistedSnap = snapshotOf(nextFiles);
                  const buf = projectBuffersRef.current.get(projectId);
                  if (buf) {
                    if (updatedRecord) buf.record = updatedRecord;
                    buf.project = nextProject;
                    buf.savedSnapshot = persistedSnap;
                    buf.pendingSave = null;
                  }
                  if (activeProjectIdRef.current !== projectId) return;
                  savedFilesRef.current = persistedSnap;
                  pendingProjectSaveRef.current = null;
                  fullStackProjectRef.current = nextProject;
                  setFullStackProject(nextProject);
                  setFileProject(nextProject);
                  if (updatedRecord) {
                    setActiveProject(updatedRecord);
                    setProjects((list) =>
                      list.map((p) => (p.id === updatedRecord.id ? updatedRecord : p)),
                    );
                  }
                  setVsCodeReturn({ projectType: nextType, entry: nextEntry });
                  const { webcontainerService } = await loadWebContainerService();
                  if (activeProjectIdRef.current !== projectId) return;
                  await webcontainerService.mountProject(
                    nextFiles,
                    undefined,
                    nextType,
                    projectId,
                  );
                  if (activeProjectIdRef.current !== projectId) return;
                  webcontainerService.requestRestart('Project files recovered');
                }}
                onCloseAllProjects={() => {
                  setCloseAllFailures([]);
                  setIsCloseAllModalOpen(true);
                }}
                pendingNavTarget={pendingNavTarget}
                onConsumeNavTarget={(seq) => {
                  setPendingNavTarget((prev) => (prev?.seq === seq ? null : prev));
                }}
                externalLibraries={externalLibraries}
                onExternalLibrariesChange={handleProjectExternalLibrariesChange}
                onNavigateToProjectLocation={(pid, path, line, col) =>
                  void handleNavigateToProjectLocation(pid, path, line, col)
                }
                onStartGuestSession={handleRequestStartGuestSession}
                onCopiedFileToProject={handleCopiedFileToProject}
                openSearchTargets={openProjectIds
                  .map((id) => {
                    const isCurrent = id === activeProjectId;
                    const buf = projectBuffersRef.current.get(id);
                    const files = isCurrent
                      ? (fullStackProject?.files ?? buf?.project.files ?? [])
                      : (buf?.project.files ?? []);
                    const name =
                      buf?.record.name ?? projects.find((p) => p.id === id)?.name ?? 'Project';
                    return {
                      projectId: id,
                      projectName: name,
                      files,
                      dirtyPaths: dirtyByProject[id] ?? [],
                    };
                  })
                  .filter((t) => t.files.length > 0)}
                projectTabBar={
                  multiProjectSettings.enabled && multiProjectSettings.showProjectTabBar ? (
                    <Suspense fallback={null}>
                      <ProjectTabBar
                        openProjects={openProjectIds.map((id) => ({
                          id,
                          name:
                            projectBuffersRef.current.get(id)?.record.name ??
                            projects.find((p) => p.id === id)?.name ??
                            'Project',
                          dirtyCount: (dirtyByProject[id] ?? []).length,
                          runtimeStatus:
                            id === activeProjectId ? 'idle' : 'stopped',
                        }))}
                        activeProjectId={activeProjectId}
                        availableProjects={projects.map((p) => ({ id: p.id, name: p.name }))}
                        maxOpenProjects={multiProjectSettings.maxOpenProjects}
                        onSelectProject={(id) => void handleOpenProjectById(id)}
                        onCloseProject={(id) => handleRequestCloseProject(id)}
                        onOpenExistingProject={(id) => void handleOpenProjectById(id)}
                        onOpenDashboard={() => void handleReturnToDashboard()}
                        onOpenResourcePanel={() => void handleOpenResourcePanel()}
                        onOpenEnvCredentials={() => setIsEnvCredsModalOpen(true)}
                        onCloseAllProjects={() => {
                          setCloseAllFailures([]);
                          setIsCloseAllModalOpen(true);
                        }}
                      />
                    </Suspense>
                  ) : undefined
                }
              />
            </Suspense>
          )}
        </div>

        {isResourcePanelOpen && (
          <Suspense fallback={null}>
            <WorkspaceResourcePanel
              isOpen={isResourcePanelOpen}
              onClose={() => setIsResourcePanelOpen(false)}
              schedulerSnapshot={resourceSnapshot}
              maxOpenProjects={multiProjectSettings.maxOpenProjects}
              projects={openProjectIds.map((id) => {
                const buf = projectBuffersRef.current.get(id);
                const rec = buf?.record ?? projects.find((p) => p.id === id);
                const savedTab = readProjectTabViewState(id);
                return {
                  id,
                  name: rec?.name ?? 'Project',
                  runtimeType: rec?.projectType ? `${rec.projectType} / browser-only` : 'Unavailable',
                  runtimeState: id === activeProjectId ? 'idle' : 'stopped',
                  lastActivityAt: rec?.lastOpenedAt ?? null,
                  openFileCount: savedTab ? savedTab.openPaths.length : null,
                  dirtyCount: (dirtyByProject[id] ?? []).length,
                  estimatedMemoryMb: null,
                  isActive: id === activeProjectId,
                };
              })}
              onSelectProject={(id) => void handleOpenProjectById(id)}
              onCloseProject={(id) => handleRequestCloseProject(id)}
            />
          </Suspense>
        )}

        {isEnvCredsModalOpen && activeProjectId && (
          <Suspense fallback={null}>
            <ProjectEnvCredentialsModal
              isOpen={isEnvCredsModalOpen}
              projectId={activeProjectId}
              projectName={activeProject?.name ?? 'Project'}
              onClose={() => setIsEnvCredsModalOpen(false)}
            />
          </Suspense>
        )}

        {isCloseAllModalOpen && (
          <Suspense fallback={null}>
            <CloseAllProjectsModal
              isOpen={isCloseAllModalOpen}
              isSaving={isClosingAll}
              failedProjects={closeAllFailures}
              projects={openProjectIds.map((id) => ({
                id,
                name:
                  projectBuffersRef.current.get(id)?.record.name ??
                  projects.find((p) => p.id === id)?.name ??
                  'Project',
                dirtyCount: (dirtyByProject[id] ?? []).length,
              }))}
              onSaveAllAndClose={() => void handleCloseAllSaveAndClose()}
              onDiscardAllAndClose={() => void handleCloseAllDiscardAndClose()}
              onCancel={() => {
                setCloseAllFailures([]);
                setIsCloseAllModalOpen(false);
              }}
            />
          </Suspense>
        )}

        {closingProjectState && (
          <Suspense fallback={null}>
            <CloseProjectConfirmModal
              isOpen={true}
              projectName={closingProjectState.name}
              dirtyCount={closingProjectState.dirtyCount}
              errorMessage={closingProjectState.error}
              isSaving={closingProjectState.isSaving}
              onSaveAndClose={() => void handleConfirmSaveAndClose()}
              onDiscardAndClose={() => void handleConfirmDiscardAndClose()}
              onCancel={() => setClosingProjectState(null)}
            />
          </Suspense>
        )}

        {showStartGuestModal && (
          <Suspense fallback={null}>
            <StartGuestSessionModal
              isOpen={showStartGuestModal}
              onClose={() => setShowStartGuestModal(false)}
              onStart={(opts) => void handleConfirmStartGuestSession(opts)}
            />
          </Suspense>
        )}

        {/*
          The same panels the standard layout uses, rendered here too because this
          branch returns before them. Reached from the mode's icon-only top bar.
          Overlays rather than embedded tabs: these are built as full-screen
          dialogs owned by App, and re-housing them would mean rebuilding them.
        */}




        {showVoiceCommands && (
          <Suspense fallback={null}>
            <VoiceCommandPanel
              isOpen={showVoiceCommands}
              onClose={() => setShowVoiceCommands(false)}
              onVoiceFeedbackChange={(enabled) => updateSettings({ voiceFeedback: enabled })}
              onContinuousChange={(enabled) => updateSettings({ voiceContinuous: enabled })}
              onLanguageChange={(language) => updateSettings({ voiceLanguage: language })}
            />
          </Suspense>
        )}

        {showNewProject && (
          <Suspense fallback={<LazyFallback label="new project" variant="overlay" />}>
            <NewProjectModal
              suggestedName={suggestProjectName(projects)}
              existingProjects={projects}
              initialTab={newProjectInitialTab}
              initialStarter={pendingStarter}
              initialTemplate={pendingWebsiteTemplate}
              initialWebsiteTemplateId={pendingWebsiteTemplateId}
              onCancel={() => {
                setShowNewProject(false);
                setNewProjectInitialTab('templates');
                setPendingStarter(null);
                setPendingWebsiteTemplate(null);
                setPendingWebsiteTemplateId(null);
                if (parseAppRoute().kind === 'new') navigateReplace(PROJECTS_ROUTE);
              }}
              onCreate={handleCreateProject}
              onOpenTemplates={() => {
                setShowNewProject(false);
                setShowTemplates(true);
              }}
              onImportFiles={importFiles}
              onOpenImportModal={() => setShowImport(true)}
              onGitHubImportSuccess={(newId) => {
                void listProjects().then((list) => setProjects(list));
                void getProject(newId).then((rec) => {
                  if (rec) void handleOpenProject(rec);
                });
              }}
            />
          </Suspense>
        )}

        {showTemplates && (
          <Suspense fallback={<LazyFallback label="templates" variant="overlay" />}>
            <TemplateSelectorModal
              isOpen={showTemplates}
              onClose={() => setShowTemplates(false)}
              onLoadTemplate={handleLoadTemplate}
              onCreateProject={handleCreateProjectFromTemplate}
            />
          </Suspense>
        )}

        {showImport && (
          <Suspense fallback={<LazyFallback label="Import" variant="overlay" />}>
            <ImportModal
              isOpen={showImport}
              onClose={() => setShowImport(false)}
              onFiles={importFiles}
              isDragging={isImportDragging}
            />
          </Suspense>
        )}

        {importPlan && (
          <Suspense fallback={<LazyFallback label="import review" variant="overlay" />}>
            <ImportReviewModal
              plan={importPlan}
              onCancel={() => setImportPlan(null)}
              onConfirm={handleConfirmImport}
              hasActiveProject={Boolean(activeProjectId || fullStackProject)}
            />
          </Suspense>
        )}

        {isPhase3Ready && showKeyboardShortcuts && (
          <Suspense fallback={null}>
            <KeyboardShortcutsHelp
              isOpen={showKeyboardShortcuts}
              onClose={() => setShowKeyboardShortcuts(false)}
              onRestoreFocus={() => {
                const editorTextarea = document.querySelector<HTMLTextAreaElement>('.monaco-editor textarea');
                editorTextarea?.focus();
              }}
            />
          </Suspense>
        )}

        {diffData && (
          <Suspense fallback={null}>
            <AiDiffModal
              isOpen={diffData.isOpen}
              onClose={() => setDiffData(null)}
              onApplyAll={diffData.onApplyAll}
              onApplyFile={diffData.onApplyFile}
              files={diffData.files}
              title={diffData.title}
            />
          </Suspense>
        )}

        {showCommandPalette && (
          <Suspense fallback={null}>
            <CommandPalette
              isOpen={showCommandPalette}
              onClose={() => setShowCommandPalette(false)}
              actions={commandPaletteActions}
            />
          </Suspense>
        )}

        {showSnapshotManager && (
          <Suspense fallback={null}>
            <SnapshotManagerModal
              isOpen={showSnapshotManager}
              onClose={() => setShowSnapshotManager(false)}
              onRestore={(snapshot) => {
                const restoredProject = snapshot.projectState.project;
                if (
                  activeProjectIdRef.current &&
                  fullStackProject &&
                  fullStackProject.projectType !== 'plain' &&
                  restoredProject.projectType === 'plain'
                ) {
                  const ok = window.confirm(
                    `This snapshot is a plain HTML/CSS/JS project, while "${activeProject?.name ?? 'this project'}" is a ${fullStackProject.projectType} project. Replace the active project files?`,
                  );
                  if (!ok) return;
                }
                if (window.confirm('Restore this snapshot? This will overwrite your current work.')) {
                  setFileProject(restoredProject);
                  setFullStackProject(restoredProject);
                  fullStackProjectRef.current = restoredProject;
                  const ownerId = activeProjectIdRef.current;
                  if (ownerId) {
                    const buf = projectBuffersRef.current.get(ownerId);
                    if (buf) {
                      buf.project = restoredProject;
                      buf.pendingSave = { projectId: ownerId, files: restoredProject.files };
                    }
                  }
                  setShowSnapshotManager(false);
                }
              }}
              onPreview={(snapshot) => {
                const currentFiles = snapshotProjectState.project.files.map((f) => ({ path: f.path, content: f.content }));
                const snapFiles = snapshot.projectState.project.files.map((f) => ({ path: f.path, content: f.content }));
                const allPaths = Array.from(new Set([...currentFiles.map((f) => f.path), ...snapFiles.map((f) => f.path)]));
                const diffFiles: DiffFile[] = allPaths.map((path) => {
                  const cur = currentFiles.find((f) => f.path === path)?.content ?? '';
                  const snp = snapFiles.find((f) => f.path === path)?.content ?? '';
                  return { path, original: cur, suggested: snp };
                });
                setDiffData({
                  isOpen: true,
                  files: diffFiles,
                  onApplyAll: () => {
                    const restoredProject = snapshot.projectState.project;
                    if (
                      activeProjectIdRef.current &&
                      fullStackProject &&
                      fullStackProject.projectType !== 'plain' &&
                      restoredProject.projectType === 'plain'
                    ) {
                      const ok = window.confirm(
                        `This snapshot is a plain HTML/CSS/JS project, while "${activeProject?.name ?? 'this project'}" is a ${fullStackProject.projectType} project. Replace the active project files?`,
                      );
                      if (!ok) return;
                    }
                    setFileProject(restoredProject);
                    setFullStackProject(restoredProject);
                    fullStackProjectRef.current = restoredProject;
                    const ownerId = activeProjectIdRef.current;
                    if (ownerId) {
                      const buf = projectBuffersRef.current.get(ownerId);
                      if (buf) {
                        buf.project = restoredProject;
                        buf.pendingSave = { projectId: ownerId, files: restoredProject.files };
                      }
                    }
                    setDiffData(null);
                  },
                  onApplyFile: () => {},
                });
              }}
            />
          </Suspense>
        )}

        {sessionRecoveryData && (
          <Suspense fallback={null}>
            <SessionRecoveryModal
              lastSavedAt={sessionRecoveryData.lastModified}
              hasActiveProject={Boolean(activeProjectId)}
              activeProjectName={activeProject?.name ?? null}
              onRestore={() => {
                if (activeProjectId && (isOpeningProject || !fullStackProject)) {
                  toast.error(
                    'Wait for the active project to finish loading before restoring an unsaved draft.',
                  );
                  return;
                }
                const draft = sessionRecoveryData.project;
                if (
                  activeProjectId &&
                  fullStackProject &&
                  fullStackProject.projectType !== 'plain' &&
                  draft.projectType === 'plain'
                ) {
                  const ok = window.confirm(
                    `The recovered draft is a standalone HTML/CSS/JS workspace, while "${activeProject?.name ?? 'this project'}" is a ${fullStackProject.projectType} project. Replace the active project files with the recovered draft?`
                  );
                  if (!ok) return;
                }
                setFileProject(draft);
                setFullStackProject(draft);
                fullStackProjectRef.current = draft;
                snapshotService.clearAutoSave();
                setSessionRecoveryData(null);
                toast.success('Unsaved draft restored');
              }}
              onDiscardDraft={() => {
                const backedUp = snapshotService.backupAutoSave();
                if (!backedUp) {
                  toast.error('Could not back up the unsaved draft; it was kept in place.');
                  return;
                }
                setSessionRecoveryData(null);
                toast.success(
                  `Unsaved draft discarded. Kept "${activeProject?.name ?? 'current project'}" intact.`,
                );
              }}
              onDismiss={() => {
                // Safe dismissal: close the modal without deleting saved recovery data.
                setSessionRecoveryData(null);
              }}
              onStartFresh={() => {
                const backedUp = snapshotService.backupAutoSave();
                if (!backedUp) {
                  toast.error('Could not back up the unsaved session; it was kept in place.');
                  return;
                }
                void handleFreshStart();
              }}
            />
          </Suspense>
        )}

        <OfflineWorkspaceBanner
          onFlushBeforeReload={handleFlushBeforeUpdate}
          onExportBackup={() => void handleExportZip()}
          storageWriteError={storageWriteError}
          onDismissStorageError={() => setStorageWriteError(null)}
          onRetrySave={handleRetryStorageSave}
          activeProjectName={activeProject?.name ?? null}
          activeProjectFiles={snapshotProjectState.project.files}
        />
        <Toaster position="bottom-right" toastOptions={APP_TOASTER_OPTIONS} />
      </div>
    );
  }

  /*
   * A project is being resolved, but its files are still being read.
   *
   * Checked before the dashboard deliberately: legacy editor routes carrying
   * a pointer (and project URLs mid-open) must show loading rather than flash
   * the dashboard for a frame. Dashboard cold arrivals never set this flag,
   * so they still land instantly.
   *
   * Rendering the editor now would show the previous project's content, or the
   * starter scaffold, for a frame before swapping — which reads as the wrong
   * project having opened.
   */
  if (isOpeningProject) {
    return (
      <div
        className={`grid min-h-screen place-items-center bg-surface-canvas`}
        data-testid="project-opening"
      >
        <LazyFallback label={activeProject ? activeProject.name : 'your project'} variant="panel" />
      </div>
    );
  }

  /*
   * Dedicated OAuth PKCE Callback screen.
   */
  if (parseAppRoute().kind === 'auth-callback') {
    return (
      <Suspense fallback={<LazyFallback label="Signing in" variant="overlay" />}>
        <AuthCallback />
        <Toaster position="bottom-right" toastOptions={APP_TOASTER_OPTIONS} />
      </Suspense>
    );
  }

  /*
   * Direct GitHub repository import route (/github/owner/repo, /tree/branch, ?ref=...&path=...).
   */
  if (directGitHubRoute) {
    return (
      <>
        <Suspense fallback={<LazyFallback label="GitHub repository import" variant="panel" />}>
          <DirectGitHubImportPage
            routeKind={directGitHubRoute.kind}
            target={directGitHubRoute.kind === 'github-import' ? directGitHubRoute.target : undefined}
            invalidReason={directGitHubRoute.kind === 'github-invalid' ? directGitHubRoute.reason : undefined}
            rawPath={directGitHubRoute.kind === 'github-invalid' ? directGitHubRoute.rawPath : undefined}
            onOpenExistingProject={(record) => {
              setDirectGitHubRoute(null);
              void handleOpenProject(record);
            }}
            onImportComplete={(record) => {
              setDirectGitHubRoute(null);
              setProjects((current) => [record, ...current.filter((item) => item.id !== record.id)]);
              void handleOpenProject(record);
            }}
            onEditRepositoryUrl={(newDirectPath) => {
              navigateTo(newDirectPath);
              const parsed = parseAppRoute();
              if (parsed.kind === 'github-import' || parsed.kind === 'github-invalid') {
                setDirectGitHubRoute(parsed);
              }
            }}
            onReturnToDashboard={() => {
              setDirectGitHubRoute(null);
              navigateTo(PROJECTS_ROUTE);
            }}
          />
        </Suspense>
        <Toaster position="bottom-right" toastOptions={APP_TOASTER_OPTIONS} />
      </>
    );
  }

  /*
   * The URL names a project this profile does not have (deleted, mistyped, or
   * a deep link from another device). Recovery screen only: never another
   * project, never an editor, nothing created.
   */
  if (unavailableProjectId) {
    return (
      <>
        <ProjectNotAvailable
          projectId={unavailableProjectId}
          onDashboard={() => {
            setUnavailableProjectId(null);
            navigateReplace(PROJECTS_ROUTE);
          }}
          onImport={() => {
            setUnavailableProjectId(null);
            navigateReplace(PROJECTS_ROUTE);
            setShowImport(true);
          }}
        />
        <Toaster position="bottom-right" toastOptions={APP_TOASTER_OPTIONS} />
      </>
    );
  }

  /*
   * The dashboard, shown whenever no project is active.
   *
   * Placed after the VS Code branch deliberately: `/ide` addresses that mode
   * directly and has its own empty state, so arriving there must not be redirected
   * into the dashboard. Stale generic editor addresses with no project are
   * corrected back to the dashboard URL by the honesty effect above.
   *
   * Drag-and-drop stays live here — the window-level import handlers are attached
   * by `useImportDrop`, not by the editor's markup — so a folder can be dropped
   * straight onto the dashboard to start a project.
   */
  if (!activeProjectId) {
    return (
      <>
        <DropZoneOverlay isDragging={isImportDragging} isPreparing={isImportPreparing} />

        <ProjectDashboard
          projects={projects}
          isLoading={isProjectListLoading}
          activeSection={dashboardSection}
          activeCollectionId={activeCollectionId}
          publicCollectionSlug={publicCollectionSlug}
          invalidCollectionRawId={invalidCollectionRawId}
          onNavigateSection={(section) => {
            setDashboardSection(section);
            setActiveCollectionId(null);
            setPublicCollectionSlug(null);
            setInvalidCollectionRawId(null);
            navigateTo(routeForDashboardSection(section));
          }}
          onSelectCollection={(collectionId) => {
            setDashboardSection('collections');
            setActiveCollectionId(collectionId);
            setPublicCollectionSlug(null);
            setInvalidCollectionRawId(null);
            navigateTo(collectionDetailUrl(collectionId));
          }}
          onBackToCollections={() => {
            setDashboardSection('collections');
            setActiveCollectionId(null);
            setPublicCollectionSlug(null);
            setInvalidCollectionRawId(null);
            navigateTo(COLLECTIONS_ROUTE);
          }}
          onOpenPublicCollection={(slug) => {
            setDashboardSection('collections');
            setActiveCollectionId(null);
            setPublicCollectionSlug(slug);
            setInvalidCollectionRawId(null);
            navigateTo(publicCollectionUrl(slug));
          }}
          onCreate={(starter) => {
            setNewProjectInitialTab('templates');
            setPendingStarter(starter ?? null);
            setPendingWebsiteTemplate(null);
            setPendingWebsiteTemplateId(null);
            setShowNewProject(true);
          }}
          onCreateFromWebsiteTemplate={(tpl) => {
            setNewProjectInitialTab('templates');
            setPendingStarter(null);
            setPendingWebsiteTemplate({ meta: tpl });
            setPendingWebsiteTemplateId(null);
            setShowNewProject(true);
          }}
          onCreateFromWebsiteTemplateId={(templateId) => {
            setNewProjectInitialTab('templates');
            setPendingStarter(null);
            setPendingWebsiteTemplate(null);
            setPendingWebsiteTemplateId(templateId);
            setShowNewProject(true);
          }}
          onOpenTemplatesModal={() => setShowTemplates(true)}
          onImportPublicGitHub={() => {
            setNewProjectInitialTab('github');
            setPendingStarter(null);
            setPendingWebsiteTemplate(null);
            setPendingWebsiteTemplateId(null);
            setShowNewProject(true);
          }}
          onOpen={(record) => void handleOpenProject(record)}
          onDelete={(record) => void handleDeleteProject(record)}
          onImport={() => setShowImport(true)}
          onProjectsChanged={() => void listProjects().then((list) => setProjects(list))}
          onStartGuestSession={handleRequestStartGuestSession}
        />

        {showStartGuestModal && (
          <Suspense fallback={null}>
            <StartGuestSessionModal
              isOpen={showStartGuestModal}
              onClose={() => setShowStartGuestModal(false)}
              onStart={(opts) => void handleConfirmStartGuestSession(opts)}
            />
          </Suspense>
        )}

        {showNewProject && (
          <Suspense fallback={<LazyFallback label="new project" variant="overlay" />}>
            <NewProjectModal
              suggestedName={suggestProjectName(projects)}
              existingProjects={projects}
              initialTab={newProjectInitialTab}
              initialStarter={pendingStarter}
              initialTemplate={pendingWebsiteTemplate}
              initialWebsiteTemplateId={pendingWebsiteTemplateId}
              onCancel={() => {
                setShowNewProject(false);
                setNewProjectInitialTab('templates');
                setPendingStarter(null);
                setPendingWebsiteTemplate(null);
                setPendingWebsiteTemplateId(null);
                // A route-visited creation screen closes back to the dashboard
                // address rather than stranding /new in history.
                if (parseAppRoute().kind === 'new') navigateReplace(PROJECTS_ROUTE);
              }}
              onCreate={handleCreateProject}
              onOpenTemplates={() => {
                setShowNewProject(false);
                setShowTemplates(true);
              }}
              onImportFiles={importFiles}
              onOpenImportModal={() => setShowImport(true)}
              onGitHubImportSuccess={(newId) => {
                void listProjects().then((list) => setProjects(list));
                void getProject(newId).then((rec) => {
                  if (rec) void handleOpenProject(rec);
                });
              }}
            />
          </Suspense>
        )}

        {showTemplates && (
          <Suspense fallback={<LazyFallback label="templates" variant="overlay" />}>
            <TemplateSelectorModal
              isOpen={showTemplates}
              onClose={() => setShowTemplates(false)}
              onLoadTemplate={handleLoadTemplate}
              onCreateProject={handleCreateProjectFromTemplate}
            />
          </Suspense>
        )}

        {showImport && (
          <Suspense fallback={<LazyFallback label="Import" variant="overlay" />}>
            <ImportModal
              isOpen={showImport}
              onClose={() => setShowImport(false)}
              onFiles={importFiles}
              isDragging={isImportDragging}
            />
          </Suspense>
        )}

        {/* Import review, reachable from a drop onto the dashboard. */}
        {importPlan && (
          <Suspense fallback={<LazyFallback label="import review" variant="overlay" />}>
            <ImportReviewModal
              plan={importPlan}
              onCancel={() => setImportPlan(null)}
              onConfirm={handleConfirmImport}
            />
          </Suspense>
        )}

        {legacyMigrationRecovery && (
          <div
            data-testid="legacy-migration-recovery-modal"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          >
            <div className="w-full max-w-md rounded-[6px] border border-stroke-subtle bg-surface-raised p-6 shadow-[var(--vscode-shadow-dialog)]">
              <h2 className="text-base font-semibold text-content-primary">
                Legacy Project Recovery Needed
              </h2>
              <p className="mt-2 text-sm text-content-secondary">
                "{legacyMigrationRecovery.record.name}" could not be automatically migrated into VS Code IDE ({legacyMigrationRecovery.reason}).
                Your original files are untouched. Export a backup before retrying.
              </p>
              <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  data-testid="legacy-recovery-export-zip"
                  onClick={() =>
                    void downloadLegacyProjectZip(
                      legacyMigrationRecovery.record,
                      legacyMigrationRecovery.files,
                    ).then(() => toast.success('Exported ZIP archive.'))
                  }
                  className="rounded-[4px] border border-stroke-subtle bg-surface-base px-3 py-1.5 text-xs font-medium text-content-primary hover:bg-surface-hover"
                >
                  Export ZIP
                </button>
                <button
                  type="button"
                  data-testid="legacy-recovery-export-json"
                  onClick={() => {
                    void downloadPortableStaticEditorBackup(
                      legacyMigrationRecovery.record,
                      legacyMigrationRecovery.files,
                    ).then(() => toast.success('Exported Static Editor JSON backup.'));
                  }}
                  className="rounded-[4px] bg-accent px-3 py-1.5 text-xs font-medium text-accent-fg hover:bg-accent-hover"
                >
                  Export Portable JSON
                </button>
                <button
                  type="button"
                  data-testid="legacy-recovery-dismiss"
                  onClick={() => setLegacyMigrationRecovery(null)}
                  className="rounded-[4px] px-3 py-1.5 text-xs font-medium text-content-secondary hover:bg-surface-hover"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        <OfflineWorkspaceBanner
          onFlushBeforeReload={handleFlushBeforeUpdate}
          onExportBackup={() => void handleExportZip()}
          storageWriteError={storageWriteError}
          onDismissStorageError={() => setStorageWriteError(null)}
          onRetrySave={handleRetryStorageSave}
          activeProjectName={activeProject?.name ?? null}
          activeProjectFiles={snapshotProjectState.project.files}
          topSlot={
            restorePromptProjects.length > 0 && !activeProjectId && !isOpeningProject ? (
              <Suspense fallback={null}>
                <WorkspaceRestorePrompt
                  isOpen={true}
                  inline={true}
                  projects={restorePromptProjects}
                  activeProjectName={
                    restorePromptProjects.find((p) => p.id === restorePromptActiveId)?.name ?? null
                  }
                  onRestore={() => {
                    const targetId = restorePromptActiveId ?? restorePromptProjects[0]?.id;
                    const ids = restorePromptProjects.map((p) => p.id);
                    setRestorePromptProjects([]);
                    setOpenProjectIds(ids);
                    if (targetId) {
                      void handleOpenProjectById(targetId);
                    }
                  }}
                  onDismiss={() => {
                    // Declining restoration preserves every saved project in IndexedDB.
                    setRestorePromptProjects([]);
                  }}
                />
              </Suspense>
            ) : null
          }
        />
        <Toaster position="bottom-right" toastOptions={APP_TOASTER_OPTIONS} />
      </>
    );
  }

  return (
    <div
      className="grid min-h-screen place-items-center bg-surface-canvas"
      data-testid="project-opening"
    >
      <LazyFallback label={activeProject ? activeProject.name : 'your workspace'} variant="panel" />
      <Toaster position="bottom-right" />
    </div>
  );
}

export default App;




