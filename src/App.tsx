import React, {
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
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
import { EDITOR_ROUTE, PROJECTS_ROUTE, VSCODE_ROUTE, isVSCodeModePath, navigateReplace, navigateTo, parseAppRoute, projectIdeUrl } from './utils/appRoutes';
import {
  clearWorkspace,
  loadWorkspace,
  saveWorkspace,
  STORAGE_WARNING_EVENT,
  StorageWarningDetail,
} from './services/vscodeWorkspaceStore';
/*
 * The project layer. Eager for the same reason as the route helpers: the first
 * render has to know whether a project is active, because that decides between
 * the dashboard and an editor. None of it names anything from the full-stack
 * feature, so the initial payload is unaffected.
 */
import {
  FileSnapshot,
  ProjectRecord,
  createProject as createProjectRecord,
  deleteProject as deleteProjectRecord,
  getProject,
  listProjects,
  readActiveProjectId,
  readProjectFiles,
  saveProjectFiles,
  snapshotOf,
  suggestProjectName,
  touchProject,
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

const DependenciesPanel = lazyWithRecovery(() => import('./components/DependenciesPanel'));
const ImportModal = lazyWithRecovery(() => import('./components/ImportModal'));
const PreviewSharePage = lazyWithRecovery(() => import('./components/PreviewSharePage'));
const LivePreviewPopoutPage = lazyWithRecovery(
  () => import('./components/preview/LivePreviewPopoutPage'),
  'Live preview popout',
);
const ImportReviewModal = lazyWithRecovery(() => import('./components/ImportReviewModal'));
import type { ImportConfirmationPayload } from './components/ImportReviewModal';
const NewProjectModal = lazyWithRecovery(() => import('./components/projects/NewProjectModal'));
import type { NewProjectSubmitPayload } from './components/projects/NewProjectModal';

/*
 * The full-stack feature (VS Code mode, sandbox panel, sandbox client, E2B
 * vocabulary) behind ONE dynamic import. It is a separate chunk from both the
 * core editor and the import/detection chunk, and is only ever rendered after a
 * detected full-stack project is confirmed — so it is only ever fetched then.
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
const KeyboardShortcutsHelp = lazyWithRecovery(() => import('./components/KeyboardShortcutsHelp'));
const CommandPalette = lazyWithRecovery(() => import('./components/CommandPalette'));

import { useLocalStorage } from './hooks/useLocalStorage';
import { useCodeHistory } from './hooks/useCodeHistory';
import { useAutoSave } from './hooks/useAutoSave';
import { useSnapshots } from './hooks/useSnapshots';
import SessionRecoveryModal from './components/SessionRecoveryModal';
import SnapshotManagerModal from './components/SnapshotManagerModal';
import { snapshotService, SnapshotProjectState } from './services/snapshotService';
import { useCodeSelection } from './hooks/useCodeSelection';
import { useSelectionOperations } from './hooks/useSelectionOperations';
import { useProject } from './hooks/useProject';
import { useSettings } from './hooks/useSettings';
import { useProgressiveLoad } from './hooks/useProgressiveLoad';
import { useCodeWriter } from './hooks/useCodeWriter';
import { useProjectBundle } from './hooks/useProjectBundle';
import { useAppShortcuts } from './hooks/useAppShortcuts';
import { useFileWorkspace } from './hooks/useFileWorkspace';
import { useConsoleFeed } from './hooks/useConsoleFeed';
import { useValidation } from './hooks/useValidation';
import { validationService } from './services/validationService';
import { editorNavigator } from './services/editorNavigator';
import SelectionToolbar from './components/SelectionToolbar';
import SelectionSidebar from './components/SelectionSidebar';
import {
  buildStandaloneHtml,
  createZipBlob,
  downloadBlob,
  formatBytes,
  htmlFilename,
  zipFilename,
} from './services/projectArchiveService';
import { ImportResult, applyImport } from './services/projectImportService';
import { capturePreview, captureFilename, downloadCapture } from './services/captureService';
import { clearShareHash, readShareLink } from './services/shareLinkService';
import * as monacoHelper from './utils/monacoSelectionHelper';
import { CodeSnippet, ConsoleLog, EditorLanguage, HistoryItem, JSEditorMode, SnippetType, SnippetScope } from './types';
import {
  MultiFileProject,
  PLAIN_CSS_PATH,
  PLAIN_HTML_PATH,
  PLAIN_JS_PATH,
  PROJECT_TYPE_LABEL,
  ProjectFile,
  ProjectType,
  createPlainProject,
  createProjectOfType,
  getFileContent,
  languageForPath,
  projectToTriple,
  setFileContent,
} from './types/files';
import { migrateSnippets } from './utils/snippetUtils';
import {
  validateWorkspaceFolder,
  validateWorkspacePath,
} from './utils/workspaceCoordination';
import { externalLibraryService, ExternalLibrary } from './services/externalLibraryService';
import { formattingService } from './services/formattingService';
import { SelectionOperationType } from './services/selectionOperationsService';
import { fetchPreviewByID } from './services/shareExportService';
import {
  UNRECOGNIZED_MESSAGE,
  VoiceAttemptDetail,
  VoiceCommandDetail,
  VoiceExportTarget,
  VoiceModalTarget,
  VoicePanelTarget,
  voiceCommandService,
} from './services/voiceCommandService';
import { customInjectionService } from './services/customInjectionService';
/*
 * PreviewSharePage is intentionally NOT imported here. It is declared with
 * React.lazy below: the standalone share page is only reached via a /preview/:id
 * URL, so bundling it into the entry chunk made every visitor pay for a route
 * almost none of them take.
 */


type AppView = 'editor' | 'history' | 'about' | 'documentation' | 'privacy' | 'terms' | 'cookies' | 'disclaimer' | 'contact' | 'preview-share' | 'preview-share-error' | 'mobile-preview' | 'preview-popout';

/*
 * Start of the desktop range. Mirrors the `desktop` / `compact` screens in
 * tailwind.config.js — mobile ≤640, tablet 641–1024, desktop ≥1025 — so the
 * handful of places that must branch in JS use the same boundary the CSS does.
 */
const DESKTOP_MIN_WIDTH = 1025;

/*
 * ===== VOICE COMMAND GLUE =====
 * Module-level so the external-store subscription identity is stable across
 * renders, which `useSyncExternalStore` requires to avoid resubscribing.
 */
const subscribeToVoice = (onStoreChange: () => void) => voiceCommandService.subscribe(onStoreChange);
const getVoiceSnapshot = () => voiceCommandService.getState();

/** Voice action -> the selection operation it maps onto. */
const VOICE_SELECTION_OPERATIONS: Record<string, SelectionOperationType> = {
  explain: 'explain',
  fix: 'debug',
  optimize: 'optimize',
  enhance_design: 'improveUI',
};

/** Human labels for the "select some code first" message. */
const VOICE_SELECTION_LABELS: Record<string, string> = {
  explain: 'explain code',
  fix: 'find and fix issues',
  optimize: 'optimize performance',
  enhance_design: 'enhance the design',
};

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

const syncWebContainerFile = (path: string, content: string): void => {
  void loadWebContainerService().then(({ webcontainerService }) =>
    webcontainerService.syncFile(path, content),
  );
};


/** First unused `new-file-N` path, so "new file" never needs a dialog. */
const nextVoiceFilePath = (project: MultiFileProject): string => {
  const existing = new Set(project.files.map((file) => file.path));
  for (let index = 1; index <= 99; index += 1) {
    const candidate = `src/new-file-${index}.js`;
    if (!existing.has(candidate)) return candidate;
  }
  return `src/new-file-${Date.now()}.js`;
};

/**
 * Minimal starter template. Previously these were an empty `.container` div and
 * an empty rule, which rendered as a blank gray Live Preview on first load and
 * gave no sense that the editor was working. This renders something immediately
 * while staying small enough to read and delete in one pass.
 */
const defaultHTML = `<!-- Welcome to GB Coder! -->
<!-- This is a modern, responsive starter template. -->
<div class="welcome-container">
  <div class="hero-card">
    <div class="hero-icon">
      <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="16 18 22 12 16 6"></polyline>
        <polyline points="8 6 2 12 8 18"></polyline>
      </svg>
    </div>
    <h1 class="hero-title">Welcome to <span class="gradient-text">GB Coder</span></h1>
    <p class="hero-subtitle">The fastest way to prototype and build modern web applications directly in your browser.</p>
    
    <div class="feature-grid">
      <div class="feature-item">
        <span class="feature-icon">⚡</span>
        <span>Instant Preview</span>
      </div>
      <div class="feature-item">
        <span class="feature-icon">✨</span>
        <span>AI Assisted</span>
      </div>
      <div class="feature-item">
        <span class="feature-icon">📦</span>
        <span>React & Vue</span>
      </div>
    </div>

    <div class="action-group">
      <button class="primary-button" id="startBtn">
        Start Building
      </button>
      <input type="text" class="styled-input" id="nameInput" placeholder="Enter your name..." />
    </div>
    
    <div id="greetingMsg" class="greeting-message hidden"></div>
  </div>
</div>`;

const defaultCSS = `/* Modern CSS Reset & Variables */
:root {
  --bg-dark: #09090b;
  --bg-card: #18181b;
  --border-color: #27272a;
  --text-main: #fafafa;
  --text-muted: #a1a1aa;
  --accent-primary: #8b5cf6;
  --accent-hover: #7c3aed;
  --gradient-start: #3b82f6;
  --gradient-end: #8b5cf6;
}

* {
  box-sizing: border-box;
  margin: 0;
  padding: 0;
}

body {
  font-family: 'Inter', system-ui, -apple-system, sans-serif;
  background-color: var(--bg-dark);
  color: var(--text-main);
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2rem;
  line-height: 1.5;
}

/* Container & Card Styling */
.welcome-container {
  width: 100%;
  max-width: 600px;
}

.hero-card {
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  border-radius: 16px;
  padding: 3rem 2rem;
  text-align: center;
  box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.5);
  animation: fadeUp 0.6s cubic-bezier(0.16, 1, 0.3, 1);
}

.hero-icon {
  display: inline-flex;
  padding: 1rem;
  background: rgba(139, 92, 246, 0.1);
  border-radius: 16px;
  color: var(--accent-primary);
  margin-bottom: 1.5rem;
}

.hero-title {
  font-size: 2.5rem;
  font-weight: 800;
  letter-spacing: -0.025em;
  margin-bottom: 1rem;
}

.gradient-text {
  background: linear-gradient(135deg, var(--gradient-start), var(--gradient-end));
  -webkit-background-clip: text;
  -webkit-text-fill-color: transparent;
  background-clip: text;
}

.hero-subtitle {
  color: var(--text-muted);
  font-size: 1.125rem;
  margin-bottom: 2.5rem;
  max-width: 400px;
  margin-inline: auto;
}

/* Feature Grid */
.feature-grid {
  display: flex;
  justify-content: center;
  gap: 1.5rem;
  margin-bottom: 2.5rem;
  flex-wrap: wrap;
}

.feature-item {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.875rem;
  color: var(--text-muted);
  background: rgba(255, 255, 255, 0.05);
  padding: 0.5rem 1rem;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.05);
}

/* Interactive Elements */
.action-group {
  display: flex;
  gap: 1rem;
  justify-content: center;
  flex-wrap: wrap;
}

.primary-button {
  background: var(--accent-primary);
  color: white;
  border: none;
  padding: 0.75rem 1.5rem;
  border-radius: 8px;
  font-weight: 600;
  font-size: 1rem;
  cursor: pointer;
  transition: all 0.2s ease;
}

.primary-button:hover {
  background: var(--accent-hover);
  transform: translateY(-1px);
  box-shadow: 0 4px 12px rgba(139, 92, 246, 0.3);
}

.styled-input {
  background: rgba(0, 0, 0, 0.2);
  border: 1px solid var(--border-color);
  color: var(--text-main);
  padding: 0.75rem 1rem;
  border-radius: 8px;
  font-size: 1rem;
  outline: none;
  transition: border-color 0.2s;
  width: 100%;
  max-width: 200px;
}

.styled-input:focus {
  border-color: var(--accent-primary);
}

.greeting-message {
  margin-top: 1.5rem;
  font-weight: 500;
  color: var(--accent-primary);
  animation: fadeIn 0.3s ease;
}

.hidden {
  display: none;
}

/* Animations */
@keyframes fadeUp {
  from { opacity: 0; transform: translateY(20px); }
  to { opacity: 1; transform: translateY(0); }
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}`;

const defaultJS = `// Interactive Logic
const startBtn = document.getElementById('startBtn');
const nameInput = document.getElementById('nameInput');
const greetingMsg = document.getElementById('greetingMsg');

startBtn?.addEventListener('click', () => {
  const name = nameInput.value.trim();
  
  // Add a simple animation class temporarily
  startBtn.style.transform = 'scale(0.95)';
  setTimeout(() => {
    startBtn.style.transform = '';
  }, 100);
  
  if (name) {
    greetingMsg.textContent = \`Hello \${name}! Ready to build something amazing?\`;
    greetingMsg.classList.remove('hidden');
  } else {
    nameInput.focus();
    nameInput.style.borderColor = '#ef4444'; // Red border for error state
    setTimeout(() => {
      nameInput.style.borderColor = '';
    }, 1000);
  }
});`;

/**
 * Shared styling for the icon-only buttons in the top toolbar: 8px radius and
 * a hairline-warm hover wash so every icon target reads as interactive.
 */
const toolbarIconButtonClass =
  'rounded-md p-2 text-content-secondary transition-colors hover:bg-surface-hover hover:text-content-primary';

/**
 * The workspace VS Code mode shows when nothing has been loaded into it yet —
 * someone opening `/ide` directly, before importing anything.
 *
 * Module-level so its identity is stable: a fresh object each render would look
 * like a new project to every effect and memo inside the mode.
 */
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
    () =>
      // A shared link must win: initialising here (rather than in an effect)
      // means useProject seeds itself from the shared code, so its reverse-sync
      // has nothing to overwrite.
      readShareLink() ?? createPlainProject(defaultHTML, defaultCSS, defaultJS),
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
  const [jsEditorMode, setJsEditorMode] = useLocalStorage<JSEditorMode>('gb-coder-js-editor-mode', 'javascript');
  /*
   * Console feed. Owns the cap, repeat collapsing, collision-free ids and the
   * per-level counts that drive the badges.
   */
  const consoleFeed = useConsoleFeed();
  /*
   * Destructured because the hook's object identity changes on every new
   * message, while these three callbacks are stable. Depending on the object
   * would invalidate every consumer each time a log arrived.
   */
  const {
    append: appendConsoleMessage,
    appendText: appendConsoleText,
    clear: clearConsole,
    clearPageMessages: clearPreviewMessages,
  } = consoleFeed;
  const [snippets, setSnippets] = useLocalStorage<CodeSnippet[]>('gb-coder-snippets', []);
  const [selectionHistory, setSelectionHistory] = useState<HistoryItem[]>([]);
  const [isHistoryPanelOpen, setIsHistoryPanelOpen] = useState(false);
  /*
   * `isMobile` means "below the desktop breakpoint" — i.e. the ≤1024px compact
   * range that Tailwind's `compact:` variant covers. Keeping the JS threshold
   * and the CSS breakpoint on the same boundary (1025px) is what stops the
   * layout from disagreeing with itself at 1024px exactly.
   */
  const [isMobile, setIsMobile] = useState<boolean>(window.innerWidth < DESKTOP_MIN_WIDTH);
  /** Off-canvas nav drawer, compact viewports only. */
  const [isNavDrawerOpen, setIsNavDrawerOpen] = useState<boolean>(false);
  /**
   * Which of the two stacked columns is on screen at ≤1024px. Desktop shows
   * both side by side and ignores this entirely.
   */
  const [mobilePane, setMobilePane] = useState<'code' | 'preview'>('code');
  const [autoSaveEnabled, setAutoSaveEnabled] = useLocalStorage<boolean>('gb-coder-autosave-enabled', true);
  const [showSnippets, setShowSnippets] = useState<boolean>(false);
  const [showFileExplorer, setShowFileExplorer] = useState<boolean>(false);
  const [showDependencies, setShowDependencies] = useState<boolean>(false);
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
  /** Session id from `/mpreview/:id`. The page fetches the document itself. */
  const [mobilePreviewId, setMobilePreviewId] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [showExternalLibraryManager, setShowExternalLibraryManager] = useState<boolean>(false);
  const [externalLibraries, setExternalLibraries] = useState<ExternalLibrary[]>([]);
  const [showExtensionsMarketplace, setShowExtensionsMarketplace] = useState<boolean>(false);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [showKeyboardShortcuts, setShowKeyboardShortcuts] = useState<boolean>(false);
  const [showCommandPalette, setShowCommandPalette] = useState<boolean>(false);
  const [showExportShare, setShowExportShare] = useState<boolean>(false);
  const [exportModalTab, setExportModalTab] = useState<'screenshot' | 'export' | 'share'>('screenshot');
  const [showImport, setShowImport] = useState<boolean>(false);
  const [showDeploy, setShowDeploy] = useState<boolean>(false);
  const [showGitHubSync, setShowGitHubSync] = useState<boolean>(false);

  // ===== NEW FEATURES STATE =====
  const [showVoiceCommands, setShowVoiceCommands] = useState(false);
  /**
   * Voice-driven request to focus a right-hand panel. The nonce makes repeat
   * requests for the same tab distinguishable, so saying "open console" twice
   * works even if the tab is already selected.
   */
  const [rightPanelRequest, setRightPanelRequest] = useState<{
    tab: VoicePanelTarget;
    nonce: number;
  } | null>(null);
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
  const [showNewProject, setShowNewProject] = useState<boolean>(
    () => parseAppRoute().kind === 'new',
  );
  const [showSnapshotManager, setShowSnapshotManager] = useState<boolean>(false);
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
  const [showStats, setShowStats] = useState(false);
  const [aiSuggestionsUsed] = useState(0);
  const [showInjectionManager, setShowInjectionManager] = useState(false);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [customInjections, setCustomInjections] = useState<any[]>([]);
  const previewRef = React.useRef<HTMLDivElement>(null);
  const [showWelcomeTour, setShowWelcomeTour] = useState(() => {
    try {
      return !localStorage.getItem('gbcoder_onboarded');
    } catch {
      return false;
    }
  });

  // Settings
  const { settings, updateSettings, getFontFamilyCSS } = useSettings();

  // Focus Mode

  // Project Management
  const project = useProject(html, css, javascript, externalLibraries);

  // Format loading states
  const [formatLoadingStates, setFormatLoadingStates] = useState<Record<EditorLanguage, boolean>>({
    html: false,
    css: false,
    javascript: false
  });


  // Selection operations
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const htmlEditorRef = React.useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cssEditorRef = React.useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const jsEditorRef = React.useRef<any>(null);
  const { selection, updateSelection, clearSelection, hasSelection } = useCodeSelection();
  const selectionOps = useSelectionOperations();

  /** Live microphone state, so the toolbar mic reflects it. */
  const voiceState = useSyncExternalStore(subscribeToVoice, getVoiceSnapshot, getVoiceSnapshot);
  useCodeWriter();

  // Code history for undo/redo functionality
  const codeHistory = useCodeHistory({ html, css, javascript });
  
  /**
   * Editor-facing view of the project: open tabs, focused file, per-file dirty
   * state and file CRUD.
   *
   * Identity key = project + editor location: switching either resets tabs and
   * the dirty baseline to the freshly loaded revision (same-type switches
   * previously leaked stale tabs and phantom dots). Dirty markers clear only
   * via markFilesSaved() on a confirmed IndexedDB commit — never on a timer.
   */
  const workspaceKey = activeProjectId ? `${activeProjectId}:${isVSCodeRoute ? 'ide' : 'editor'}` : null;

  const workspace = useFileWorkspace(
    fileProject,
    setFileProject,
    workspaceKey,
  );

  // Stable callback identity (the workspace object itself is fresh per render).
  const { markFilesSaved: markFlushedSaved } = workspace;

  /**
   * Confirmed-persist notifications for the Advanced IDE's own dirty markers.
   *
   * Carries the committed revision so the IDE clears a path only when its
   * live content still matches what was written — edits typed mid-flush stay
   * dirty. Scoped by project id so a late flush never clears a newer project.
   */
  const [persistSignal, setPersistSignal] = useState<{
    seq: number;
    projectId: string;
    files: ProjectFile[];
    at: number;
  } | null>(null);

  const snapshotProjectState = React.useMemo(() => ({
    project: fileProject,
    openPaths: workspace.openPaths,
    activePath: workspace.activePath,
    externalLibraries,
    settings: { autoSaveEnabled, theme: settings.theme, editorFontSize: settings.editorFontSize },
  }), [fileProject, workspace.openPaths, workspace.activePath, externalLibraries, autoSaveEnabled, settings.theme, settings.editorFontSize]);

  // LocalStorage mirror writes (crash-recovery source). Dirty dots are driven
  // by confirmed IndexedDB commits instead — see flushProjectSave.
  useAutoSave({
    projectState: snapshotProjectState,
    intervalMs: 2000,
    enabled: autoSaveEnabled,
  });

  /*
   * Validation. Debounced inside the hook, and driven from App rather than from
   * the console panel so the problem count stays live even while the user is
   * looking at the Live Preview tab.
   *
   * `isValidationReady` flips once an editor has mounted and handed its Monaco
   * instance to the service, which is what owns the language workers.
   */
  const [isValidationReady, setIsValidationReady] = useState(validationService.isReady());
  const validation = useValidation(fileProject, isValidationReady, workspace.activePath);

  /**
   * Called by every editor on mount. Registers the instance for click-to-jump
   * navigation and hands Monaco to the validation service.
   */
  const handleEditorReady = useCallback(
    (key: string, editor: unknown, monaco: unknown) => {
      editorNavigator.register(key, editor as never);
      if (monaco) {
        validationService.setMonaco(monaco as never);
        setIsValidationReady(true);
        
        // Let Monaco pass Ctrl+S to the global app shortcut handler
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const m = monaco as any;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const e = editor as any;
        if (m.KeyMod && m.KeyCode && e.addCommand) {
          e.addCommand(m.KeyMod.CtrlCmd | m.KeyCode.KeyS, () => {
            window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', ctrlKey: true }));
          });
        }
      }
    },
    [],
  );

  /*
   * Multi-file navigation needs the target file open before its line can be
   * revealed. Plain mode needs nothing: all three editors are always mounted.
   */
  useEffect(() => {
    editorNavigator.setActivationHandler((file) => {
      if (fileProject.projectType === 'plain') return;
      if (fileProject.files.some((projectFile) => projectFile.path === file)) {
        workspace.openFile(file);
      }
    });
    return () => editorNavigator.setActivationHandler(null);
  }, [fileProject, workspace]);

  /*
   * Switching project type unmounts one editor surface and mounts the other.
   * Dropping the registry avoids holding disposed Monaco instances.
   */
  useEffect(() => {
    editorNavigator.reset();
  }, [fileProject.projectType]);


  React.useEffect(() => {
    const handleResize = () => {
      const compact = window.innerWidth < DESKTOP_MIN_WIDTH;
      setIsMobile(compact);
      // Crossing into desktop dismisses the drawer, which has no desktop
      // representation.
      if (!compact) setIsNavDrawerOpen(false);
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // /preview/:id route and ?fork=:id detection - runs once on app init.
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const loadSharedPreview = async (shortId: string, mode: 'preview' | 'fork') => {
      try {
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
        clearConsole();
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
      const sessionId = window.location.pathname.split('/mpreview/')[1]?.split('/')[0] || '';
      if (!/^[A-Za-z0-9_-]{32}$/.test(sessionId)) {
        setCurrentView('preview-share-error');
        return;
      }
      setMobilePreviewId(sessionId);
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
      if (forkId.length !== 8) {
        toast.error("This preview has expired or doesn't exist.");
        return;
      }

      loadSharedPreview(forkId, 'fork');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

    try {
      if (!externalLibraryService) return;

      const libraries = externalLibraryService.getLibraries();
      setExternalLibraries(libraries);
    } catch (error) {
      console.error('Error loading external libraries:', error);
      // Set empty array as fallback to prevent crashes
      setExternalLibraries([]);
    }
  }, [isPhase3Ready]);


  // Migrate snippets to new format with type and scope (deferred to Phase 3)
  useEffect(() => {
    // Don't migrate snippets until Phase 3 is ready
    if (!isPhase3Ready) return;

    const migratedSnippets = migrateSnippets(snippets);
    // Only update if migration changed anything
    if (JSON.stringify(migratedSnippets) !== JSON.stringify(snippets)) {
      setSnippets(migratedSnippets);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPhase3Ready]); // Run when Phase 3 is ready

  // Sync project code when html/css/javascript changes
  useEffect(() => {
    if (project.currentProject) {
      project.updateProjectCode(html, css, javascript);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [html, css, javascript]);

  // Sync external libraries with project
  useEffect(() => {
    if (project.currentProject) {
      project.updateExternalLibraries(externalLibraries);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalLibraries]);

  // Load project code when project changes
  useEffect(() => {
    /*
     * Suppressed while a project from the project layer is open. This syncs from
     * the older localStorage record, which only ever holds an html/css/js triple —
     * letting it run would overwrite a multi-file project with a flattened copy of
     * something else.
     */
    if (activeProjectId) return;

    if (project.currentProject && !project.isLoading) {
      const proj = project.currentProject;
      if (proj.html !== html || proj.css !== css || proj.javascript !== javascript) {
        setHtml(proj.html);
        setCss(proj.css);
        setJavascript(proj.javascript);
        setExternalLibraries(proj.externalLibraries);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.currentProject?.id]);

  // External Library Manager handlers
  const handleExternalLibraryManagerToggle = () => {
    setShowExternalLibraryManager(!showExternalLibraryManager);
  };

  const handleSettingsToggle = () => {
    setShowSettings(!showSettings);
  };

  const handleExternalLibrariesChange = (libraries: ExternalLibrary[]) => {
    setExternalLibraries(libraries);

    window.dispatchEvent(new CustomEvent('external-libraries-updated'));
  };

  /**
   * Bundler diagnostics arrive as flat text. Adapted onto the structured feed so
   * build output and runtime output share one list, one cap and one clear.
   */
  const handleConsoleLog = useCallback((log: ConsoleLog) => {
    appendConsoleText(log.type, log.message, 'build');
  }, [appendConsoleText]);

  const clearConsoleLogs = useCallback(() => {
    clearConsole();
  }, [clearConsole]);

  /**
   * Client-side build for React/Vue projects. A no-op for plain projects, so
   * the default experience pays nothing for this.
   */
  const projectBundle = useProjectBundle({
    project: fileProject,
    onConsoleLog: handleConsoleLog,
  });

  /**
   * Selection handler for the multi-file editor, so the AI selection toolbar
   * works there too. Framework file languages are mapped onto the editor's
   * three-language union that the AI layer expects.
   */
  const handleMultiFileSelectionChange = useCallback(
    (editor: unknown, path: string) => {
      const language = languageForPath(path);
      const editorLanguage: EditorLanguage =
        language === 'css' ? 'css' : language === 'html' ? 'html' : 'javascript';
      updateSelection(editor, editorLanguage);
    },
    [updateSelection],
  );

  /**
   * Switches project type, replacing the workspace with that type's starter
   * files. Plain keeps the user's current code so toggling back is lossless.
   */
  /**
   * Single ZIP path for every caller (menu, terminal, voice, page footers).
   * Previously `downloadUtils.downloadAsZip` wrote an index.html with no
   * <link>/<script>, so the archive rendered unstyled and inert; it also could
   * not represent a multi-file project at all.
   */
  const handleExportZip = useCallback(async () => {
    try {
      const blob = await createZipBlob(fileProject, {
        projectName: project.currentProject?.name ?? 'gb-coder-project',
        externalLibraries,
        resolvedVersions: Object.fromEntries(
          projectBundle.resolvedPackages.map((pkg) => [pkg.name, pkg.resolvedVersion ?? pkg.version]),
        ),
      });
      downloadBlob(blob, zipFilename(project.currentProject?.name));
      toast.success(`Exported ZIP (${formatBytes(blob.size)}).`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Export failed.');
    }
  }, [fileProject, externalLibraries, project.currentProject?.name, projectBundle.resolvedPackages]);

  /** Applies a parsed import, preserving undo history. */
  const handleImportResult = useCallback(
    (result: ImportResult) => {
      codeHistory.saveState({ html, css, javascript }, 'Imported files');
      // Merged outside the state updater: updaters must stay pure, and
      // `fileProject` is already a dependency so it is never stale here.
      const { project: merged, summary } = applyImport(fileProject, result);
      setFileProject(merged);
      toast.success(summary);
    },
    [codeHistory, html, css, javascript, fileProject],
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
  const flushProjectSave = useCallback(async (): Promise<{
    ok: boolean;
    projectId: string;
    files: ProjectFile[];
  } | null> => {
    let pendingSave = pendingProjectSaveRef.current;
    if (!pendingSave && activeProjectId) {
      const currentFiles = fullStackProjectRef.current?.files ?? fileProjectRef.current.files;
      if (currentFiles && currentFiles.length > 0) {
        pendingSave = { projectId: activeProjectId, files: currentFiles };
      }
    }
    if (!pendingSave) return null;

    pendingProjectSaveRef.current = null;
    const { snapshot, persisted } = await saveProjectFiles(
      pendingSave.projectId,
      pendingSave.files,
      savedFilesRef.current,
    );
    if (!persisted) {
      pendingProjectSaveRef.current = pendingSave;
      return { ok: false, projectId: pendingSave.projectId, files: pendingSave.files };
    }
    savedFilesRef.current = snapshot;
    return { ok: true, projectId: pendingSave.projectId, files: pendingSave.files };
  }, [activeProjectId]);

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
        record.projectType === 'plain' && files.length > 0
          ? convertLegacyPlainFilesToWorkspace(files, {
              projectName: record.name,
              projectType: record.projectType,
            }).files
          : files;

      const project: MultiFileProject = {
        projectType: record.projectType,
        files: normalizedFiles,
        entry: record.entry,
      };

      savedFilesRef.current = options.seededEmpty ? new Map() : snapshotOf(normalizedFiles);
      pendingProjectSaveRef.current = null;
      seededFilesRef.current = options.seededEmpty ? normalizedFiles : null;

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
      codeHistory.saveState({ html: '', css: '', javascript: '' }, 'Fresh start');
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
    codeHistory.saveState({ html: '', css: '', javascript: '' }, 'Fresh start');
    setSessionRecoveryData(null);
    toast.success('Started fresh.');
  }, [activeProjectId, flushProjectSave, projects, applyProjectToEditor, codeHistory, markFlushedSaved]);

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
      const normalizedFiles =
        projectType === 'plain' && plan.result.files.length > 0
          ? convertLegacyPlainFilesToWorkspace(plan.result.files, {
              projectName,
              projectType,
            }).files
          : plan.result.files;

      const record = await createProjectRecord({
        name: projectName,
        editorStyle: 'vscode',
        projectType,
        entry,
        files: normalizedFiles,
      });

      if (!record) {
        toast.error('Could not save that import as a project. This browser may be blocking storage.');
        return;
      }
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
    (input: DetectedKind | ImportConfirmationPayload) => {
      if (!importPlan) return;

      const kind: DetectedKind = typeof input === 'string' ? input : input.kind;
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
        void createProjectFromImport(plan, kind, chosenName);
        return;
      }

      const projectType: ProjectType =
        kind === 'react' ? 'react' : kind === 'vue' ? 'vue' : 'plain';
      const rawIncoming = importPlan.result.files;
      const incoming =
        projectType === 'plain' && rawIncoming.length > 0
          ? convertLegacyPlainFilesToWorkspace(rawIncoming, {
              projectName: chosenName,
              projectType,
            }).files
          : rawIncoming;

      const entry =
        kind === 'fullstack' || projectType !== 'plain'
          ? importPlan.result.entry
          : undefined;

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
      setVsCodeReturn({ projectType, entry });
      setIsVSCodeRoute(true);
      setIsRestoringWorkspace(false);
      if (!activeProjectId) {
        navigateTo(VSCODE_ROUTE);
      }

      void loadWebContainerService().then(async ({ webcontainerService }) => {
        await webcontainerService.mountProject(incoming, undefined, projectType);
        webcontainerService.requestRestart(
          kind === 'fullstack' ? 'Full-stack project detected' : 'Imported files loaded',
        );
      });

      setImportPlan(null);
      toast.success(
        kind === 'fullstack'
          ? 'Full-stack project detected — WebContainer environment ready.'
          : `Imported ${incoming.length} file${incoming.length === 1 ? '' : 's'} into VS Code IDE.`,
      );
    },
    [
      importPlan,
      importShouldCreateProject,
      createProjectFromImport,
      activeProjectId,
    ],
  );

  /** Applies an edit made in VS Code mode. */
  const handleFullStackFileChange = useCallback((path: string, content: string) => {
    setFullStackProject((current) => {
      if (!current) return current;
      const next = {
        ...current,
        files: current.files.map((file) => (file.path === path ? { ...file, content } : file)),
      };
      fullStackProjectRef.current = next;
      return next;
    });
  }, []);

  /** Creates a new file in VS Code mode and syncs to WebContainer VFS. */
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
    syncWebContainerFile(safePath, content);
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
        return {
          ...prev,
          files: prev.files.map((f) =>
            f.path === oldPath
              ? { ...f, path: safeNewPath, language: languageForPath(safeNewPath) }
              : f,
          ),
        };
      }
      // Folder rename: prefix match
      const oldPrefix = oldPath.endsWith('/') ? oldPath : `${oldPath}/`;
      const newPrefix = safeNewPath.endsWith('/') ? safeNewPath : `${safeNewPath}/`;
      return {
        ...prev,
        files: prev.files.map((f) => {
          if (f.path.startsWith(oldPrefix)) {
            const renamed = newPrefix + f.path.slice(oldPrefix.length);
            return { ...f, path: renamed };
          }
          return f;
        }),
      };
    });
    return true;
  }, []);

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
      // Folder delete: remove all files starting with folder prefix
      const folderPrefix = clean.endsWith('/') ? clean : `${clean}/`;
      const next = {
        ...current,
        files: current.files.filter((f) => !f.path.startsWith(folderPrefix)),
      };
      fullStackProjectRef.current = next;
      return next;
    });
    return true;
  }, []);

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

      syncWebContainerFile(newPath, original.content);
      return {
        ...current,
        files: [
          ...current.files,
          { path: newPath, content: original.content, language: languageForPath(newPath) },
        ],
      };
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

        const existingPaths = new Set(fullStackProject?.files.map((file) => file.path) ?? []);
        const added = incoming.filter((file) => !existingPaths.has(file.path)).length;
        const replaced = incoming.length - added;

        // Automatically mount clean source files into WebContainer virtual filesystem
        // and trigger automatic dependencies installation & dev server startup!
        void loadChunk(
          () => import('./services/webcontainer/webcontainerService'),
          'WebContainer service',
        ).then(async ({ webcontainerService }) => {
          const filesToMount = isFolderOrZip
            ? incoming
            : (fullStackProject?.files ?? [])
                .map((f) => {
                  const updated = incoming.find((inc) => inc.path === f.path);
                  return updated ?? f;
                })
                .concat(incoming.filter((inc) => !(fullStackProject?.files ?? []).some((f) => f.path === inc.path)));

          await webcontainerService.mountProject(filesToMount, undefined, plan.result.projectType);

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
    [fullStackProject],
  );

  /** Keeps legacy callers safe; GB Coder now operates exclusively in VS Code IDE. */
  const handleEnterVSCodeMode = useCallback(() => {
    setIsVSCodeRoute(true);
    navigateTo(activeProjectId ? projectIdeUrl(activeProjectId) : VSCODE_ROUTE);
  }, [activeProjectId]);

  /*
   * Rebuilds the workspace after a refresh, or on a direct visit to the route.
   *
   * Files only. The sandbox is deliberately *not* restored: an E2B session does
   * not survive the page unloading and the client has no reattach API, so
   * reporting "Connected" would be a lie about a session that no longer exists.
   * The status bar reads the in-memory sandbox store, which starts empty, so it
   * says Local Mode on its own — which is the truth. The user's API key stays in
   * localStorage, so reconnecting is one click and needs no re-entry.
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

      // Canonical project screens (explicit id in the URL) — always route into VS Code IDE.
      if (route.kind === 'editor' || route.kind === 'ide' || route.kind === 'project') {
        if (activeProjectId === route.projectId) {
          if (!isVSCodeRoute || !fullStackProject) {
            setVsCodeReturn({ projectType: fileProject.projectType, entry: fileProject.entry });
            setFullStackProject(fileProject);
            setIsVSCodeRoute(true);
            setIsRestoringWorkspace(false);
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
  const handleOpenProject = useCallback(
    async (
      record: ProjectRecord,
      options?: { replaceUrl?: boolean },
    ): Promise<boolean> => {
      const transition = beginTransition();
      setIsOpeningProject(true);
      openTransitionTargetRef.current = record.id;

      try {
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
        let files = await readProjectFiles(record.id);
        if (!isCurrentTransition(transition)) return false;

        if (isLegacyPlainProject(opened)) {
          const migration = await migrateLegacyProjectToVSCode(opened.id);
          if (!isCurrentTransition(transition)) return false;
          if (!migration.ok) {
            setActiveProjectId(null);
            setActiveProject(null);
            setFullStackProject(null);
            setVsCodeReturn(null);
            setIsVSCodeRoute(false);
            setIsRestoringWorkspace(false);
            setLegacyMigrationRecovery({
              record: opened,
              files,
              reason: migration.reason,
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
        if (recoveredEmpty) {
          toast(`"${opened.name}" has no stored files — opened an empty workspace.`);
        }

        writeActiveProjectId(opened.id);
        setActiveProjectId(opened.id);
        setActiveProject(opened);
        setProjects((current) => [opened, ...current.filter((item) => item.id !== opened.id)]);

        wc.attachProject(opened.id);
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
    [applyProjectToEditor, flushProjectSave, beginTransition, isCurrentTransition],
  );
  handleOpenProjectRef.current = handleOpenProject;

  /** Creates a project from the New Project modal and opens it. */
  const handleCreateProject = useCallback(
    async ({
      name,
      template,
      selectedTemplate,
    }: NewProjectSubmitPayload): Promise<boolean | void> => {
      const transition = beginTransition();
      setIsOpeningProject(true);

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

      if (template === 'template' && selectedTemplate) {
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
          const { enhancedTemplateService } = await import('./services/enhancedTemplateService');
          const fetched = await enhancedTemplateService.getTemplateById(selectedTemplate.meta.id);
          if (fetched && 'files' in fetched) {
            files = fetched.files.map((f) => ({
              path: f.path,
              content: f.content,
              language: languageForPath(f.path),
            }));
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
      });

      if (!record) {
        toast.error('Could not create the project. This browser may be blocking local storage.');
        setIsOpeningProject(false);
        return false;
      }
      if (!isCurrentTransition(transition)) {
        setProjects((current) => [record, ...current]);
        setShowNewProject(false);
        if (parseAppRoute().kind === 'new') navigateReplace(PROJECTS_ROUTE);
        return true;
      }

      setShowNewProject(false);
      setProjects((current) => [record, ...current]);
      if (parseAppRoute().kind === 'new') navigateReplace(PROJECTS_ROUTE);
      writeActiveProjectId(record.id);
      setActiveProjectId(record.id);
      setActiveProject(record);
      applyProjectToEditor(record, files, { navigate: true });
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
    [unavailableProjectId, beginTransition],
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
    navigateTo(PROJECTS_ROUTE);

    // Re-read so the list reflects the lastOpenedAt just written.
    setProjects(await listProjects());
  }, [flushProjectSave, beginTransition, isCurrentTransition]);
  handleReturnToDashboardRef.current = handleReturnToDashboard;

  /* The dashboard's list, loaded once. */
  useEffect(() => {
    void listProjects().then((list) => {
      setProjects(list);
      setIsProjectListLoading(false);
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
  const projectFilesToPersist = fullStackProject?.files ?? fileProject.files;

  useEffect(() => {
    if (!autoSaveEnabled || !activeProjectId || isOpeningProject) return;
    // A recovered-empty seed is a draft: never auto-persist the scaffold
    // itself. The first real edit swaps the array identity and persists.
    if (seededFilesRef.current && projectFilesToPersist === seededFilesRef.current) return;

    pendingProjectSaveRef.current = { projectId: activeProjectId, files: projectFilesToPersist };
    const timer = window.setTimeout(() => {
      void flushProjectSave().then((result) => {
        if (!result?.ok) return;
        // The commit landed. Adopt the flushed revision as the clean baseline
        // — but only if the user has not since moved to another project (its
        // baseline was reset on switch and must not be touched).
        if (result.projectId === activeProjectId) {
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
  }, [autoSaveEnabled, activeProjectId, isOpeningProject, projectFilesToPersist, flushProjectSave, markFlushedSaved]);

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

  /*
   * Editor style preference is managed explicitly on mode transitions
   * (handleEnterVSCodeMode, leaveVSCodeMode, applyProjectToEditor)
   * rather than reactive effects, preserving user choice reliably.
   */

  /** Ctrl/Cmd+Shift+S — capture and save a PNG without opening the modal. */
  const handleQuickScreenshot = useCallback(async () => {
    try {
      const capture = await capturePreview(previewRef.current, { format: 'png' });
      downloadCapture(capture, captureFilename('png', project.currentProject?.name ?? 'gb-coder'));
      toast.success('Screenshot saved.');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Screenshot failed.');
    }
  }, [project.currentProject?.name]);

  const handleOpenExport = useCallback((tab: 'screenshot' | 'export' | 'share' = 'export') => {
    setExportModalTab(tab);
    setShowExportShare(true);
  }, []);

  useAppShortcuts({
    onOpenExport: () => handleOpenExport('export'),
    onOpenImport: () => setShowImport(true),
    onQuickScreenshot: handleQuickScreenshot,
    onSave: async () => {
      // Format-on-save functionality
      await Promise.all([
        handleFormatHtml(),
        handleFormatCss(),
        handleFormatJavascript()
      ]);
      toast.success('Code formatted on save.');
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
    { id: 'open-snapshot-manager', title: 'Open Snapshot Manager', section: 'Navigation', perform: () => setShowSnapshotManager(true) },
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
    }

    const onHashChange = () => {
      const shared = readShareLink();
      if (!shared) return;
      applySharedProject(shared);
    };

    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  /** Pins a package version so it survives before the import is written. */
  const handlePinDependency = useCallback((name: string, version: string) => {
    setFileProject((current) => ({
      ...current,
      dependencies: { ...(current.dependencies ?? {}), [name]: version },
    }));
    setFullStackProject((current) => {
      if (!current) return current;
      return {
        ...current,
        dependencies: { ...(current.dependencies ?? {}), [name]: version },
      };
    });
  }, []);

  const handleUnpinDependency = useCallback((name: string) => {
    setFileProject((current) => {
      const { [name]: removed, ...rest } = current.dependencies ?? {};
      void removed;
      return { ...current, dependencies: rest };
    });
    setFullStackProject((current) => {
      if (!current) return current;
      const { [name]: removed, ...rest } = current.dependencies ?? {};
      void removed;
      return { ...current, dependencies: rest };
    });
  }, []);

  const handleUpdatePackageFile = useCallback(
    (path: string, content: string) => {
      if (isVSCodeRoute || fullStackProject) {
        handleFullStackFileChange(path, content);
      } else {
        setFileProject((current) => setFileContent(current, path, content));
      }
    },
    [isVSCodeRoute, fullStackProject, handleFullStackFileChange],
  );

  const handleNewProject = useCallback((projectType: ProjectType) => {
    setFileProject((current) => {
      if (current.projectType === projectType) return current;

      /*
       * Returning to plain mode restores the exact files the user last had
       * there. Deriving them from the framework project instead would hand back
       * an empty index.html, silently destroying their work.
       */
      if (projectType === 'plain') {
        return lastPlainProjectRef.current ?? createPlainProject(defaultHTML, defaultCSS, defaultJS);
      }

      return createProjectOfType(projectType);
    });
    clearConsole();
    toast.success(`Started a new ${PROJECT_TYPE_LABEL[projectType]} project.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCommand = async (command: string) => {
    const [cmd, ...args] = command.toLowerCase().split(' ');

    switch (cmd) {
      case 'run':
        clearConsole();
        break;
      case 'clear':
        clearConsoleLogs();
        break;
      case 'download':
        void handleExportZip();
        break;
      case 'theme':
        // DESIGN.md ships a single light system — there is no theme to switch.
        break;
      case 'toggle':
        if (args[0] === 'theme') {
          toast('The editor uses a single fixed theme.');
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

  const saveSnippet = (name: string, htmlCode: string, cssCode: string, jsCode: string, description?: string, tags?: string[], category?: string, type?: SnippetType, scope?: SnippetScope) => {
    const snippetId = (() => {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
          return crypto.randomUUID();
        }
      } catch {}
      return `snip-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    })();

    const snippet: CodeSnippet = {
      id: snippetId,
      name,
      description,
      html: htmlCode,
      css: cssCode,
      javascript: jsCode,
      createdAt: new Date().toISOString(),
      tags,
      category,
      type: type || 'full',
      scope: scope || 'private',
    };
    setSnippets(prev => [...prev, snippet]);
  };

  const updateSnippet = (id: string, updates: Partial<CodeSnippet>) => {
    setSnippets(prev => prev.map(snippet =>
      snippet.id === id
        ? { ...snippet, ...updates, updatedAt: new Date().toISOString() }
        : snippet
    ));
  };

  const loadSnippet = (snippet: CodeSnippet) => {
    codeHistory.saveState({ html, css, javascript }, `Loaded snippet: ${snippet.name}`);

    setHtml(snippet.html);
    setCss(snippet.css);
    setJavascript(snippet.javascript);
    clearConsole();
  };





  // NEW: Insert snippet (append to editors)
  const insertSnippet = (snippet: CodeSnippet) => {
    codeHistory.saveState({ html, css, javascript }, `Inserted snippet: ${snippet.name}`);

    // Insert based on snippet type
    const snippetType = snippet.type || 'full';
    switch (snippetType) {
      case 'html':
        setHtml(prev => prev + '\n' + snippet.html);
        break;
      case 'css':
        setCss(prev => prev + '\n' + snippet.css);
        break;
      case 'javascript':
        setJavascript(prev => prev + '\n' + snippet.javascript);
        break;
      case 'full':
        // For full snippets, append all non-empty sections
        if (snippet.html) setHtml(prev => prev + '\n' + snippet.html);
        if (snippet.css) setCss(prev => prev + '\n' + snippet.css);
        if (snippet.javascript) setJavascript(prev => prev + '\n' + snippet.javascript);
        break;
    }

    clearConsole();
  };
  const deleteSnippet = (id: string) => {
    setSnippets(prev => prev.filter(s => s.id !== id));
  };

  const handleClearAll = async () => {
    // Save current state to history before clearing
    codeHistory.saveState({ html, css, javascript }, 'Clear all code');

    // Clear all code completely
    setHtml('');
    setCss('');
    setJavascript('');
    clearConsole();

    // Clear auto-save data
    localStorage.removeItem('gb-coder-autosave');
    if (project.currentProject) {
      localStorage.removeItem(`gb-coder-project-autosave-${project.currentProject.id}`);
    }

    // Reset project name if exists
    if (project.currentProject) {
      await project.updateProjectName('Untitled Project');
    }
  };

  // History Panel Handlers
  const handleJumpToSnapshot = (snapshotId: string) => {
    const state = codeHistory.jumpToSnapshot(snapshotId);
    if (state) {
      setHtml(state.html);
      setCss(state.css);
      setJavascript(state.javascript);
    }
  };

  const handleCreateSnapshot = () => {
    codeHistory.createSnapshot();
  };

  // Format handlers
  const handleFormatHtml = async () => {
    setFormatLoadingStates(prev => ({ ...prev, html: true }));
    try {
      const result = await formattingService.formatCode(html, 'html');
      if (result.success && result.formattedCode !== html) {
        codeHistory.saveState({ html, css, javascript }, 'Formatted HTML');
        setHtml(result.formattedCode);
      } else if (result.error) {
        console.error('HTML formatting error:', result.error);
      }
    } catch (error) {
      console.error('Failed to format HTML:', error);
    } finally {
      setFormatLoadingStates(prev => ({ ...prev, html: false }));
    }
  };

  const handleFormatCss = async () => {
    setFormatLoadingStates(prev => ({ ...prev, css: true }));
    try {
      const result = await formattingService.formatCode(css, 'css');
      if (result.success && result.formattedCode !== css) {
        codeHistory.saveState({ html, css, javascript }, 'Formatted CSS');
        setCss(result.formattedCode);
      } else if (result.error) {
        console.error('CSS formatting error:', result.error);
      }
    } catch (error) {
      console.error('Failed to format CSS:', error);
    } finally {
      setFormatLoadingStates(prev => ({ ...prev, css: false }));
    }
  };

  const handleFormatJavascript = async () => {
    setFormatLoadingStates(prev => ({ ...prev, javascript: true }));
    try {
      const result = await formattingService.formatCode(javascript, 'javascript');
      if (result.success && result.formattedCode !== javascript) {
        codeHistory.saveState({ html, css, javascript }, 'Formatted JavaScript');
        setJavascript(result.formattedCode);
      } else if (result.error) {
        console.error('JavaScript formatting error:', result.error);
      }
    } catch (error) {
      console.error('Failed to format JavaScript:', error);
    } finally {
      setFormatLoadingStates(prev => ({ ...prev, javascript: false }));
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



  const loadInjections = useCallback(() => {
    setCustomInjections(customInjectionService.getCustomInjections(project.currentProject?.id));
  }, [project.currentProject?.id]);

  useEffect(() => {
    loadInjections();
  }, [loadInjections]);

  const handleUpdateInjections = useCallback(() => {
    loadInjections();
  }, [loadInjections]);

  // Selection Operation Handlers
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const handleSelectionChange = useCallback((editor: any, language: EditorLanguage) => {
    updateSelection(editor, language);
  }, [updateSelection]);

  const handleSelectionOperation = useCallback(async (operation: SelectionOperationType) => {
    if (!hasSelection || !selection.code || !selection.language) return;

    // Always send the FULL contents of all three files so the AI can see
    // cross-file dependencies. `selection.fullFileCode` comes straight from the
    // Monaco model, so it is the freshest copy of the targeted file.
    /*
     * For a plain project the three fixed files are the whole context. For a
     * React/Vue project the AI gets every file plus which one is focused, so it
     * can reason about imports between them rather than a single snippet.
     */
    const isFrameworkProject = fileProject.projectType !== 'plain';

    const projectContext = {
      html: selection.language === 'html' ? selection.fullFileCode : html,
      css: selection.language === 'css' ? selection.fullFileCode : css,
      javascript: selection.language === 'javascript' ? selection.fullFileCode : javascript,
      ...(isFrameworkProject
        ? {
            projectType: fileProject.projectType,
            activePath: workspace.activePath ?? undefined,
            files: fileProject.files.map((file) => ({
              path: file.path,
              language: file.language,
              content: file.content,
            })),
          }
        : {}),
    };

    const result = await selectionOps.executeOperation(operation, selection.code, selection.language, projectContext);

    // Save to history if successful.
    // Errors are surfaced by useSelectionOperations via toast.error — no outer
    // catch block is needed here, and adding one would silently swallow errors
    // that the user needs to see.
    if (result) {
      const newItem: HistoryItem = {
        id: Date.now().toString(),
        timestamp: Date.now(),
        operation: operation,
        language: selection.language,
        codePreview: selection.code.substring(0, 100) + (selection.code.length > 100 ? '...' : ''),
        result: result
      };
      setSelectionHistory(prev => [newItem, ...prev]);
    }
  }, [hasSelection, selection, selectionOps, html, css, javascript, fileProject, workspace.activePath]);

  const handleApplySelectionChanges = useCallback((newCode: string) => {
    const activeResult = selectionOps.result;

    if (!activeResult || typeof newCode !== 'string' || !newCode.trim()) {
      toast.error('Nothing to apply — the AI returned no code.');
      return;
    }

    // The AI reports which file its code belongs to. Only a same-file result
    // paired with a live selection may be applied as a range replacement;
    // anything else is a complete file replacement.
    const targetFile: EditorLanguage = activeResult.targetFile || selection.language || 'html';
    const canReplaceSelection =
      activeResult.appliesToSelection !== false &&
      targetFile === selection.language &&
      !!selection.editorInstance &&
      !!selection.range;

    const originalContent = canReplaceSelection ? (selection.code || '') : (targetFile === 'html' ? html : targetFile === 'css' ? css : javascript);

    setDiffData({
      isOpen: true,
      title: `Review: ${activeResult.operation}`,
      files: [{
        path: targetFile === 'html' ? 'index.html' : targetFile === 'css' ? 'styles.css' : 'script.js',
        original: originalContent,
        suggested: newCode,
        language: targetFile,
      }],
      onApplyFile: () => {}, // Handled by applyAll for single file
      onApplyAll: () => {
        codeHistory.saveState({ html, css, javascript }, `Applied ${activeResult.operation}`);

        if (canReplaceSelection) {
          const success = monacoHelper.replaceSelectedCode(selection.editorInstance!, newCode, selection.range!);

          if (!success) {
            toast.error('Could not apply the change to the editor.');
            return;
          }
        } else {
          // Whole-file replacement — including the cross-file case where the real
          // fix lives in a file the user did not have selected.
          const setterByFile: Record<EditorLanguage, (value: string) => void> = {
            html: setHtml,
            css: setCss,
            javascript: setJavascript,
          };

          setterByFile[targetFile](newCode);

          if (targetFile !== selection.language) {
            toast.success(`Applied to the ${targetFile.toUpperCase()} file — that is where the fix belonged.`);
          }
        }

        clearSelection();
        selectionOps.clearResult();
        setDiffData(null);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, selectionOps, codeHistory, html, css, javascript, clearSelection]);

  const handleCloseSelectionResult = useCallback(() => {
    selectionOps.clearResult();
  }, [selectionOps]);

  /* ===================================================================== */
  /* ===== VOICE COMMANDS ================================================ */
  /* ===================================================================== */

  /**
   * Every voice action below has an equivalent button, menu item, or shortcut
   * elsewhere in the app. Voice is an additional way in, never the only one.
   */

  /** "Export as PNG / JPEG / SVG / HTML / ZIP", plus CodePen and JSFiddle. */
  const runVoiceExport = useCallback(
    async (target: VoiceExportTarget) => {
      switch (target) {
        case 'png':
          await handleQuickScreenshot();
          voiceCommandService.speak('Screenshot saved');
          return;
        case 'jpeg':
        case 'svg':
          try {
            const capture = await capturePreview(previewRef.current, { format: target });
            downloadCapture(
              capture,
              captureFilename(target, project.currentProject?.name ?? 'gb-coder'),
            );
            toast.success(`Saved ${target.toUpperCase()}.`);
            voiceCommandService.speak('Export complete');
          } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Capture failed.');
            voiceCommandService.speak('Export failed');
          }
          return;
        case 'html':
          /*
           * A multi-file project cannot collapse into one .html file, so it
           * falls back to the ZIP that preserves its structure.
           */
          if (fileProject.projectType !== 'plain') {
            toast.success('Multi-file projects export as a ZIP — building it now.');
            await handleExportZip();
            return;
          }
          try {
            const standalone = buildStandaloneHtml(fileProject, {
              projectName: project.currentProject?.name ?? 'GB Coder Project',
              externalLibraries,
            });
            downloadBlob(
              standalone,
              htmlFilename(project.currentProject?.name),
              'text/html;charset=utf-8',
            );
            toast.success('Exported standalone HTML.');
            voiceCommandService.speak('Export complete');
          } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Export failed.');
            voiceCommandService.speak('Export failed');
          }
          return;
        case 'zip':
          await handleExportZip();
          voiceCommandService.speak('Export complete');
          return;
        case 'codepen':
        case 'jsfiddle':
          // These need a user gesture on a real form/window, so hand off to the
          // Share tab rather than trying to pop a blocked window.
          handleOpenExport('share');
          toast.success(`Open ${target === 'codepen' ? 'CodePen' : 'JSFiddle'} from the Share tab.`);
          return;
        default:
          handleOpenExport('export');
      }
    },
    [
      handleQuickScreenshot,
      handleExportZip,
      handleOpenExport,
      fileProject,
      externalLibraries,
      project.currentProject?.name,
    ],
  );

  /** "Open templates / settings / statistics / …" */
  const runVoiceOpen = useCallback(
    (target: VoiceModalTarget) => {
      switch (target) {
        case 'templates':
          setShowTemplates(true);
          return 'Templates';
        case 'settings':
          setShowSettings(true);
          return 'Settings';
        case 'statistics':
          setShowStats(true);
          return 'Statistics';
        case 'export':
          handleOpenExport('export');
          return 'Export';
        case 'share':
          handleOpenExport('share');
          return 'Share';
        case 'import':
          setShowImport(true);
          return 'Import';
        case 'history':
          setCurrentView('history');
          return 'History';
        case 'snippets':
          setShowSnippets(true);
          return 'Snippets';
        case 'shortcuts':
          setShowKeyboardShortcuts(true);
          return 'Keyboard shortcuts';
        case 'dependencies':
          setShowDependencies(true);
          return 'Dependencies';
        case 'libraries':
          setShowExternalLibraryManager(true);
          return 'External libraries';
        case 'extensions':
          setShowExtensionsMarketplace(true);
          return 'Extensions';
        case 'injection':
          setShowInjectionManager(true);
          return 'Custom injection';
        case 'voice':
          setShowVoiceCommands(true);
          return 'Voice commands';
        default:
          return null;
      }
    },
    [handleOpenExport],
  );

  /** "New file" / "Create a new file called utils.js" */
  const runVoiceNewFile = useCallback(
    (spokenPath?: string) => {
      if (fileProject.projectType === 'plain') {
        toast.error('Single-file projects have a fixed HTML, CSS and JS set. Start a React or Vue project to add files.');
        voiceCommandService.speak('New files need a React or Vue project');
        return;
      }

      const path = spokenPath?.trim() || nextVoiceFilePath(fileProject);
      const result = workspace.createFile(path);

      if (!result.ok) {
        toast.error(result.error ?? `Could not create ${path}.`);
        voiceCommandService.speak('Could not create the file');
        return;
      }

      toast.success(`Created ${path}.`);
      voiceCommandService.speak('File created');
    },
    [fileProject, workspace],
  );

  /** Copies the runnable single-file bundle to the clipboard. */
  const runVoiceCopy = useCallback(async () => {
    try {
      const standalone = buildStandaloneHtml(fileProject, {
        projectName: project.currentProject?.name ?? 'GB Coder Project',
        externalLibraries,
      });
      await navigator.clipboard.writeText(standalone);
      toast.success('Copied the full page to the clipboard.');
      voiceCommandService.speak('Copied');
    } catch {
      toast.error('Clipboard access was blocked by the browser.');
      voiceCommandService.speak('Copy failed');
    }
  }, [fileProject, externalLibraries, project.currentProject?.name]);

  /**
   * Central dispatcher for the `voice-command` event. Reads live values from the
   * render scope, so it is re-created every render and reached through a ref
   * (below) to keep a single, permanent event listener.
   */
  /*
   * Deliberately not memoized: it is only ever reached through the ref below,
   * so a stable identity would buy nothing while risking stale reads of
   * `handleCommand` and the formatters, which are plain per-render functions.
   */
  const handleVoiceCommandDetail = async (detail: VoiceCommandDetail) => {
    const { action, param } = detail;

    // Selection-driven AI operations share one guard and one code path.
    const selectionOperation = VOICE_SELECTION_OPERATIONS[action];
    if (selectionOperation) {
      if (!hasSelection || !selection.code) {
        toast.error(`Select some code first, then say it again to ${VOICE_SELECTION_LABELS[action]}.`);
        voiceCommandService.speak('Error: no code selected');
        return;
      }
      await handleSelectionOperation(selectionOperation);
      return;
    }

    switch (action) {
      case 'run':
        await handleCommand('run');
        toast.success('Running code.');
        voiceCommandService.speak('Running code');
        return;

      case 'build_open':
      case 'build':
      case 'build_followup':
        voiceCommandService.speak('Build with AI is no longer available');
        return;

      case 'export':
        await runVoiceExport((param as VoiceExportTarget) ?? 'png');
        return;

      case 'save_project':
        await handleExportZip();
        voiceCommandService.speak('Project saved');
        return;

      case 'open_modal': {
        const opened = runVoiceOpen(param as VoiceModalTarget);
        if (!opened) {
          toast.error(UNRECOGNIZED_MESSAGE);
          return;
        }
        toast.success(`Opened ${opened}.`);
        voiceCommandService.speak(`${opened} open`);
        return;
      }

      case 'new_file':
        runVoiceNewFile(param);
        return;

      case 'clear_console':
        clearConsoleLogs();
        toast.success('Console cleared.');
        voiceCommandService.speak('Console cleared');
        return;

      case 'format':
        await handleFormatHtml();
        await handleFormatCss();
        await handleFormatJavascript();
        voiceCommandService.speak('Code formatted');
        return;

      case 'copy':
        await runVoiceCopy();
        return;

      case 'toggle_theme': {
        // DESIGN.md ships a single light system — nothing to toggle.
        toast('The editor uses a single fixed theme.');
        voiceCommandService.speak('This editor uses a single fixed theme.');
        return;
      }

      case 'open_panel': {
        const target = (param as VoicePanelTarget) ?? 'console';
        setRightPanelRequest({ tab: target, nonce: Date.now() });
        toast.success(`Opened the ${target} panel.`);
        voiceCommandService.speak(`${target} open`);
        return;
      }

      case 'validate_now':
        setRightPanelRequest({ tab: 'validator', nonce: Date.now() });
        validation.revalidate();
        toast.success('Re-running validation.');
        voiceCommandService.speak('Checking your code');
        return;

      case 'open_file': {
        if (!param) return;
        /*
         * Normalization lower-cases everything, so the spoken name is matched
         * against real paths case-insensitively rather than guessing casing.
         */
        const wanted = param.toLowerCase();
        const target = fileProject.files.find((file) => {
          const path = file.path.toLowerCase();
          return path === wanted || path.endsWith(`/${wanted}`);
        });

        if (!target) {
          toast.error(`No file matching "${param}".`);
          voiceCommandService.speak('File not found');
          return;
        }
        if (fileProject.projectType === 'plain') {
          toast.success(`${target.path} is already open below.`);
          return;
        }
        workspace.openFile(target.path);
        toast.success(`Opened ${target.path}.`);
        voiceCommandService.speak('File open');
        return;
      }

      case 'undo': {
        const restored = codeHistory.undo();
        if (!restored) {
          toast.error('Nothing left to undo.');
          voiceCommandService.speak('Nothing to undo');
          return;
        }
        setHtml(restored.html);
        setCss(restored.css);
        setJavascript(restored.javascript);
        toast.success('Undone.');
        voiceCommandService.speak('Undone');
        return;
      }

      case 'redo': {
        const restored = codeHistory.redo();
        if (!restored) {
          toast.error('Nothing to redo.');
          voiceCommandService.speak('Nothing to redo');
          return;
        }
        setHtml(restored.html);
        setCss(restored.css);
        setJavascript(restored.javascript);
        toast.success('Redone.');
        voiceCommandService.speak('Redone');
        return;
      }

      case 'share_link':
        handleOpenExport('share');
        toast.success('Create a share link from the Share tab.');
        voiceCommandService.speak('Share options open');
        return;

      case 'set_language': {
        // The service already swapped the recognition instance; persist it.
        if (param) updateSettings({ voiceLanguage: param });
        return;
      }

      case 'start_listening':
        setShowVoiceCommands(true);
        return;

      case 'sandbox_connect':
      case 'sandbox_stop':
        toast('In-browser WebContainer is active.', { icon: '⚡' });
        voiceCommandService.speak('WebContainer is active');
        return;

      case 'help':
        setShowVoiceCommands(true);
        voiceCommandService.speak('Here are the commands');
        return;

      case 'unrecognized':
        toast.error(UNRECOGNIZED_MESSAGE);
        return;

      default:
        return;
    }
  };

  /*
   * A ref keeps exactly one listener attached for the app's lifetime while the
   * handler itself always sees fresh state. Re-subscribing on every dependency
   * change would risk dropping an event mid-command.
   */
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

  /*
   * Every recognition attempt is mirrored into the Console tab at INFO level, so
   * a misfire can be diagnosed from inside the app rather than from devtools.
   */
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<VoiceAttemptDetail>).detail;
      if (!detail) return;

      const confidence = `${Math.round(detail.score * 100)}%`;
      const resolved =
        detail.action === null
          ? 'no match'
          : `${detail.action}${detail.param ? `(${detail.param})` : ''}`;

      appendConsoleText(
        'info',
        `[voice] "${detail.transcript}" -> ${resolved} · ${confidence} · ${detail.outcome}` +
          (detail.matchedPhrase ? ` · matched "${detail.matchedPhrase}"` : ''),
        'voice',
      );
    };

    window.addEventListener('voice-attempt', listener);
    return () => window.removeEventListener('voice-attempt', listener);
  }, [appendConsoleText]);

  /**
   * Settings own the voice preferences; the service is told about changes.
   *
   * Language is reconciled rather than pushed on the first pass. The service
   * restores its own persisted language in its constructor, so blindly applying
   * the settings value here would overwrite a restored choice with the default
   * on every reload.
   */
  const voiceLanguageReconciled = useRef(false);
  useEffect(() => {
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
  }, [settings.voiceFeedback, settings.voiceContinuous, settings.voiceLanguage, updateSettings]);

  /*
   * Gated voice actions. Cloud Sandbox is disabled; WebContainer handles execution.
   */
  useEffect(() => {
    voiceCommandService.setCapabilities({ sandbox: false });
  }, []);

  /** Toolbar mic: opens the overlay and starts listening, or stops it. */
  const handleToggleVoice = useCallback(() => {
    if (voiceState.isListening) {
      voiceCommandService.stopListening();
      return;
    }

    /*
     * Opening the overlay auto-starts listening, but if it is *already* open and
     * merely paused (single-command mode stops after each command), setting the
     * same state changes nothing and the mic would stay off. Start it explicitly.
     */
    if (showVoiceCommands) {
      voiceCommandService.startListening();
      return;
    }
    setShowVoiceCommands(true);
  }, [voiceState.isListening, showVoiceCommands]);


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
            <CodeHistoryPage selectionHistory={selectionHistory} />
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
                entryReason={vsCodeReturn ? 'manual' : 'detected'}
                onChangeFile={handleFullStackFileChange}
                onCreateFile={handleFullStackCreateFile}
                onRenameFile={handleFullStackRenameFile}
                onDeleteFile={handleFullStackDeleteFile}
                onDuplicateFile={handleFullStackDuplicateFile}
                onExit={handleExitFullStack}
                onAddImport={handleAddToFullStackProject}
                onOpenDependencies={() => setShowDependencies(true)}
                onOpenVoiceCommands={() => setShowVoiceCommands(true)}
                onOpenProjects={() => void handleReturnToDashboard()}
                fontFamily={getFontFamilyCSS(settings.editorFontFamily)}
                fontSize={settings.editorFontSize}
                persistSignal={persistSignal}
                activeProjectId={activeProjectId}
              />
            </Suspense>
          )}
        </div>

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
              onCancel={() => {
                setShowNewProject(false);
                if (parseAppRoute().kind === 'new') navigateReplace(PROJECTS_ROUTE);
              }}
              onCreate={(input) => handleCreateProject(input)}
              onOpenTemplates={() => {
                setShowNewProject(false);
                setShowTemplates(true);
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

        <SnapshotManagerModal
          isOpen={showSnapshotManager}
          onClose={() => setShowSnapshotManager(false)}
          onRestore={(snapshot) => {
            if (window.confirm('Restore this snapshot? This will overwrite your current work.')) {
              const restoredProject = snapshot.projectState.project;
              setFileProject(restoredProject);
              setFullStackProject(restoredProject);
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
                setFileProject(snapshot.projectState.project);
                setFullStackProject(snapshot.projectState.project);
                setDiffData(null);
              },
              onApplyFile: () => {},
            });
          }}
        />

        {sessionRecoveryData && (
          <SessionRecoveryModal
            lastSavedAt={sessionRecoveryData.lastModified}
            onRestore={() => {
              setFileProject(sessionRecoveryData.project);
              setFullStackProject(sessionRecoveryData.project);
              setSessionRecoveryData(null);
              toast.success('Session restored');
            }}
            onStartFresh={() => {
              const backedUp = snapshotService.backupAutoSave();
              if (!backedUp) {
                toast.error('Could not back up the unsaved session; it was kept in place.');
              }
              void handleFreshStart();
            }}
          />
        )}

        <Toaster position="bottom-right" />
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
        <Toaster position="bottom-right" />
      </Suspense>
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
        <Toaster position="bottom-right" />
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
          onCreate={() => setShowNewProject(true)}
          onOpen={(record) => void handleOpenProject(record)}
          onDelete={(record) => void handleDeleteProject(record)}
          onImport={() => setShowImport(true)}
          onProjectsChanged={() => void listProjects().then((list) => setProjects(list))}
        />

        {showNewProject && (
          <Suspense fallback={<LazyFallback label="new project" variant="overlay" />}>
            <NewProjectModal
              suggestedName={suggestProjectName(projects)}
              existingProjects={projects}
              onCancel={() => {
                setShowNewProject(false);
                // A route-visited creation screen closes back to the dashboard
                // address rather than stranding /new in history.
                if (parseAppRoute().kind === 'new') navigateReplace(PROJECTS_ROUTE);
              }}
              onCreate={(input) => handleCreateProject(input)}
              onOpenTemplates={() => {
                setShowNewProject(false);
                setShowTemplates(true);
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
            <div className="w-full max-w-md rounded-xl border border-stroke-subtle bg-surface-raised p-6 shadow-xl">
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
                  className="rounded-lg border border-stroke-subtle bg-surface-base px-3 py-1.5 text-xs font-medium text-content-primary hover:bg-surface-hover"
                >
                  Export ZIP
                </button>
                <button
                  type="button"
                  data-testid="legacy-recovery-export-json"
                  onClick={() => {
                    downloadPortableStaticEditorBackup(
                      legacyMigrationRecovery.record,
                      legacyMigrationRecovery.files,
                    );
                    toast.success('Exported Static Editor JSON backup.');
                  }}
                  className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
                >
                  Export Portable JSON
                </button>
                <button
                  type="button"
                  data-testid="legacy-recovery-dismiss"
                  onClick={() => setLegacyMigrationRecovery(null)}
                  className="rounded-lg px-3 py-1.5 text-xs font-medium text-content-secondary hover:bg-surface-hover"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        <Toaster position="bottom-right" />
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




