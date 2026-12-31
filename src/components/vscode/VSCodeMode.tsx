import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { OnMount } from '@monaco-editor/react';
import {
  RefreshCw,
  ExternalLink,
  Minimize2,
  AlertTriangle,
} from 'lucide-react';
import toast from 'react-hot-toast';
import FileTreeView, { FileTreeViewHandle } from './FileTreeView';
import CodeAssistPanel from './CodeAssistPanel';
import DependenciesPanel from '../DependenciesPanel';
import VoiceCommandPanel from '../VoiceCommandPanel';
const TerminalTab = React.lazy(() => import('../Console/TerminalTab'));
import WorkspaceSearchPanel from './WorkspaceSearchPanel';
import ProblemsPanel from './ProblemsPanel';
import OutputPanel from './OutputPanel';
import CommandPalette, {
  type CommandPaletteInitialMode,
  type PaletteSymbolItem,
} from '../CommandPalette';
import {
  WorkbenchActionModal,
  type WorkbenchModalRequest,
} from '../workbench/WorkbenchActionModal';
import {
  createCommandRegistry,
} from '../../services/workbench/commandRegistry';
import { buildWorkbenchCommands } from '../../services/workbench/buildWorkbenchCommands';
import type * as monacoEditor from 'monaco-editor';
import { diagnosticsService } from '../../services/diagnostics/diagnosticsService';
import { parseBridgeMessage } from '../../services/consoleBridge';
import Tooltip from '../ui/Tooltip';
import Codicon from '../ui/Codicon';
import {
  chooseEvictionTab,
  remapPath,
  validateWorkspaceFolder,
  validateWorkspacePath,
} from '../../utils/workspaceCoordination';
import { useTheme } from '../../hooks/useTheme';
import {
  evaluatePreviewProvenance,
  getPreviewIframeAttributes,
} from '../../services/webcontainer/previewProvenance';
import { MultiFileProject, ProjectFile } from '../../types/files';
import { carriesFiles, collectTransfer } from '../../utils/dropTransfer';
import {
  readViewState,
  reconcileViewState,
  writeViewState,
} from '../../services/vscodeWorkspaceStore';
import {
  readProjectTabViewState,
  reconcileProjectTabViewState,
  workspaceSessionRegistry,
  writeProjectTabViewState,
} from '../../services/workspace/multiProjectWorkspaceStore';
import {
  isModelOwnedByProject,
  normalizeModelRelativePath,
  parseProjectModelUriPath,
} from '../../utils/monacoModelUri';
import { webcontainerService, WebContainerWriteError } from '../../services/webcontainer/webcontainerService';
import { webcontainerWatcher } from '../../services/webcontainer/webcontainerWatcher';
import { terminalSessionManager } from '../../services/webcontainer/terminalSessionManager';
import { terminalProfileSessionStore } from '../../services/runtime/terminalProfiles';
import { devServerManager } from '../../services/webcontainer/devServerManager';
import { ataService } from '../../services/ata/ataService';
import { registerTsSemanticNavigationProviders } from '../../services/editor/tsNavigationService';
import { getPackageManagerInstallArgs } from '../../services/webcontainer/projectCommandDetection';
import {
  computeExecutionConfigHash,
  evaluateAutoExecutionPolicy,
  inspectPackageLifecycleHooks,
  runtimeTrustRegistry,
} from '../../services/webcontainer/runtimeTrust';
import type {
  ProjectImportSource,
  ProjectRecord,
  ProjectTrustLevel,
} from '../../services/projects/projectDatabase';
import RepositoryTrustDialog from '../github/RepositoryTrustDialog';
import OpenInGbCoderModal from '../github/OpenInGbCoderModal';
import { detectFramework, FRAMEWORK_LABELS } from '../../services/import/projectDetection';
import {
  detectNativeRuntimeFromFiles,
  nativeRuntimeManager,
} from '../../services/nativeRuntime/nativeRuntimeManager';
import {
  projectStartupCoordinator,
  type NativeRuntimeDriver,
  type WebContainerRuntimeDriver,
} from '../../services/runtime/projectStartupCoordinator';
import {
  dependencySyncCoordinator,
  type DependencySyncContext,
} from '../../services/runtime/dependencySyncCoordinator';
import { runtimeExecutionSettingsStore } from '../../services/runtime/executionSettings';
import type { NativeExecutionRequest } from '../../services/nativeRuntime/types';
import { livePreviewChannel } from '../../services/preview/livePreviewChannel';
import { previewReloadService } from '../../services/preview/previewReloadService';
import {
  buildInstrumentedStaticFallbackSrcDoc,
  getStaticServerCommand,
  isStaticPreviewable,
} from '../../services/webcontainer/staticServerAdapter';
import {
  computeContentHash,
  loadVisualEditSettings,
  sanitizeStagedStyleMap,
  validateVisualEditMessage,
  VISUAL_EDIT_CHANNEL,
  VISUAL_EDIT_VERSION,
  type SelectedElementInfo,
  type VisualCssProperty,
  type VisualSourcePatchProposal,
} from '../../services/visualEdit';
import { codeAssistService } from '../../services/ai/codeAssistService';
import { Snapshot } from '../../services/snapshotService';
import { editorConflictService, type ExternalFileConflict } from '../../services/editor/editorConflictService';
import { saveProjectFiles, readProjectFiles, snapshotOf } from '../../services/projects/projectDatabase';
import {
  validateSnippetMutationScope,
  type SnippetMutationScope,
} from '../../services/snippets/snippetStorage';
import type { FileRevisionSummary } from '../../services/checkpoints/checkpointTypes';
import type { ExternalLibrary } from '../../services/externalLibraryValidation';
import { LazyChunkBoundary, loadIdeFeatureChunk } from './LazyChunkBoundary';

const loadSnapshotManagerModule = (
  attempt: number,
  lastFailedUrl: string | null,
  onErrorUrl: (url: string | null) => void,
) => loadIdeFeatureChunk(() => import('../SnapshotManagerModal'), attempt, lastFailedUrl, onErrorUrl);
const loadFileTimelineModule = (
  attempt: number,
  lastFailedUrl: string | null,
  onErrorUrl: (url: string | null) => void,
) => loadIdeFeatureChunk(() => import('./FileTimelinePanel'), attempt, lastFailedUrl, onErrorUrl);
const FileTimelineDiffModal = React.lazy(() => import('./FileTimelineDiffModal'));
const loadSnippetManagerModule = (
  attempt: number,
  lastFailedUrl: string | null,
  onErrorUrl: (url: string | null) => void,
) => loadIdeFeatureChunk(() => import('./SnippetManagerModal'), attempt, lastFailedUrl, onErrorUrl);
const loadExternalLibraryManagerModule = (
  attempt: number,
  lastFailedUrl: string | null,
  onErrorUrl: (url: string | null) => void,
) => loadIdeFeatureChunk(() => import('../ExternalLibraryManager'), attempt, lastFailedUrl, onErrorUrl);
const loadStorageLabModule = (
  attempt: number,
  lastFailedUrl: string | null,
  onErrorUrl: (url: string | null) => void,
) => loadIdeFeatureChunk(() => import('../storageLab/BrowserStorageLabModal'), attempt, lastFailedUrl, onErrorUrl);
const loadVisualRegressionModule = (
  attempt: number,
  lastFailedUrl: string | null,
  onErrorUrl: (url: string | null) => void,
) => loadIdeFeatureChunk(() => import('../visualRegression/VisualRegressionBoardModal'), attempt, lastFailedUrl, onErrorUrl);
const loadDebugLabModule = (
  attempt: number,
  lastFailedUrl: string | null,
  onErrorUrl: (url: string | null) => void,
) => loadIdeFeatureChunk(() => import('../debugLab/DebugAndRunLabModal'), attempt, lastFailedUrl, onErrorUrl);
const loadDesignLabModule = (
  attempt: number,
  lastFailedUrl: string | null,
  onErrorUrl: (url: string | null) => void,
) => loadIdeFeatureChunk(() => import('../designLab/DesignLabModal'), attempt, lastFailedUrl, onErrorUrl);
const loadProjectToolsModule = (
  attempt: number,
  lastFailedUrl: string | null,
  onErrorUrl: (url: string | null) => void,
) => loadIdeFeatureChunk(() => import('../projectTools/ProjectToolsModal'), attempt, lastFailedUrl, onErrorUrl);
const loadDataToolsModule = (
  attempt: number,
  lastFailedUrl: string | null,
  onErrorUrl: (url: string | null) => void,
) => loadIdeFeatureChunk(() => import('../dataTools/DataToolsModal'), attempt, lastFailedUrl, onErrorUrl);
const loadPerfToolsModule = (
  attempt: number,
  lastFailedUrl: string | null,
  onErrorUrl: (url: string | null) => void,
) => loadIdeFeatureChunk(() => import('../perfTools/PerformanceToolsModal'), attempt, lastFailedUrl, onErrorUrl);
const loadExportShareModule = (
  attempt: number,
  lastFailedUrl: string | null,
  onErrorUrl: (url: string | null) => void,
) => loadIdeFeatureChunk(() => import('../ExportShareModal'), attempt, lastFailedUrl, onErrorUrl);
const SyntaxRewriteModal = React.lazy(() => import('./SyntaxRewriteModal'));
const CopyToProjectModal = React.lazy(() => import('../workbench/CopyToProjectModal'));
const WebsiteQualityAuditorModal = React.lazy(
  () => import('../workbench/WebsiteQualityAuditorModal'),
);
const VisualStyleInspectorPanel = React.lazy(
  () => import('../workbench/VisualStyleInspectorPanel'),
);
const VisualEditDiffModal = React.lazy(
  () => import('../workbench/VisualEditDiffModal'),
);
const LazyProjectFileRecoveryModal = React.lazy(
  () => import('../recovery/ProjectFileRecoveryModal'),
);
import type { CrossProjectSearchTarget } from '../../services/search/workspaceSearchService';
import type { CrossProjectCopyResult } from '../../services/workspace/crossProjectFileCopyService';
import { registerRecoveryGuard } from '../../utils/loadChunk';
import { useAuth } from '../../features/auth/useAuth';
import {
  getCloudProject,
  saveProjectToCloud,
  createCloudProject,
} from '../../services/projects/cloudProjectService';

// Phase 2 Workbench Architecture Imports
import { WorkbenchShell } from '../workbench/WorkbenchShell';
import { WorkbenchSettingsModal } from '../workbench/WorkbenchSettingsModal';
import { WorkbenchLivePreview } from '../workbench/WorkbenchLivePreview';
import { defaultPreviewRouter } from '../../services/orchestration/previewRouter';
import { GitSourceControlPanel } from '../workbench/GitSourceControlPanel';
import { RuntimeManagerPanel } from '../workbench/RuntimeManagerPanel';
const LazyDatabasePanel = React.lazy(() =>
  import('../workbench/DatabasePanel').then((m) => ({ default: m.DatabasePanel })),
);
import {
  defaultIdeRuntimeBridge,
  defaultTerminalRouter,
  RuntimeError,
} from '../../services/runtime';
import {
  getAssistDockLocation,
  loadWorkbenchLayout,
  saveWorkbenchLayout,
  WORKBENCH_PRESETS,
  moveAssistToContainer,
  removeAssistFromRight,
  closeCodeAssist,
  showLivePreview,
  showCodeAssist,
  resetPanelLayout,
} from '../../services/workbench/workbenchLayoutStore';
import type {
  WorkbenchLayoutState,
  ViewId,
  ContainerId,
} from '../../services/workbench/workbenchTypes';

interface VSCodeModeProps {
  project: MultiFileProject;
  projectName?: string;
  importSource?: ProjectImportSource;
  trustLevel?: ProjectTrustLevel;
  onChangeFile: (path: string, content: string, ownerProjectId?: string) => void;
  onCreateFile?: (path: string, content?: string) => boolean | void;
  onCreateFolder?: (folderPath: string) => boolean | void;
  onRenameFile?: (oldPath: string, newPath: string) => boolean | void;
  onDeleteFile?: (path: string) => boolean | void;
  onDuplicateFile?: (path: string) => void;
  onExit: () => void;
  fontFamily: string;
  fontSize: number;
  autoSaveEnabled?: boolean;
  onToggleAutoSave?: () => void;
  persistSignal?: { seq: number; projectId: string; files: ProjectFile[] } | null;
  activeProjectId?: string | null;
  entryReason?: 'detected' | 'manual';
  onAddImport?: (input: {
    files?: File[];
    entries?: unknown[];
    handles?: Promise<unknown>[];
    unreadableDirectories?: string[];
  }) => Promise<void>;
  onOpenDependencies?: () => void;
  onOpenAIChat?: () => void;
  onOpenVoiceCommands?: () => void;
  onOpenProjects?: () => void;
  projectTabBar?: React.ReactNode;
  openProjectTabs?: Array<{ id: string; name: string; dirtyCount: number }>;
  onSelectOpenProject?: (projectId: string) => void;
  onCloseOpenProject?: (projectId: string) => void;
  onOpenAdditionalProject?: () => void;
  onDirtyPathsChange?: (projectId: string, dirtyPaths: string[]) => void;
  initialDirtyPaths?: string[];
  initialPersistedSnapshot?: Map<string, string> | null;
  openSearchTargets?: CrossProjectSearchTarget[];
  onNavigateToProjectLocation?: (projectId: string, path: string, line?: number, column?: number) => void;
  onCopiedFileToProject?: (result: CrossProjectCopyResult) => void;
  onOpenEnvCredentials?: () => void;
  onCloseAllProjects?: () => void;
  pendingNavTarget?: { projectId: string; path: string; line?: number; column?: number; seq: number } | null;
  onConsumeNavTarget?: (seq: number) => void;
  externalLibraries?: ExternalLibrary[];
  onExternalLibrariesChange?: (
    projectId: string,
    libraries: ExternalLibrary[],
  ) => void | { ok: boolean; error?: string } | Promise<{ ok: boolean; error?: string }>;
  /** True when running an isolated disposable in-memory guest session (Issue #91). */
  isGuestSession?: boolean;
  onStartGuestSession?: () => void;
  onSaveGuestAsProject?: () => void;
  onExportGuestZip?: () => void;
  onEndGuestSession?: () => void;
  onGuestSaveSnapshot?: (files: ProjectFile[]) => { ok: boolean; savedAt: number; fileCount: number };
  onProjectFilesRecovered?: (payload: {
    projectId: string;
    nextFiles: ProjectFile[];
    updatedRecord?: ProjectRecord | null;
    updatedPaths: string[];
    removedPaths: string[];
  }) => void | Promise<void>;
}

const subscribeWebContainer = (onChange: () => void) => webcontainerService.subscribe(onChange);
const getWebContainerSnapshot = () => webcontainerService.getState();

const MAX_TABS = 12;

const MONACO_LANGUAGE_BY_EXTENSION: Record<string, string> = {
  html: 'html', htm: 'html',
  css: 'css', scss: 'scss', sass: 'scss', less: 'less',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript',
  vue: 'html', svelte: 'html',
  json: 'json', jsonc: 'json',
  py: 'python', rb: 'ruby', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin',
  php: 'php', jq: 'plaintext', cs: 'csharp', sh: 'shell', bash: 'shell', sql: 'sql',
  graphql: 'graphql', gql: 'graphql',
  md: 'markdown', mdx: 'markdown',
  yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini', cfg: 'ini', conf: 'ini',
  env: 'shell', txt: 'plaintext', svg: 'xml',
};

const monacoLanguageForPath = (path: string): string => {
  const base = path.split(/[/\\]/).pop() ?? '';
  if (/^dockerfile$/i.test(base)) return 'dockerfile';
  if (/^makefile$/i.test(base)) return 'makefile';
  if (/^\.env(\..+)?$/i.test(base)) return 'shell';
  const dot = base.lastIndexOf('.');
  if (dot === -1) return 'plaintext';
  return MONACO_LANGUAGE_BY_EXTENSION[base.slice(dot + 1).toLowerCase()] ?? 'plaintext';
};

const VSCodeMode: React.FC<VSCodeModeProps> = ({
  project,
  projectName = 'gb-coder-project',
  importSource,
  trustLevel,
  onChangeFile,
  onCreateFile,
  onCreateFolder,
  onRenameFile,
  onDeleteFile,
  onDuplicateFile,
  onExit,
  fontFamily,
  fontSize,
  autoSaveEnabled = true,
  onToggleAutoSave,
  persistSignal,
  activeProjectId,
  onAddImport,
  onOpenDependencies: _onOpenDependencies,
  onOpenAIChat: _onOpenAIChat,
  onOpenVoiceCommands: _onOpenVoiceCommands,
  onOpenProjects,
  projectTabBar,
  openProjectTabs = [],
  onSelectOpenProject,
  onCloseOpenProject,
  onOpenAdditionalProject,
  onDirtyPathsChange,
  initialDirtyPaths = [],
  initialPersistedSnapshot = null,
  openSearchTargets = [],
  onNavigateToProjectLocation,
  onCopiedFileToProject,
  onOpenEnvCredentials,
  onCloseAllProjects,
  pendingNavTarget,
  onConsumeNavTarget,
  externalLibraries = [],
  onExternalLibrariesChange,
  isGuestSession = false,
  onStartGuestSession,
  onSaveGuestAsProject,
  onExportGuestZip,
  onEndGuestSession,
  onGuestSaveSnapshot,
  onProjectFilesRecovered,
}) => {
  const { isDark, setTheme } = useTheme();

  const webcontainer = useSyncExternalStore(
    subscribeWebContainer,
    getWebContainerSnapshot,
    getWebContainerSnapshot,
  );
  const nativeRuntimeState = useSyncExternalStore(
    nativeRuntimeManager.subscribe,
    nativeRuntimeManager.getSnapshot,
    nativeRuntimeManager.getSnapshot,
  );
  const startupCoordinatorState = useSyncExternalStore(
    projectStartupCoordinator.subscribe,
    projectStartupCoordinator.getSnapshot,
    projectStartupCoordinator.getSnapshot,
  );
  const executionSettingsState = useSyncExternalStore(
    runtimeExecutionSettingsStore.subscribe,
    runtimeExecutionSettingsStore.getSnapshot,
    runtimeExecutionSettingsStore.getSnapshot,
  );
  const effectiveStartupMode = useMemo(
    () =>
      runtimeExecutionSettingsStore.resolveEffectiveStartupMode(
        activeProjectId || (project as { id?: string }).id || 'default-project',
      ).effectiveMode,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeProjectId, project, executionSettingsState],
  );
  const detectedNativeRuntime = useMemo(() => {
    const fw = detectFramework(project.files);
    if (fw.runtimeSupport === 'unsupported') return null;
    const hasRootNodeManifest = project.files.some(
      (f) => (f.path || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() === 'package.json',
    );
    if (hasRootNodeManifest && fw.primaryFramework !== 'python' && fw.primaryFramework !== 'php' && fw.primaryFramework !== 'wordpress' && fw.primaryFramework !== 'jq' && fw.primaryFramework !== 'ruby') {
      return null;
    }
    return detectNativeRuntimeFromFiles(project.files, fw.primaryFramework);
  }, [project.files]);

  const [isReloadingPreview, setIsReloadingPreview] = useState(false);
  const [previewLoadError, setPreviewLoadError] = useState<string | null>(null);
  const previewIframeRef = useRef<HTMLIFrameElement>(null);
  const fullscreenIframeRef = useRef<HTMLIFrameElement>(null);

  const [splitOpenPaths, setSplitOpenPaths] = useState<string[]>([]);
  const [splitActivePath, setSplitActivePath] = useState<string | null>(null);
  const [splitRatio, setSplitRatio] = useState<number>(50);
  const [splitDirection, setSplitDirection] = useState<'vertical' | 'horizontal'>('vertical');

  const effectiveProjectId = activeProjectId || (project as { id?: string }).id || 'default-project';
  const effectiveProjectIdRef = useRef<string>(effectiveProjectId);
  effectiveProjectIdRef.current = effectiveProjectId;
  const [restoredViewMeta] = useState(() => {
    if (isGuestSession) {
      const first = project.files[0];
      return {
        openPaths: first ? [first.path] : [],
        activePath: first?.path ?? null,
        splitOpenPaths: [] as string[],
        splitActivePath: null as string | null,
        hasExplicitState: true,
      };
    }
    const projectScoped = readProjectTabViewState(effectiveProjectId);
    if (projectScoped !== null) {
      const reconciled = reconcileProjectTabViewState(projectScoped, project.files);
      return {
        openPaths: reconciled.openPaths,
        activePath: reconciled.activePath,
        splitOpenPaths: reconciled.splitOpenPaths ?? [],
        splitActivePath: reconciled.splitActivePath ?? null,
        hasExplicitState: true,
      };
    }
    const legacy = reconcileViewState(readViewState(), project.files);
    return {
      openPaths: legacy.openPaths,
      activePath: legacy.activePath,
      splitOpenPaths: [] as string[],
      splitActivePath: null as string | null,
      hasExplicitState: legacy.openPaths.length > 0,
    };
  });
  const [openPaths, setOpenPaths] = useState<string[]>(restoredViewMeta.openPaths);
  const [activePath, setActivePath] = useState<string | null>(restoredViewMeta.activePath);
  const hasHydratedViewRef = useRef(restoredViewMeta.hasExplicitState);
  const [dirtyPaths, setDirtyPaths] = useState<Set<string>>(() => new Set(initialDirtyPaths));

  const { user: authUser } = useAuth();
  const [isCloudSyncing, setIsCloudSyncing] = useState(false);
  const [cloudRevision, setCloudRevision] = useState<number | null>(null);

  useEffect(() => {
    let isCancelled = false;
    if (isGuestSession || !activeProjectId || !authUser) {
      setCloudRevision(null);
      return;
    }
    void getCloudProject(activeProjectId)
      .then((record) => {
        if (!isCancelled && record) {
          setCloudRevision(record.cloud_revision);
        }
      })
      .catch(() => {
        if (!isCancelled) setCloudRevision(null);
      });
    return () => {
      isCancelled = true;
    };
  }, [activeProjectId, authUser, isGuestSession]);

  // Phase 2 Workbench Layout State
  const [workbenchLayout, setWorkbenchLayout] = useState<WorkbenchLayoutState>(() => loadWorkbenchLayout());
  const lastNonAssistLeftViewRef = useRef<ViewId>('explorer');

  useEffect(() => {
    if (workbenchLayout.primarySidebar.activeViewId !== 'code-assist') {
      lastNonAssistLeftViewRef.current = workbenchLayout.primarySidebar.activeViewId;
    }
  }, [workbenchLayout.primarySidebar.activeViewId]);

  useEffect(() => {
    saveWorkbenchLayout(workbenchLayout);
  }, [workbenchLayout]);

  const activePathMirrorRef = useRef<string | null>(null);
  activePathMirrorRef.current = activePath;
  const splitActivePathMirrorRef = useRef<string | null>(null);
  splitActivePathMirrorRef.current = splitActivePath;
  const dirtyPathsMirrorRef = useRef<Set<string>>(dirtyPaths);
  dirtyPathsMirrorRef.current = dirtyPaths;
  const projectFilesMirrorRef = useRef<ProjectFile[]>(project.files);
  projectFilesMirrorRef.current = project.files;
  // Optimistic baseline snapshot per project so manual Ctrl+S / recovery guard
  // diff only modified paths and detect cross-tab conflicts instead of overwriting
  // unrelated files written by another tab.
  const lastSavedSnapshotRef = useRef<{ projectId: string | null; snapshot: Map<string, string> | null }>({
    projectId: null,
    snapshot: null,
  });
  if (effectiveProjectId && effectiveProjectId !== 'default-project' && lastSavedSnapshotRef.current.projectId !== effectiveProjectId) {
    lastSavedSnapshotRef.current = {
      projectId: effectiveProjectId,
      snapshot: initialPersistedSnapshot ? new Map(initialPersistedSnapshot) : snapshotOf(project.files),
    };
  }
  const onCreateFileRef = useRef(onCreateFile);
  onCreateFileRef.current = onCreateFile;
  const onChangeFileRef = useRef(onChangeFile);
  onChangeFileRef.current = onChangeFile;
  const onDeleteFileRef = useRef(onDeleteFile);
  onDeleteFileRef.current = onDeleteFile;
  const isExternalUpdateRef = useRef(false);
  const resolvingConflictsRef = useRef<Set<string>>(new Set());

  const [deviceViewport, setDeviceViewport] = useState<'desktop' | 'tablet' | 'mobile'>('desktop');
  const [isProjectRootOpen, setIsProjectRootOpen] = useState(true);
  const [isInfoOpen, setIsInfoOpen] = useState(false);
  const [isOutlineOpen, setIsOutlineOpen] = useState(false);
  const [isTimelineOpen, setIsTimelineOpen] = useState(false);
  const [isSyntaxRewriteOpen, setIsSyntaxRewriteOpen] = useState(false);
  const [isWebsiteAuditOpen, setIsWebsiteAuditOpen] = useState(false);
  const [isVisualEditOpen, setIsVisualEditOpen] = useState(false);
  const [visualEditSessionId, setVisualEditSessionId] = useState(
    () => `ve-sess-${Date.now().toString(36)}`,
  );
  const [selectedVisualElement, setSelectedVisualElement] = useState<SelectedElementInfo | null>(null);
  const [stagedVisualStyles, setStagedVisualStyles] = useState<Partial<Record<VisualCssProperty, string>>>({});
  const [pendingVisualProposal, setPendingVisualProposal] = useState<VisualSourcePatchProposal | null>(null);
  const [copySourcePath, setCopySourcePath] = useState<string | null>(null);
  const [timelineOverridePath, setTimelineOverridePath] = useState<string | null>(null);
  const [timelineDiffState, setTimelineDiffState] = useState<{
    filePath: string;
    revision: FileRevisionSummary;
    allRevisions: FileRevisionSummary[];
  } | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [trustRevision, setTrustRevision] = useState(0);
  const [isTrustDialogOpen, setIsTrustDialogOpen] = useState(false);
  const [isShareBadgeModalOpen, setIsShareBadgeModalOpen] = useState(false);
  const trustLevelRef = useRef<ProjectTrustLevel | undefined>(trustLevel);
  trustLevelRef.current = trustLevel;
  const importSourceRef = useRef<ProjectImportSource | undefined>(importSource);
  importSourceRef.current = importSource;

  const evaluateProjectTrust = useCallback(
    (targetProjectId: string, files: ProjectFile[]) => {
      const synced = runtimeTrustRegistry.syncProjectTrust({
        projectId: targetProjectId,
        recordTrustLevel: trustLevelRef.current,
        source: importSourceRef.current?.repoFullName,
        sourceRevision: importSourceRef.current?.commitSha,
        files,
      });
      const currentHash = computeExecutionConfigHash(files);
      return evaluateAutoExecutionPolicy({
        files,
        trustLevel: synced.level,
        userConsented: synced.userConsented,
        expectedSourceRevision: importSourceRef.current?.commitSha,
        consentedSourceRevision: synced.sourceRevision,
        expectedExecutionConfigHash: currentHash,
        consentedExecutionConfigHash: synced.executionConfigHash,
      });
    },
    [],
  );

  const currentTrustPolicy = useMemo(() => {
    void trustRevision;
    return evaluateProjectTrust(effectiveProjectId, project.files);
  }, [effectiveProjectId, project.files, trustRevision, evaluateProjectTrust]);

  // Conflict tracking for active file
  const [, setConflictRevision] = useState(0);
  useEffect(() => {
    return editorConflictService.subscribe(() => {
      setConflictRevision((r) => r + 1);
    });
  }, []);

  const activeConflict = activePath
    ? editorConflictService.getConflict(effectiveProjectId, activePath)
    : undefined;
  const [isDiffMode, setIsDiffMode] = useState(false);
  useEffect(() => {
    setIsDiffMode(false);
  }, [activePath]);

  // Restore dirty status for any durable pending conflicts
  useEffect(() => {
    const conflicts = editorConflictService.listConflicts(effectiveProjectId);
    if (conflicts.length > 0) {
      setDirtyPaths((current) => {
        const next = new Set(current);
        for (const c of conflicts) {
          next.add(c.path);
        }
        return next;
      });
    }
  }, [effectiveProjectId]);

  const onDirtyPathsChangeRef = useRef(onDirtyPathsChange);
  onDirtyPathsChangeRef.current = onDirtyPathsChange;
  useEffect(() => {
    onDirtyPathsChangeRef.current?.(effectiveProjectId, Array.from(dirtyPaths));
  }, [effectiveProjectId, dirtyPaths]);

  // Clear dirtyPaths only for files whose committed snapshot matches current editor content
  useEffect(() => {
    if (!persistSignal || (persistSignal.projectId && persistSignal.projectId !== effectiveProjectId)) return;

    setDirtyPaths((currentDirty) => {
      if (currentDirty.size === 0) return currentDirty;

      const nextDirty = new Set<string>();
      const savedFilesMap = new Map<string, string>();
      for (const f of persistSignal.files || []) {
        savedFilesMap.set(f.path, f.content ?? '');
      }

      for (const dirtyPath of currentDirty) {
        let currentContent: string | undefined;
        if (activePathMirrorRef.current === dirtyPath && editorRef.current) {
          const model = editorRef.current.getModel();
          if (model) currentContent = model.getValue();
        }
        if (currentContent === undefined) {
          const file = projectFilesMirrorRef.current.find((f) => f.path === dirtyPath);
          currentContent = file?.content;
        }

        const savedContent = savedFilesMap.get(dirtyPath);

        // Keep dirty if file was not part of the committed save, or if its current content
        // has newer modifications than the committed snapshot.
        if (savedContent === undefined || currentContent === undefined || savedContent !== currentContent) {
          nextDirty.add(dirtyPath);
        }
      }

      dirtyPathsMirrorRef.current = nextDirty;
      return nextDirty;
    });
  }, [persistSignal, effectiveProjectId]);

  // Modals state
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [runtimeTick, setRuntimeTick] = useState(0);
  const [isRuntimeScanning, setIsRuntimeScanning] = useState(false);
  const [busyRuntimeTargetId, setBusyRuntimeTargetId] = useState<string | null>(null);
  const [runtimePanelError, setRuntimePanelError] = useState<string | null>(null);
  const [activeTerminalSessionId, setActiveTerminalSessionId] = useState<string | null>(null);
  const [isVoiceCommandsOpen, setIsVoiceCommandsOpen] = useState(false);
  const [isSnapshotsOpen, setIsSnapshotsOpen] = useState(false);
  const [isRecoveryModalOpen, setIsRecoveryModalOpen] = useState(false);
  const [dismissedRecoveryKey, setDismissedRecoveryKey] = useState<string | null>(null);
  const [contaminationReport, setContaminationReport] = useState<
    import('../../services/recovery/projectRecoveryService').ContaminationReport | null
  >(null);

  useEffect(() => {
    if (isGuestSession || !effectiveProjectId || effectiveProjectId === 'default-project' || project.files.length === 0) {
      setContaminationReport(null);
      return;
    }
    let cancelled = false;
    void import('../../services/recovery/projectRecoveryService')
      .then(({ detectProjectContamination }) => {
        if (cancelled) return;
        const report = detectProjectContamination({
          projectId: effectiveProjectId,
          projectType: project.projectType,
          entry: project.entry,
          importSource,
          files: project.files,
        });
        setContaminationReport(report);
      })
      .catch(() => {
        if (!cancelled) setContaminationReport(null);
      });
    return () => {
      cancelled = true;
    };
  }, [effectiveProjectId, isGuestSession, project.files, project.projectType, project.entry, importSource]);

  const recoveryBannerKey = contaminationReport?.detected
    ? `${effectiveProjectId}:${contaminationReport.affectedPaths.join(',')}:${contaminationReport.confidence}`
    : null;
  const recoveryBanner =
    contaminationReport?.detected && recoveryBannerKey && dismissedRecoveryKey !== recoveryBannerKey ? (
      <div
        role="region"
        aria-label="Project file recovery notice"
        data-testid="project-recovery-banner"
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-warning/40 bg-warning-subtle px-3 py-1.5 text-xs text-content-primary"
      >
        <div className="flex min-w-0 items-center gap-2">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden />
          <span className="truncate">
            <strong className="font-semibold">Possible starter contamination: </strong>
            {contaminationReport.summary}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setIsRecoveryModalOpen(true)}
            data-testid="project-recovery-banner-review-btn"
            className="rounded-[4px] border border-warning/60 bg-surface-raised px-2.5 py-0.5 text-[11px] font-medium text-content-primary hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            Review &amp; Recover
          </button>
          <button
            type="button"
            onClick={() => setDismissedRecoveryKey(recoveryBannerKey)}
            data-testid="project-recovery-banner-dismiss-btn"
            className="rounded-[4px] border border-stroke-subtle bg-transparent px-2 py-0.5 text-[11px] text-content-secondary hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            Dismiss
          </button>
        </div>
      </div>
    ) : null;
  const [isSnippetManagerOpen, setIsSnippetManagerOpen] = useState(false);
  const isSnippetManagerOpenRef = useRef(false);
  isSnippetManagerOpenRef.current = isSnippetManagerOpen;
  const [isExternalLibraryManagerOpen, setIsExternalLibraryManagerOpen] = useState(false);
  const isExternalLibraryManagerOpenRef = useRef(false);
  isExternalLibraryManagerOpenRef.current = isExternalLibraryManagerOpen;
  const [isStorageLabOpen, setIsStorageLabOpen] = useState(false);
  const isStorageLabOpenRef = useRef(false);
  isStorageLabOpenRef.current = isStorageLabOpen;
  const [storageLabChunkAttempt, setStorageLabChunkAttempt] = useState(0);
  const storageLabFailedUrlRef = useRef<string | null>(null);
  const LazyStorageLabModal = useMemo(
    () =>
      React.lazy(() =>
        loadStorageLabModule(
          storageLabChunkAttempt,
          storageLabFailedUrlRef.current,
          (url) => {
            storageLabFailedUrlRef.current = url;
          },
        ),
      ),
    [storageLabChunkAttempt],
  );
  useEffect(() => {
    const onOpenStorageLab = () => setIsStorageLabOpen(true);
    window.addEventListener('gb-coder:open-storage-lab', onOpenStorageLab);
    return () => window.removeEventListener('gb-coder:open-storage-lab', onOpenStorageLab);
  }, []);
  const [isVisualRegressionOpen, setIsVisualRegressionOpen] = useState(false);
  const isVisualRegressionOpenRef = useRef(false);
  isVisualRegressionOpenRef.current = isVisualRegressionOpen;
  const [visualRegressionChunkAttempt, setVisualRegressionChunkAttempt] = useState(0);
  const visualRegressionFailedUrlRef = useRef<string | null>(null);
  const [previewRevision, setPreviewRevision] = useState(0);
  const LazyVisualRegressionModal = useMemo(
    () =>
      React.lazy(() =>
        loadVisualRegressionModule(
          visualRegressionChunkAttempt,
          visualRegressionFailedUrlRef.current,
          (url) => {
            visualRegressionFailedUrlRef.current = url;
          },
        ),
      ),
    [visualRegressionChunkAttempt],
  );
  useEffect(() => {
    const onOpenVisualRegression = () => setIsVisualRegressionOpen(true);
    window.addEventListener('gb-coder:open-visual-regression', onOpenVisualRegression);
    return () => window.removeEventListener('gb-coder:open-visual-regression', onOpenVisualRegression);
  }, []);
  const [isDebugLabOpen, setIsDebugLabOpen] = useState(false);
  const [debugLabInitialTab, setDebugLabInitialTab] = useState<'timeline' | 'trail' | 'compare' | 'determinism' | 'patch' | 'tests'>('timeline');
  const isDebugLabOpenRef = useRef(false);
  isDebugLabOpenRef.current = isDebugLabOpen;
  const [isDesignLabOpen, setIsDesignLabOpen] = useState(false);
  const [designLabInitialTab, setDesignLabInitialTab] = useState<'i18n' | 'a11y' | 'components' | 'tokens'>('i18n');
  const isDesignLabOpenRef = useRef(false);
  isDesignLabOpenRef.current = isDesignLabOpen;
  const [designLabChunkAttempt, setDesignLabChunkAttempt] = useState(0);
  const designLabFailedUrlRef = useRef<string | null>(null);
  const LazyDesignLabModal = useMemo(
    () =>
      React.lazy(() =>
        loadDesignLabModule(
          designLabChunkAttempt,
          designLabFailedUrlRef.current,
          (url) => {
            designLabFailedUrlRef.current = url;
          },
        ),
      ),
    [designLabChunkAttempt],
  );
  useEffect(() => {
    const onOpenDesignLab = (ev: Event) => {
      const tab = (ev as CustomEvent<{ tab?: typeof designLabInitialTab }>).detail?.tab;
      if (tab) setDesignLabInitialTab(tab);
      setIsDesignLabOpen(true);
    };
    window.addEventListener('gb-coder:open-design-lab', onOpenDesignLab);
    return () => window.removeEventListener('gb-coder:open-design-lab', onOpenDesignLab);
  }, []);
  const [isProjectToolsOpen, setIsProjectToolsOpen] = useState(false);
  const [projectToolsInitialTab, setProjectToolsInitialTab] = useState<'asset' | 'graph' | 'folder' | 'patch' | 'secrets' | 'walkthrough'>('asset');
  const [pendingPastedImageFile, setPendingPastedImageFile] = useState<File | null>(null);
  const isProjectToolsOpenRef = useRef(false);
  isProjectToolsOpenRef.current = isProjectToolsOpen;
  useEffect(() => {
    setPendingPastedImageFile(null);
  }, [effectiveProjectId]);
  const [projectToolsChunkAttempt, setProjectToolsChunkAttempt] = useState(0);
  const projectToolsFailedUrlRef = useRef<string | null>(null);
  const LazyProjectToolsModal = useMemo(
    () =>
      React.lazy(() =>
        loadProjectToolsModule(
          projectToolsChunkAttempt,
          projectToolsFailedUrlRef.current,
          (url) => {
            projectToolsFailedUrlRef.current = url;
          },
        ),
      ),
    [projectToolsChunkAttempt],
  );
  useEffect(() => {
    const onOpenProjectTools = (ev: Event) => {
      const detail = (ev as CustomEvent<{ tab?: typeof projectToolsInitialTab; imageFile?: File }>).detail;
      if (detail?.tab) setProjectToolsInitialTab(detail.tab);
      if (detail?.imageFile) setPendingPastedImageFile(detail.imageFile);
      setIsProjectToolsOpen(true);
    };
    window.addEventListener('gb-coder:open-project-tools', onOpenProjectTools);
    return () => window.removeEventListener('gb-coder:open-project-tools', onOpenProjectTools);
  }, []);
  // Real clipboard image paste detection (#113): only intercepts when clipboard carries an image file.
  useEffect(() => {
    const onPaste = (ev: ClipboardEvent) => {
      if (
        isProjectToolsOpenRef.current ||
        isDesignLabOpenRef.current ||
        isDebugLabOpenRef.current ||
        isDataToolsOpenRef.current ||
        isExportShareOpenRef.current
      ) return;
      const items = Array.from(ev.clipboardData?.items || []);
      const imgItem = items.find((it) => it.kind === 'file' && it.type.startsWith('image/'));
      const imgFile = imgItem?.getAsFile() ?? Array.from(ev.clipboardData?.files || []).find((f) => f.type.startsWith('image/')) ?? null;
      if (!imgFile) return;
      ev.preventDefault();
      setPendingPastedImageFile(imgFile);
      setProjectToolsInitialTab('asset');
      setIsProjectToolsOpen(true);
    };
    window.addEventListener('paste', onPaste, true);
    return () => window.removeEventListener('paste', onPaste, true);
  }, []);
  const [isDataToolsOpen, setIsDataToolsOpen] = useState(false);
  const [dataToolsInitialTab, setDataToolsInitialTab] = useState<'dblab' | 'binary' | 'wasm' | 'schema' | 'apidiff'>('dblab');
  const isDataToolsOpenRef = useRef(false);
  isDataToolsOpenRef.current = isDataToolsOpen;
  const [dataToolsChunkAttempt, setDataToolsChunkAttempt] = useState(0);
  const dataToolsFailedUrlRef = useRef<string | null>(null);
  const LazyDataToolsModal = useMemo(
    () =>
      React.lazy(() =>
        loadDataToolsModule(
          dataToolsChunkAttempt,
          dataToolsFailedUrlRef.current,
          (url) => {
            dataToolsFailedUrlRef.current = url;
          },
        ),
      ),
    [dataToolsChunkAttempt],
  );
  useEffect(() => {
    const onOpenDataTools = (ev: Event) => {
      const tab = (ev as CustomEvent<{ tab?: typeof dataToolsInitialTab }>).detail?.tab;
      if (tab) setDataToolsInitialTab(tab);
      setIsDataToolsOpen(true);
    };
    window.addEventListener('gb-coder:open-data-tools', onOpenDataTools);
    return () => window.removeEventListener('gb-coder:open-data-tools', onOpenDataTools);
  }, []);
  const [isPerfToolsOpen, setIsPerfToolsOpen] = useState(false);
  const [perfToolsInitialTab, setPerfToolsInitialTab] = useState<'output' | 'routes' | 'runtime'>('output');
  const isPerfToolsOpenRef = useRef(false);
  isPerfToolsOpenRef.current = isPerfToolsOpen;
  const [perfToolsChunkAttempt, setPerfToolsChunkAttempt] = useState(0);
  const perfToolsFailedUrlRef = useRef<string | null>(null);
  const LazyPerfToolsModal = useMemo(
    () =>
      React.lazy(() =>
        loadPerfToolsModule(
          perfToolsChunkAttempt,
          perfToolsFailedUrlRef.current,
          (url) => {
            perfToolsFailedUrlRef.current = url;
          },
        ),
      ),
    [perfToolsChunkAttempt],
  );
  useEffect(() => {
    const onOpenPerfTools = (ev: Event) => {
      const tab = (ev as CustomEvent<{ tab?: typeof perfToolsInitialTab }>).detail?.tab;
      if (tab) setPerfToolsInitialTab(tab);
      setIsPerfToolsOpen(true);
    };
    window.addEventListener('gb-coder:open-perf-tools', onOpenPerfTools);
    return () => window.removeEventListener('gb-coder:open-perf-tools', onOpenPerfTools);
  }, []);
  const [isExportShareOpen, setIsExportShareOpen] = useState(false);
  const [exportShareInitialTab, setExportShareInitialTab] = useState<'export' | 'share' | 'screenshot'>('share');
  const isExportShareOpenRef = useRef(false);
  isExportShareOpenRef.current = isExportShareOpen;
  const [exportShareChunkAttempt, setExportShareChunkAttempt] = useState(0);
  const exportShareFailedUrlRef = useRef<string | null>(null);
  const LazyExportShareModal = useMemo(
    () =>
      React.lazy(() =>
        loadExportShareModule(
          exportShareChunkAttempt,
          exportShareFailedUrlRef.current,
          (url) => {
            exportShareFailedUrlRef.current = url;
          },
        ),
      ),
    [exportShareChunkAttempt],
  );
  useEffect(() => {
    const onOpenExportShare = (ev: Event) => {
      const tab = (ev as CustomEvent<{ tab?: typeof exportShareInitialTab }>).detail?.tab;
      if (tab) setExportShareInitialTab(tab);
      setIsExportShareOpen(true);
    };
    window.addEventListener('gb-coder:open-export-share', onOpenExportShare);
    return () => window.removeEventListener('gb-coder:open-export-share', onOpenExportShare);
  }, []);
  // Opt-in post-build Route Asset Budget check (#109 / GB-QA-036): default OFF, deduped per buildId.
  useEffect(() => {
    const onBuildCompleted = (ev: Event) => {
      const detail = (ev as CustomEvent<{ projectId?: string; buildId?: string; status?: 'succeeded' | 'failed' | 'cancelled' }>).detail;
      if (!detail || detail.projectId !== effectiveProjectId || !detail.buildId || detail.status !== 'succeeded') {
        return;
      }
      const filesSnapshot = projectFilesMirrorRef.current;
      void import('../../services/perfTools/perfToolsStore')
        .then(async (m) => {
          await m.hydratePerfToolsState(effectiveProjectId);
          m.runPostBuildRouteBudgetCheck(effectiveProjectId, detail.buildId!, 'succeeded', filesSnapshot);
        })
        .catch(() => {
          // Ignore if perf tools chunk unavailable
        });
    };
    window.addEventListener('gb-coder:build-completed', onBuildCompleted);
    return () => window.removeEventListener('gb-coder:build-completed', onBuildCompleted);
  }, [effectiveProjectId]);
  const savedPreviewCursorRef = useRef<{
    lineNumber: number;
    column: number;
    selection?: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number } | null;
    scrollTop?: number;
    scrollLeft?: number;
  } | null>(null);
  const [staticPreviewReloadNonce, setStaticPreviewReloadNonce] = useState(0);
  const [debugLabChunkAttempt, setDebugLabChunkAttempt] = useState(0);
  const debugLabFailedUrlRef = useRef<string | null>(null);
  const LazyDebugLabModal = useMemo(
    () =>
      React.lazy(() =>
        loadDebugLabModule(
          debugLabChunkAttempt,
          debugLabFailedUrlRef.current,
          (url) => {
            debugLabFailedUrlRef.current = url;
          },
        ),
      ),
    [debugLabChunkAttempt],
  );
  const [previewDeterminismShims, setPreviewDeterminismShims] = useState<Record<string, string>>({});
  useEffect(() => {
    const onDetChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ projectId?: string; shimScript?: string }>).detail;
      if (!detail?.projectId) return;
      setPreviewDeterminismShims((prev) => {
        const next = { ...prev };
        if (detail.shimScript) next[detail.projectId!] = detail.shimScript;
        else delete next[detail.projectId!];
        return next;
      });
    };
    window.addEventListener('gb-coder:determinism-changed', onDetChanged);
    return () => window.removeEventListener('gb-coder:determinism-changed', onDetChanged);
  }, []);

  // Rehydrate persisted determinism shim for the active project on load / switch
  useEffect(() => {
    if (!effectiveProjectId) return;
    let cancelled = false;
    void Promise.all([
      import('../../services/debugLab/debugLabStore'),
      import('../../services/debugLab/deterministicRunner'),
    ])
      .then(async ([storeMod, detMod]) => {
        const st = await storeMod.hydrateDebugLabProject(effectiveProjectId);
        if (cancelled) return;
        const shim = st.determinism.enabled ? detMod.buildDeterminismShimScript(st.determinism) : '';
        setPreviewDeterminismShims((prev) => {
          if (shim) {
            if (prev[effectiveProjectId] === shim) return prev;
            return { ...prev, [effectiveProjectId]: shim };
          }
          if (!(effectiveProjectId in prev)) return prev;
          const next = { ...prev };
          delete next[effectiveProjectId];
          return next;
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [effectiveProjectId]);

  // Mirror runtime errors (and clears) into #51 Error Timeline without circular imports
  useEffect(() => {
    const onRuntimeErr = (ev: Event) => {
      const detail = (ev as CustomEvent<{
        projectId?: string;
        error?: { message: string; phase?: string; code?: string } | null;
      }>).detail;
      if (!detail?.projectId || detail.projectId !== effectiveProjectId) return;
      void import('../../services/debugLab/debugLabStore')
        .then((m) => {
          if (!detail.error) {
            m.resolveErrorsBySource(effectiveProjectId, 'runtime');
          } else {
            m.recordErrorTimelineEvent({
              projectId: effectiveProjectId,
              source: 'runtime',
              runId: detail.error.phase ? `runtime-${detail.error.phase}` : 'runtime',
              severity: 'error',
              message: detail.error.message,
              code: detail.error.code || detail.error.phase,
              origin: 'webcontainer',
            });
          }
        })
        .catch(() => {});
    };
    window.addEventListener('gb-coder:runtime-error', onRuntimeErr);
    return () => window.removeEventListener('gb-coder:runtime-error', onRuntimeErr);
  }, [effectiveProjectId]);

  // Forward verified sandboxed preview errors strictly via consoleBridge contract -> #51 Error Timeline
  const previewErrFloodRef = useRef<{ windowStart: number; count: number }>({ windowStart: 0, count: 0 });
  useEffect(() => {
    const onPreviewMessage = (event: MessageEvent) => {
      const msg = parseBridgeMessage(event, previewIframeRef.current?.contentWindow);
      if (!msg || msg.kind !== 'console') return;
      if (msg.level !== 'error' && msg.level !== 'warn') return;
      const now = Date.now();
      if (now - previewErrFloodRef.current.windowStart > 1000) {
        previewErrFloodRef.current = { windowStart: now, count: 0 };
      }
      if (++previewErrFloodRef.current.count > 100) return;
      const firstText = msg.args
        .map((a) => {
          if (a.kind === 'error') return `${a.name}: ${a.message}`;
          if (a.kind === 'string') return a.value;
          if (a.kind === 'number' || a.kind === 'bigint' || a.kind === 'symbol' || a.kind === 'date' || a.kind === 'regexp') return a.value;
          if (a.kind === 'boolean') return String(a.value);
          if (a.kind === 'null') return 'null';
          if (a.kind === 'undefined') return 'undefined';
          return a.kind;
        })
        .join(' ');
      const topFrame = msg.stack[0];
      const stackText =
        msg.stack.length > 0
          ? msg.stack.map((f) => f.raw || `${f.fn ?? '<anonymous>'} (${f.file}:${f.line}:${f.column})`).join('\n')
          : undefined;
      void import('../../services/debugLab/debugLabStore')
        .then((m) =>
          m.recordErrorTimelineEvent({
            projectId: effectiveProjectId,
            source: 'preview',
            runId: msg.runId,
            severity: msg.level === 'error' ? 'error' : 'warning',
            message: firstText || 'Preview error',
            path: topFrame?.file && !/^about:/i.test(topFrame.file) ? topFrame.file : undefined,
            line: topFrame?.line,
            column: topFrame?.column,
            stack: stackText,
            origin: msg.origin,
            timestamp: msg.timestamp,
          }),
        )
        .catch(() => {});
    };
    window.addEventListener('message', onPreviewMessage);
    return () => window.removeEventListener('message', onPreviewMessage);
  }, [effectiveProjectId]);

  useEffect(() => {
    const onOpenDebugLab = (ev: Event) => {
      const tab = (ev as CustomEvent<{ tab?: typeof debugLabInitialTab }>).detail?.tab;
      if (tab) setDebugLabInitialTab(tab);
      setIsDebugLabOpen(true);
    };
    window.addEventListener('gb-coder:open-debug-lab', onOpenDebugLab);
    return () => window.removeEventListener('gb-coder:open-debug-lab', onOpenDebugLab);
  }, []);
  const [externalLibChunkAttempt, setExternalLibChunkAttempt] = useState(0);
  const externalLibFailedUrlRef = useRef<string | null>(null);
  const LazyExternalLibraryManager = useMemo(
    () =>
      React.lazy(() =>
        loadExternalLibraryManagerModule(
          externalLibChunkAttempt,
          externalLibFailedUrlRef.current,
          (url) => {
            externalLibFailedUrlRef.current = url;
          },
        ),
      ),
    [externalLibChunkAttempt],
  );
  const [pendingSnippetReplace, setPendingSnippetReplace] = useState<{
    originProjectId: string;
    originProjectName: string;
    targetPath: string;
    targetContent: string;
    targetModelUri: string | null;
    snippetName: string;
    existingExists: boolean;
  } | null>(null);
  const snippetReplaceCancelRef = useRef<HTMLButtonElement | null>(null);
  const [snapshotChunkAttempt, setSnapshotChunkAttempt] = useState(0);
  const [timelineChunkAttempt, setTimelineChunkAttempt] = useState(0);
  const [snippetChunkAttempt, setSnippetChunkAttempt] = useState(0);
  const snapshotFailedUrlRef = useRef<string | null>(null);
  const timelineFailedUrlRef = useRef<string | null>(null);
  const snippetFailedUrlRef = useRef<string | null>(null);
  const LazySnippetManagerModal = useMemo(
    () =>
      React.lazy(() =>
        loadSnippetManagerModule(snippetChunkAttempt, snippetFailedUrlRef.current, (url) => {
          snippetFailedUrlRef.current = url;
        }),
      ),
    [snippetChunkAttempt],
  );
  const LazySnapshotManagerModal = useMemo(
    () =>
      React.lazy(() =>
        loadSnapshotManagerModule(snapshotChunkAttempt, snapshotFailedUrlRef.current, (url) => {
          snapshotFailedUrlRef.current = url;
        }),
      ),
    [snapshotChunkAttempt],
  );
  const LazyFileTimelinePanel = useMemo(
    () =>
      React.lazy(() =>
        loadFileTimelineModule(timelineChunkAttempt, timelineFailedUrlRef.current, (url) => {
          timelineFailedUrlRef.current = url;
        }),
      ),
    [timelineChunkAttempt],
  );
  const [isPreviewFullscreen, setIsPreviewFullscreen] = useState(false);

  // Command Palette & Quick Open state
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [commandPaletteMode, setCommandPaletteMode] = useState<CommandPaletteInitialMode>('commands');
  const [actionModalRequest, setActionModalRequest] = useState<WorkbenchModalRequest | null>(null);
  const [columnSelectionEnabled, setColumnSelectionEnabled] = useState(false);
  const [isDocFullscreen, setIsDocFullscreen] = useState(() =>
    typeof document !== 'undefined' ? Boolean(document.fullscreenElement) : false,
  );
  useEffect(() => {
    const onFsChange = () => setIsDocFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const editorRef = useRef<monacoEditor.editor.IStandaloneCodeEditor | null>(null);
  const splitEditorRef = useRef<monacoEditor.editor.IStandaloneCodeEditor | null>(null);
  const lastFocusedEditorRef = useRef<'primary' | 'split'>('primary');
  const monacoRef = useRef<typeof monacoEditor | null>(null);
  const localFileInputRef = useRef<HTMLInputElement>(null);
  const localFolderInputRef = useRef<HTMLInputElement>(null);
  const navHistoryRef = useRef<{
    projectId: string;
    entries: Array<{ path: string; line: number; column: number }>;
    index: number;
  }>({ projectId: '', entries: [], index: -1 });
  const isNavigatingHistoryRef = useRef(false);
  const lastEditLocationRef = useRef<{ path: string; line: number; column: number } | null>(null);
  const [navHistoryRevision, setNavHistoryRevision] = useState(0);
  const [hasLastEdit, setHasLastEdit] = useState(false);
  const problemCursorRef = useRef(-1);
  const pendingEditorRevealRef = useRef<{ projectId: string; path: string; line: number; column: number } | null>(null);
  const pendingNavTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const navigateToLocationRef = useRef<(path: string, line?: number, column?: number) => void>(() => {});
  const splitEditorDisposablesRef = useRef<Array<{ dispose: () => void }>>([]);

  // Subscribe to terminal session manager's stable cachedSummaries snapshot so
  // Terminal menu enabled states stay live without triggering useSyncExternalStore loops.
  const allTerminalSessionsSnapshot = useSyncExternalStore(
    (cb) => terminalSessionManager.subscribe(cb),
    () => terminalSessionManager.listSessions(),
    () => terminalSessionManager.listSessions(),
  );
  const terminalSessionsSnapshot = useMemo(
    () => allTerminalSessionsSnapshot.filter((s) => s.projectId === effectiveProjectId),
    [allTerminalSessionsSnapshot, effectiveProjectId],
  );

  const getActiveMonacoEditor = useCallback((): monacoEditor.editor.IStandaloneCodeEditor | null => {
    if (splitEditorRef.current?.hasWidgetFocus?.()) {
      return splitEditorRef.current;
    }
    if (editorRef.current?.hasWidgetFocus?.()) {
      return editorRef.current;
    }
    if (lastFocusedEditorRef.current === 'split' && splitEditorRef.current) {
      return splitEditorRef.current;
    }
    return editorRef.current ?? splitEditorRef.current;
  }, []);

  useEffect(() => {
    if (navHistoryRef.current.projectId !== effectiveProjectId) {
      navHistoryRef.current = { projectId: effectiveProjectId, entries: [], index: -1 };
      lastEditLocationRef.current = null;
      setHasLastEdit(false);
      setNavHistoryRevision((r) => r + 1);
      problemCursorRef.current = -1;
      pendingEditorRevealRef.current = null;
      if (pendingNavTimerRef.current) {
        clearTimeout(pendingNavTimerRef.current);
        pendingNavTimerRef.current = null;
      }
    }
  }, [effectiveProjectId]);

  const diagnostics = useSyncExternalStore(
    (cb) => diagnosticsService.subscribe(cb),
    () => diagnosticsService.getState(),
    () => diagnosticsService.getState(),
  );

  const codeAssistState = useSyncExternalStore(
    (cb) => codeAssistService.subscribe(cb),
    () => codeAssistService.getState(),
    () => codeAssistService.getState(),
  );

  const captureSyncTarget = useCallback((projectIdOverride?: string) => {
    const pid = projectIdOverride || effectiveProjectIdRef.current;
    const gen = workspaceSessionRegistry.getGeneration(pid);
    const scope = webcontainerService.getFileSyncScope();
    const scopeVersion = scope.projectId === pid ? scope.scopeVersion : undefined;
    return { pid, gen, scopeVersion };
  }, []);

  const isSyncTargetCurrent = useCallback((target: { pid: string; gen: number }) => {
    return (
      Boolean(target.pid) &&
      effectiveProjectIdRef.current === target.pid &&
      workspaceSessionRegistry.isCurrentGeneration(target.pid, target.gen)
    );
  }, []);

  const syncScopedFile = useCallback(
    (
      path: string,
      content: string,
      target: { pid: string; gen: number; scopeVersion?: number },
    ) => {
      if (!isSyncTargetCurrent(target)) return;
      void webcontainerService.syncFile(path, content, target.pid, target.scopeVersion);
    },
    [isSyncTargetCurrent],
  );

  const handleApplyCodeAssistFiles = useCallback(
    (files: Array<{ path: string; content: string }>) => {
      const target = captureSyncTarget();
      const snapshotFiles = projectFilesMirrorRef.current;
      void (async () => {
        try {
          const { checkpointStore, loadCheckpointSettings } = await import(
            '../../services/checkpoints/checkpointStore'
          );
          const cpSettings = loadCheckpointSettings();
          if (!isGuestSession && cpSettings.autoEnabled && target.pid) {
            await checkpointStore.createCheckpoint({
              projectId: target.pid,
              name: `Before AI edit (${files.length} file${files.length === 1 ? '' : 's'})`,
              trigger: 'auto:ai-edit',
              skipIfUnchanged: true,
              files: snapshotFiles.map((f) => ({
                path: f.path,
                content: f.content,
                encoding: f.encoding === 'base64' ? 'base64' : 'utf-8',
                language: f.language,
              })),
            });
          }
        } catch {
          // Non-blocking safety checkpoint best-effort
        }
      })();
      if (!isSyncTargetCurrent(target)) return;
      for (const file of files) {
        if (projectFilesMirrorRef.current.some((f) => f.path === file.path)) {
          onChangeFile(file.path, file.content, target.pid);
        } else {
          onCreateFile?.(file.path, file.content);
        }
        syncScopedFile(file.path, file.content, target);
      }
      if (files.length > 0 && !isGuestSession) {
        const fileMap = new Map(projectFilesMirrorRef.current.map((f) => [f.path, f]));
        for (const f of files) {
          const prev = fileMap.get(f.path);
          fileMap.set(
            f.path,
            prev
              ? { ...prev, content: f.content }
              : { path: f.path, content: f.content, language: monacoLanguageForPath(f.path) as ProjectFile['language'] },
          );
        }
        const nextList = Array.from(fileMap.values());
        projectFilesMirrorRef.current = nextList;
        dependencySyncCoordinator.notifyFilesChanged({
          projectId: target.pid,
          changedPaths: files.map((f) => f.path),
          files: nextList,
          origin: 'ai-patch',
        });
      }
      toast.success(`${files.length} file(s) updated in workspace`);
    },
    [onChangeFile, onCreateFile, isGuestSession, captureSyncTarget, isSyncTargetCurrent, syncScopedFile],
  );

  // Sync restored files from the Project Time Machine (updates, creations, and deletions).
  const handleApplyRestoredFiles = useCallback(
    async (
      nextFiles: ProjectFile[],
      meta: {
        projectId: string;
        preRestoreCheckpointId?: string;
        previewBaseline?: Map<string, string>;
      },
    ) => {
      const target = captureSyncTarget(meta.projectId || effectiveProjectIdRef.current);
      if (!isSyncTargetCurrent(target)) {
        throw new Error('Active project changed before checkpoint restore completed.');
      }
      if (target.pid && target.pid !== 'default-project') {
        const previousSnapshot =
          meta.previewBaseline ??
          (lastSavedSnapshotRef.current.projectId === target.pid
            ? lastSavedSnapshotRef.current.snapshot
            : null);
        const saveRes = await saveProjectFiles(target.pid, nextFiles, previousSnapshot);
        if (!saveRes.persisted) {
          if (saveRes.conflicts && saveRes.conflicts.length > 0) {
            throw new Error(
              `Checkpoint restore blocked: ${saveRes.conflicts.join(', ')} changed in another tab. Reload to compare before restoring.`,
            );
          }
          if (saveRes.projectMissing) {
            throw new Error('Checkpoint restore blocked: this project was deleted in another tab.');
          }
          throw new Error('Failed to persist restored project files to IndexedDB.');
        }
        if (lastSavedSnapshotRef.current.projectId === target.pid) {
          lastSavedSnapshotRef.current = { projectId: target.pid, snapshot: saveRes.snapshot };
        }
      }

      if (!isSyncTargetCurrent(target)) return;

      const currentList = projectFilesMirrorRef.current;
      const currentMap = new Map(currentList.map((f) => [f.path, f]));
      const nextPaths = new Set(nextFiles.map((f) => f.path));

      for (const nf of nextFiles) {
        const existing = currentMap.get(nf.path);
        if (existing) {
          if (existing.content !== nf.content) {
            onChangeFile(nf.path, nf.content, target.pid);
          }
        } else {
          onCreateFile?.(nf.path, nf.content);
          onChangeFile(nf.path, nf.content, target.pid);
        }
        syncScopedFile(nf.path, nf.content, target);
      }

      const removedPaths: string[] = [];
      for (const cur of currentList) {
        if (!nextPaths.has(cur.path)) {
          removedPaths.push(cur.path);
          onDeleteFile?.(cur.path);
        }
      }

      dirtyPathsMirrorRef.current = new Set();
      setDirtyPaths(new Set());
      if (!isGuestSession) {
        const changedRestorePaths = [
          ...nextFiles
            .filter((nf) => {
              const prev = currentMap.get(nf.path);
              return !prev || prev.content !== nf.content;
            })
            .map((nf) => nf.path),
          ...removedPaths,
        ];
        if (changedRestorePaths.length > 0) {
          projectFilesMirrorRef.current = nextFiles;
          dependencySyncCoordinator.notifyFilesChanged({
            projectId: target.pid,
            changedPaths: changedRestorePaths,
            files: nextFiles,
            origin: 'checkpoint',
          });
        }
      }
      if (removedPaths.length > 0) {
        const removedSet = new Set(removedPaths);
        setOpenPaths((prev) => prev.filter((p) => !removedSet.has(p)));
        setSplitOpenPaths((prev) => prev.filter((p) => !removedSet.has(p)));
        setActivePath((prev) => (prev && removedSet.has(prev) ? (nextFiles[0]?.path ?? null) : prev));
        setSplitActivePath((prev) => (prev && removedSet.has(prev) ? null : prev));
      }
    },
    [isGuestSession, onChangeFile, onCreateFile, onDeleteFile, captureSyncTarget, isSyncTargetCurrent, syncScopedFile],
  );

  // Opt-in interval auto-checkpointing (disabled by default in Settings > Project Checkpoints > Advanced).
  useEffect(() => {
    if (isGuestSession || !effectiveProjectId) return;
    let cancelled = false;
    let timerId: number | null = null;

    void import('../../services/checkpoints/checkpointStore').then(
      ({ checkpointStore, loadCheckpointSettings }) => {
        if (cancelled) return;
        const cfg = loadCheckpointSettings();
        if (!cfg.autoEnabled) return;
        const intervalMs = Math.max(60_000, cfg.autoIntervalMinutes * 60_000);
        timerId = window.setInterval(() => {
          const latest = loadCheckpointSettings();
          if (!latest.autoEnabled) return;
          void checkpointStore
            .createCheckpoint({
              projectId: effectiveProjectId,
              name: `Auto checkpoint ${new Date().toLocaleTimeString()}`,
              trigger: 'auto:interval',
              skipIfUnchanged: true,
              files: projectFilesMirrorRef.current.map((f) => ({
                path: f.path,
                content: f.content,
                encoding: f.encoding === 'base64' ? 'base64' : 'utf-8',
                language: f.language,
              })),
            })
            .then(() => checkpointStore.applyRetentionCleanup(effectiveProjectId, latest))
            .catch(() => {
              // Best-effort background checkpoint; avoid interrupting editing flow.
            });
        }, intervalMs);
      },
    );

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearInterval(timerId);
    };
  }, [effectiveProjectId, isGuestSession]);

  // Single-file restore from File Timeline (#148): updates ONLY the target file,
  // persists through projectDatabase, verifies readback, syncs WebContainer,
  // and preserves every unrelated file, dirty buffer, and open tab.
  const handleApplyVisualPatch = useCallback(
    async (proposal: VisualSourcePatchProposal): Promise<{ ok: boolean; error?: string }> => {
      const targetScope = captureSyncTarget(proposal.projectId);
      if (!isSyncTargetCurrent(targetScope)) {
        return { ok: false, error: 'Active project changed since this patch was generated.' };
      }
      const currentList = projectFilesMirrorRef.current;
      const target = currentList.find((f) => f.path === proposal.filePath);
      if (!target) {
        return { ok: false, error: `File "${proposal.filePath}" no longer exists.` };
      }
      if (computeContentHash(target.content) !== proposal.expectedFileHash) {
        return { ok: false, error: 'Target file changed since diff was generated. Refresh preview and re-inspect.' };
      }

      // Mandatory recoverable pre-edit checkpoint before writing source.
      try {
        const { checkpointStore } = await import('../../services/checkpoints/checkpointStore');
        await checkpointStore.createCheckpoint({
          projectId: targetScope.pid,
          name: `Before visual edit (${proposal.filePath})`,
          trigger: 'auto:visual-edit',
          skipIfUnchanged: false,
          files: currentList.map((f) => ({
            path: f.path,
            content: f.content,
            language: f.language,
          })),
        });
      } catch (err) {
        return {
          ok: false,
          error: `Pre-edit checkpoint failed; write blocked for safety. ${err instanceof Error ? err.message : String(err)}`,
        };
      }

      if (!isSyncTargetCurrent(targetScope)) {
        return { ok: false, error: 'Active project changed while creating checkpoint.' };
      }

      // Persist ONLY the target file against current IndexedDB state so unrelated dirty buffers stay untouched.
      if (targetScope.pid && targetScope.pid !== 'default-project') {
        const persistedBefore = await readProjectFiles(targetScope.pid);
        if (!isSyncTargetCurrent(targetScope)) {
          return { ok: false, error: 'Active project changed while reading stored files.' };
        }
        const existedInDb = persistedBefore.some((f) => f.path === proposal.filePath);
        const updatedFile: ProjectFile = {
          ...target,
          content: proposal.proposedContent,
        };
        const nextDbFiles = existedInDb
          ? persistedBefore.map((f) => (f.path === proposal.filePath ? updatedFile : f))
          : [...persistedBefore, updatedFile];
        const baselineSnapshot = snapshotOf(persistedBefore);
        // Anchor conflict detection for the target path to the preview baseline rather
        // than the fresh read so concurrent edits from another tab are never overwritten.
        baselineSnapshot.set(proposal.filePath, target.content);
        const saveRes = await saveProjectFiles(
          targetScope.pid,
          nextDbFiles,
          baselineSnapshot,
        );
        if (!saveRes.persisted) {
          if (saveRes.conflicts && saveRes.conflicts.length > 0) {
            return {
              ok: false,
              error: `Visual edit blocked: ${saveRes.conflicts.join(', ')} changed in another tab.`,
            };
          }
          if (saveRes.projectMissing) {
            return { ok: false, error: 'Visual edit blocked: project was deleted in another tab.' };
          }
          return { ok: false, error: 'Failed to persist visual edit to IndexedDB.' };
        }
        if (lastSavedSnapshotRef.current.projectId === targetScope.pid) {
          const nextSnap = new Map(lastSavedSnapshotRef.current.snapshot ?? []);
          nextSnap.set(proposal.filePath, proposal.proposedContent);
          lastSavedSnapshotRef.current = { projectId: targetScope.pid, snapshot: nextSnap };
        }
        const verified = await readProjectFiles(targetScope.pid);
        const matched = verified.find((f) => f.path === proposal.filePath);
        if (!matched || matched.content !== proposal.proposedContent) {
          return { ok: false, error: 'Persisted file readback mismatch after visual edit.' };
        }
      }

      if (!isSyncTargetCurrent(targetScope)) {
        return { ok: false, error: 'Active project changed after visual edit saved.' };
      }

      onChangeFile(proposal.filePath, proposal.proposedContent, targetScope.pid);
      syncScopedFile(proposal.filePath, proposal.proposedContent, targetScope);
      if (dirtyPathsMirrorRef.current.has(proposal.filePath)) {
        const nextDirty = new Set(dirtyPathsMirrorRef.current);
        nextDirty.delete(proposal.filePath);
        dirtyPathsMirrorRef.current = nextDirty;
        setDirtyPaths(nextDirty);
      }
      setStagedVisualStyles({});
      setSelectedVisualElement(null);
      setPendingVisualProposal(null);
      toast.success(`Applied visual edit to ${proposal.filePath} (checkpoint saved).`);
      return { ok: true };
    },
    [onChangeFile, captureSyncTarget, isSyncTargetCurrent, syncScopedFile],
  );

  const handleApplySingleFileRestore = useCallback(
    async (
      restoredFile: ProjectFile,
      meta: {
        projectId: string;
        path: string;
        recreated: boolean;
        preRestoreCheckpointId?: string;
        expectedExisted?: boolean;
        expectedCurrentContent?: string;
      },
    ) => {
      const targetScope = captureSyncTarget(meta.projectId || effectiveProjectIdRef.current);
      if (!isSyncTargetCurrent(targetScope)) {
        throw new Error('Active project changed before file restore completed.');
      }
      const currentList = projectFilesMirrorRef.current;
      const targetExists = currentList.some((f) => f.path === restoredFile.path);

      // Persist ONLY the restored file against current IndexedDB records so unrelated
      // unsaved buffers remain untouched both in memory and in persisted storage, while
      // anchoring conflict detection for the target path to the user's preview baseline.
      if (targetScope.pid && targetScope.pid !== 'default-project') {
        const persistedBefore = await readProjectFiles(targetScope.pid);
        if (!isSyncTargetCurrent(targetScope)) return;
        const existedInDb = persistedBefore.some((f) => f.path === restoredFile.path);
        const nextDbFiles = existedInDb
          ? persistedBefore.map((f) => (f.path === restoredFile.path ? restoredFile : f))
          : [...persistedBefore, restoredFile];
        const baselineSnapshot = snapshotOf(persistedBefore);
        if (meta.expectedExisted === true && meta.expectedCurrentContent !== undefined) {
          baselineSnapshot.set(restoredFile.path, meta.expectedCurrentContent);
        } else if (meta.expectedExisted === false) {
          baselineSnapshot.delete(restoredFile.path);
        }
        const saveRes = await saveProjectFiles(
          targetScope.pid,
          nextDbFiles,
          baselineSnapshot,
        );
        if (!saveRes.persisted) {
          if (saveRes.conflicts && saveRes.conflicts.length > 0) {
            throw new Error(
              `File restore blocked: ${saveRes.conflicts.join(', ')} changed in another tab. Reload to compare first.`,
            );
          }
          if (saveRes.projectMissing) {
            throw new Error('File restore blocked: this project was deleted in another tab.');
          }
          throw new Error('Failed to persist restored file to IndexedDB.');
        }
        if (lastSavedSnapshotRef.current.projectId === targetScope.pid) {
          const nextSnap = new Map(lastSavedSnapshotRef.current.snapshot ?? []);
          nextSnap.set(restoredFile.path, restoredFile.content);
          lastSavedSnapshotRef.current = { projectId: targetScope.pid, snapshot: nextSnap };
        }
        const verified = await readProjectFiles(targetScope.pid);
        const matched = verified.find((f) => f.path === restoredFile.path);
        if (!matched || matched.content !== restoredFile.content) {
          throw new Error('Restored file verification mismatch after persistence.');
        }
      }

      if (!isSyncTargetCurrent(targetScope)) return;

      if (targetExists) {
        onChangeFile(restoredFile.path, restoredFile.content, targetScope.pid);
      } else {
        onCreateFile?.(restoredFile.path, restoredFile.content);
        onChangeFile(restoredFile.path, restoredFile.content, targetScope.pid);
      }
      syncScopedFile(restoredFile.path, restoredFile.content, targetScope);

      // Clear dirty flag ONLY for the restored file; keep all other dirty buffers intact.
      if (dirtyPathsMirrorRef.current.has(restoredFile.path)) {
        const nextDirty = new Set(dirtyPathsMirrorRef.current);
        nextDirty.delete(restoredFile.path);
        dirtyPathsMirrorRef.current = nextDirty;
        setDirtyPaths(nextDirty);
      }

      if (meta.recreated) {
        setOpenPaths((prev) =>
          prev.includes(restoredFile.path) ? prev : [...prev, restoredFile.path],
        );
        setActivePath(restoredFile.path);
      }
    },
    [onChangeFile, onCreateFile, captureSyncTarget, isSyncTargetCurrent, syncScopedFile],
  );

  // Selective persistence for AST Syntax Rewrite (#107): writes ONLY modified files
  // against current IndexedDB records so unrelated unsaved buffers stay intact.
  const handleApplySyntaxRewriteUpdates = useCallback(
    async (
      updates: Array<{ path: string; content: string }>,
      meta: { projectId: string; preRewriteCheckpointId: string },
    ) => {
      const targetScope = captureSyncTarget(meta?.projectId || effectiveProjectIdRef.current);
      // Reject stale syntax rewrite results if the user switched projects mid-operation.
      if (!isSyncTargetCurrent(targetScope)) {
        toast('Ignored stale syntax rewrite result from a previously active project.');
        return;
      }

      if (targetScope.pid && targetScope.pid !== 'default-project') {
        const persistedBefore = await readProjectFiles(targetScope.pid);
        if (!isSyncTargetCurrent(targetScope)) {
          return;
        }
        const updateMap = new Map(updates.map((u) => [u.path, u.content]));
        const nextDbFiles = persistedBefore.map((f) =>
          updateMap.has(f.path) ? { ...f, content: updateMap.get(f.path)! } : f,
        );
        const saveRes = await saveProjectFiles(
          targetScope.pid,
          nextDbFiles,
          snapshotOf(persistedBefore),
        );
        if (!saveRes.persisted) {
          if (saveRes.conflicts && saveRes.conflicts.length > 0) {
            throw new Error(
              `Syntax rewrite blocked: ${saveRes.conflicts.join(', ')} changed in another tab. Reload before retrying.`,
            );
          }
          if (saveRes.projectMissing) {
            throw new Error('Syntax rewrite blocked: this project was deleted in another tab.');
          }
          throw new Error('Failed to persist syntax rewrite changes to IndexedDB.');
        }
        if (lastSavedSnapshotRef.current.projectId === targetScope.pid) {
          lastSavedSnapshotRef.current = { projectId: targetScope.pid, snapshot: saveRes.snapshot };
        }
        const verified = await readProjectFiles(targetScope.pid);
        for (const u of updates) {
          const matched = verified.find((f) => f.path === u.path);
          if (!matched || matched.content !== u.content) {
            throw new Error(`Persistence verification mismatch for "${u.path}".`);
          }
        }
        if (!isSyncTargetCurrent(targetScope)) {
          return;
        }
      }

      const rewrittenSet = new Set<string>();
      for (const u of updates) {
        onChangeFile(u.path, u.content, targetScope.pid);
        syncScopedFile(u.path, u.content, targetScope);
        rewrittenSet.add(u.path);
      }

      if (rewrittenSet.size > 0) {
        const nextDirty = new Set(dirtyPathsMirrorRef.current);
        let changed = false;
        for (const p of rewrittenSet) {
          if (nextDirty.delete(p)) changed = true;
        }
        if (changed) {
          dirtyPathsMirrorRef.current = nextDirty;
          setDirtyPaths(nextDirty);
        }
      }
    },
    [onChangeFile, captureSyncTarget, isSyncTargetCurrent, syncScopedFile],
  );

  const handleOpenTimelineForPath = useCallback((filePath?: string | null) => {
    setTimelineOverridePath(filePath ?? null);
    setIsTimelineOpen(true);
    setWorkbenchLayout((prev) => ({
      ...prev,
      primarySidebar: { ...prev.primarySidebar, visible: true, activeViewId: 'explorer' },
    }));
  }, []);

  // Automatically follow the active file whenever the user switches editor tabs.
  useEffect(() => {
    setTimelineOverridePath(null);
  }, [activePath, effectiveProjectId]);

  // Never allow a late modal/diff import from one project to appear over another.
  useEffect(() => {
    setIsSnapshotsOpen(false);
    setIsSnippetManagerOpen(false);
    setIsExternalLibraryManagerOpen(false);
    setPendingSnippetReplace(null);
    setTimelineDiffState(null);
  }, [effectiveProjectId]);

  useEffect(() => {
    if (!pendingSnippetReplace) return;
    snippetReplaceCancelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setPendingSnippetReplace(null);
        editorRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingSnippetReplace]);

  const confirmPendingSnippetReplace = useCallback(() => {
    const pending = pendingSnippetReplace;
    if (!pending) return;
    const editor = editorRef.current;
    const model = editor?.getModel() ?? null;
    const isActiveTarget = activePathMirrorRef.current === pending.targetPath;
    const validation = validateSnippetMutationScope(
      {
        originProjectId: pending.originProjectId,
        targetPath: pending.targetPath,
        modelUri: isActiveTarget ? pending.targetModelUri : null,
      },
      {
        activeProjectId: effectiveProjectIdRef.current,
        activePath: activePathMirrorRef.current,
        modelUri: isActiveTarget ? (model?.uri?.toString() ?? null) : null,
        isModelDisposed: isActiveTarget && model ? model.isDisposed() : false,
      },
    );
    if (!validation.allowed) {
      setPendingSnippetReplace(null);
      toast.error(validation.message || 'Snippet replacement cancelled because target context changed.');
      return;
    }
    const existing = projectFilesMirrorRef.current.find((f) => f.path === pending.targetPath);
    if (editor && model && !model.isDisposed() && isActiveTarget) {
      editor.executeEdits('snippet-replace', [
        { range: model.getFullModelRange(), text: pending.targetContent, forceMoveMarkers: true },
      ]);
      editor.pushUndoStop();
      onChangeFile(pending.targetPath, model.getValue());
      editor.focus();
    } else if (existing) {
      onChangeFile(pending.targetPath, pending.targetContent);
    } else {
      onCreateFile?.(pending.targetPath, pending.targetContent);
    }
    setPendingSnippetReplace(null);
    toast.success(`Replaced "${pending.targetPath}" with snippet "${pending.snippetName}".`);
  }, [pendingSnippetReplace, onChangeFile, onCreateFile]);

  const handleRestoreSnapshot = useCallback(
    (snapshot: Snapshot) => {
      const target = captureSyncTarget();
      const snapFiles = snapshot.projectState?.project?.files;
      if (snapFiles && snapFiles.length > 0 && isSyncTargetCurrent(target)) {
        const currentFiles = projectFilesMirrorRef.current;
        for (const sf of snapFiles) {
          if (currentFiles.some((f) => f.path === sf.path)) {
            onChangeFile(sf.path, sf.content, target.pid);
          } else {
            onCreateFile?.(sf.path, sf.content);
          }
          syncScopedFile(sf.path, sf.content, target);
        }
        toast.success(`Restored snapshot: ${snapshot.name}`);
      }
    },
    [onChangeFile, onCreateFile, captureSyncTarget, isSyncTargetCurrent, syncScopedFile],
  );

  const handleGitFilesChanged = useCallback(
    (newFiles: ProjectFile[]) => {
      const target = captureSyncTarget();
      if (!isSyncTargetCurrent(target)) return;
      const currentFiles = projectFilesMirrorRef.current;
      for (const file of newFiles) {
        if (currentFiles.some((f) => f.path === file.path)) {
          onChangeFile(file.path, file.content, target.pid);
        } else {
          onCreateFile?.(file.path, file.content);
          onChangeFile(file.path, file.content, target.pid);
        }
        syncScopedFile(file.path, file.content, target);
        if (dirtyPathsMirrorRef.current.has(file.path)) {
          const next = new Set(dirtyPathsMirrorRef.current);
          next.delete(file.path);
          dirtyPathsMirrorRef.current = next;
          setDirtyPaths(next);
        }
      }
      for (const existing of currentFiles) {
        if (!newFiles.some((f) => f.path === existing.path)) {
          onDeleteFile?.(existing.path);
        }
      }
    },
    [onChangeFile, onCreateFile, onDeleteFile, captureSyncTarget, isSyncTargetCurrent, syncScopedFile],
  );

  const handleFlushEditor = useCallback(async () => {
    const target = captureSyncTarget();
    const curPath = activePathMirrorRef.current;
    if (curPath && editorRef.current && isSyncTargetCurrent(target)) {
      const currentModel = editorRef.current.getModel();
      if (currentModel && !currentModel.isDisposed()) {
        const modelUriStr = currentModel.uri?.toString?.() ?? currentModel.uri?.path ?? '';
        const parsed = parseProjectModelUriPath(modelUriStr);
        if (
          isModelOwnedByProject(modelUriStr, target.pid) &&
          parsed &&
          normalizeModelRelativePath(parsed.path) === normalizeModelRelativePath(curPath)
        ) {
          const currentText = currentModel.getValue();
          onChangeFile(curPath, currentText, target.pid);
          syncScopedFile(curPath, currentText, target);
          if (dirtyPathsMirrorRef.current.has(curPath)) {
            const next = new Set(dirtyPathsMirrorRef.current);
            next.delete(curPath);
            dirtyPathsMirrorRef.current = next;
            setDirtyPaths(next);
          }
        }
      }
    }
    try {
      await Promise.race([
        webcontainerService.flushFileSync(),
        new Promise((resolve) => setTimeout(resolve, 800)),
      ]);
    } catch {
      // Non-blocking flush
    }
  }, [onChangeFile, captureSyncTarget, isSyncTargetCurrent, syncScopedFile]);

  const openTerminal = useCallback(() => {
    setWorkbenchLayout((prev) => ({
      ...prev,
      bottomPanel: {
        ...prev.bottomPanel,
        visible: true,
        activeViewId: 'terminal',
      },
    }));
  }, []);

  /**
   * Flushes pending WebContainer writes and persists current workspace files
   * to IndexedDB before reporting save completion.
   */
  const persistWorkspaceNow = useCallback(async () => {
    const curPath = activePathMirrorRef.current;
    if (curPath && editorConflictService.hasConflict(effectiveProjectId, curPath)) {
      toast.error(
        'Cannot save: file has an unresolved external conflict. Please resolve the conflict first.',
        { duration: 4000 },
      );
      return false;
    }

    if (isGuestSession) {
      const activeModel = curPath ? editorRef.current?.getModel() : null;
      let filesToSave = projectFilesMirrorRef.current;
      if (curPath && activeModel && !activeModel.isDisposed()) {
        const modelUriStr = activeModel.uri?.toString?.() ?? activeModel.uri?.path ?? '';
        const parsed = parseProjectModelUriPath(modelUriStr);
        if (
          isModelOwnedByProject(modelUriStr, effectiveProjectId) &&
          parsed &&
          normalizeModelRelativePath(parsed.path) === normalizeModelRelativePath(curPath)
        ) {
          const liveText = activeModel.getValue();
          const existing = filesToSave.find((f) => f.path === curPath);
          if (existing && existing.content !== liveText) {
            filesToSave = filesToSave.map((f) =>
              f.path === curPath ? { ...f, content: liveText } : f,
            );
            projectFilesMirrorRef.current = filesToSave;
            onChangeFileRef.current(curPath, liveText);
          }
        }
      }
      const guestRes = onGuestSaveSnapshot?.(filesToSave) ?? { ok: true, savedAt: Date.now(), fileCount: filesToSave.length };
      if (!guestRes.ok) {
        toast.error('Failed to save inside temporary guest session.');
        return false;
      }
      dirtyPathsMirrorRef.current = new Set();
      setDirtyPaths(dirtyPathsMirrorRef.current);
      toast.success(curPath ? `Saved ${curPath} in temporary guest session (in-memory only)` : 'Saved inside temporary guest session');
      return true;
    }

    await webcontainerService.flushFileSync();

    const targetProjectId = effectiveProjectId;
    const capturedGeneration = workspaceSessionRegistry.getGeneration(targetProjectId);
    let filesToSave = projectFilesMirrorRef.current;

    // Fold the live verified active Monaco model into filesToSave before persisting so an
    // immediate Ctrl+S right after typing never writes stale pre-render React state.
    const activeModel = curPath ? editorRef.current?.getModel() : null;
    if (curPath && activeModel && !activeModel.isDisposed()) {
      const modelUriStr = activeModel.uri?.toString?.() ?? activeModel.uri?.path ?? '';
      const parsed = parseProjectModelUriPath(modelUriStr);
      if (
        isModelOwnedByProject(modelUriStr, targetProjectId) &&
        parsed &&
        normalizeModelRelativePath(parsed.path) === normalizeModelRelativePath(curPath)
      ) {
        const liveText = activeModel.getValue();
        const existing = filesToSave.find((f) => f.path === curPath);
        if (existing && existing.content !== liveText) {
          filesToSave = filesToSave.map((f) =>
            f.path === curPath ? { ...f, content: liveText } : f,
          );
          projectFilesMirrorRef.current = filesToSave;
          onChangeFileRef.current(curPath, liveText);
        }
      }
    }

    if (!targetProjectId || filesToSave.length === 0) {
      toast('No active project files to save.');
      return false;
    }

    const previousSnapshot =
      lastSavedSnapshotRef.current.projectId === targetProjectId
        ? lastSavedSnapshotRef.current.snapshot
        : null;
    const res = await saveProjectFiles(targetProjectId, filesToSave, previousSnapshot);
    if (!res.persisted) {
      if (res.conflicts && res.conflicts.length > 0) {
        toast.error(
          `Save conflict: ${res.conflicts.join(', ')} changed in another tab. Your local edits remain unsaved; reload to compare before overwriting.`,
        );
      } else if (res.projectMissing) {
        toast.error(
          'Save blocked: this project was deleted in another tab. Export a backup before reloading.',
        );
      } else {
        toast.error('Failed to persist workspace changes to local storage.');
      }
      return false;
    }
    if (lastSavedSnapshotRef.current.projectId === targetProjectId) {
      lastSavedSnapshotRef.current = { projectId: targetProjectId, snapshot: res.snapshot };
    }

    // Do not clear dirty state if the user closed/reopened this project mid-save.
    if (!workspaceSessionRegistry.isCurrentGeneration(targetProjectId, capturedGeneration)) {
      return true;
    }

    const prevDirtyPaths = Array.from(dirtyPathsMirrorRef.current);
    dirtyPathsMirrorRef.current = new Set();
    setDirtyPaths(dirtyPathsMirrorRef.current);
    if (prevDirtyPaths.length > 0 && !isGuestSession) {
      dependencySyncCoordinator.notifyFilesChanged({
        projectId: targetProjectId,
        changedPaths: prevDirtyPaths,
        files: filesToSave,
        origin: 'monaco-save',
      });
    } else if (curPath && !isGuestSession) {
      dependencySyncCoordinator.notifyFilesChanged({
        projectId: targetProjectId,
        changedPaths: [curPath],
        files: filesToSave,
        origin: 'monaco-save',
      });
    }
    toast.success(curPath ? `Saved ${curPath}` : 'Workspace saved');
    if (typeof window !== 'undefined') {
      (window as unknown as Record<string, unknown>).__GBCODER_LAST_PERSIST__ = {
        seq: Date.now(),
        projectId: targetProjectId,
        at: Date.now(),
      };
      window.dispatchEvent(
        new CustomEvent('gb-coder:autosave-complete', {
          detail: { projectId: targetProjectId, timestamp: Date.now() },
        }),
      );
    }
    return true;
  }, [effectiveProjectId, isGuestSession, onGuestSaveSnapshot]);

  /**
   * Stale-chunk recovery guard.
   *
   * Recovery reloads the tab onto fresh HTML, which discards anything still only
   * in memory. Before that reload is allowed, the live editor buffer is flushed
   * into the file set and persisted to IndexedDB. If persistence fails, the guard
   * refuses the reload so a stale chunk can never cost the user unsaved work —
   * the user is told to save and reload manually instead.
   */
  useEffect(() => {
    if (isGuestSession) return;
    return registerRecoveryGuard(async () => {
      const dirty = dirtyPathsMirrorRef.current;
      const active = activePathMirrorRef.current;
      const model = active ? editorRef.current?.getModel() : null;
      const liveText = model ? model.getValue() : undefined;

      const hasUnsavedBuffer =
        dirty.size > 0 ||
        (active !== undefined &&
          active !== null &&
          liveText !== undefined &&
          projectFilesMirrorRef.current.find((f) => f.path === active)?.content !== liveText);

      if (!hasUnsavedBuffer) return { ok: true };

      // Fold the live Monaco buffer into the file set before persisting.
      let files = projectFilesMirrorRef.current;
      if (active && liveText !== undefined) {
        files = files.map((f) => (f.path === active ? { ...f, content: liveText } : f));
        projectFilesMirrorRef.current = files;
      }

      if (!effectiveProjectId || files.length === 0) {
        return { ok: false, reason: 'unsaved editor changes could not be written to storage' };
      }

      try {
        const previousSnapshot =
          lastSavedSnapshotRef.current.projectId === effectiveProjectId
            ? lastSavedSnapshotRef.current.snapshot
            : null;
        const res = await saveProjectFiles(effectiveProjectId, files, previousSnapshot);
        if (!res.persisted) {
          if (res.conflicts && res.conflicts.length > 0) {
            return {
              ok: false,
              reason: `save conflict on ${res.conflicts.join(', ')} (changed in another tab)`,
            };
          }
          if (res.projectMissing) {
            return { ok: false, reason: 'project was deleted in another tab' };
          }
          return { ok: false, reason: 'local storage rejected the save' };
        }
        if (lastSavedSnapshotRef.current.projectId === effectiveProjectId) {
          lastSavedSnapshotRef.current = { projectId: effectiveProjectId, snapshot: res.snapshot };
        }
        dirtyPathsMirrorRef.current = new Set();
        setDirtyPaths(dirtyPathsMirrorRef.current);
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          reason: err instanceof Error ? err.message : 'local storage rejected the save',
        };
      }
    });
  }, [effectiveProjectId, isGuestSession]);

  /**
   * Shared startup / install / dev-server orchestrator that enforces trust
   * boundaries, CLI-only distinction, install-before-start guarantees, and
   * epoch isolation across initial boot, watcher detection, manual start,
   * and restart requests.
   */
  const runManagedProjectStartup = useCallback(
    async (options: {
      container: Awaited<ReturnType<typeof webcontainerService.boot>>;
      files: ProjectFile[];
      dependencies?: Record<string, string>;
      projectType?: MultiFileProject['projectType'];
      targetProjectId: string;
      mode?: 'auto' | 'manual_start' | 'restart';
      isCancelled?: () => boolean;
      sessionId?: string;
    }): Promise<void> => {
      const {
        files,
        dependencies,
        projectType,
        targetProjectId,
        mode = 'auto',
        isCancelled = () => false,
      } = options;

      if (files.length === 0) {
        webcontainerService.setStartupStage('runtime_ready');
        return;
      }

      const trustPolicy = evaluateProjectTrust(targetProjectId, files);
      if (!trustPolicy.canAutoInstall || !trustPolicy.canAutoStart) {
        webcontainerService.setStartupStage('runtime_ready');
        if (mode !== 'auto') {
          setIsTrustDialogOpen(true);
        }
        return;
      }

      if (isCancelled()) return;

      const hasPackageJson = webcontainerService.hasNpmManifest(
        files,
        dependencies,
        projectType,
      );

      if (!hasPackageJson) {
        if (isStaticPreviewable(files, projectType)) {
          if (mode === 'restart') {
            webcontainerService.setStartupStage('starting_server');
            await devServerManager.restart(getStaticServerCommand(), targetProjectId);
            return;
          }
          if (!devServerManager.isRunning(targetProjectId) && !devServerManager.isStarting(targetProjectId)) {
            webcontainerService.setStartupStage('starting_server');
            void devServerManager.start(
              getStaticServerCommand(),
              undefined,
              targetProjectId,
              webcontainerService.getSessionEpoch(),
            );
          }
        } else {
          webcontainerService.setStartupStage('runtime_ready');
          if (mode === 'manual_start') {
            toast('No package.json or runnable HTML files found.');
          }
        }
        return;
      }

      const cmdInfo = webcontainerService.detectCommands(files);
      if (cmdInfo.manifestParseError) {
        const msg = cmdInfo.runtimeWarning || `Invalid package.json: ${cmdInfo.manifestParseError}`;
        webcontainerService.setStartupStage('error', {
          phase: 'install',
          message: msg,
          timestamp: Date.now(),
          recoverable: true,
          retryAction: 'retry_install',
        });
        if (mode !== 'auto') toast.error(msg);
        return;
      }

      if (cmdInfo.compatibilityStatus === 'unsupported_version' || cmdInfo.executionKind === 'unsupported') {
        const warnMsg = cmdInfo.runtimeWarning || 'Unsupported package manager or runtime configuration.';
        if (mode !== 'auto') toast.error(warnMsg);
        webcontainerService.setStartupStage('error', {
          phase: 'install',
          message: warnMsg,
          timestamp: Date.now(),
          recoverable: false,
        });
        return;
      }

      const depCheck = await webcontainerService.needsDependencyInstall(
        files,
        dependencies,
        projectType,
      );
      if (isCancelled()) return;

      if (depCheck.needsInstall) {
        webcontainerService.setStartupStage('installing');
        const installRes = await webcontainerService.installDependencies({
          command: cmdInfo.packageManager,
          args:
            cmdInfo.installArgs ||
            getPackageManagerInstallArgs(cmdInfo.packageManager, cmdInfo.packageManagerVersion),
          ignoreScripts: trustPolicy.useIgnoreScripts,
        });
        if (isCancelled()) return;
        if (!installRes.ok) {
          console.warn('[VSCodeMode] Dependency install failed, aborting dev server startup.');
          if (mode !== 'auto') {
            toast.error('Dependency installation failed. Check terminal logs.');
          }
          return;
        }
        webcontainerService.recordInstallComplete(depCheck.fingerprint);
      }

      if (cmdInfo.executionKind === 'cli-only' || cmdInfo.executionKind === 'test-runner') {
        webcontainerService.setStartupStage('runtime_ready');
        if (mode !== 'auto') {
          toast(
            cmdInfo.executionKind === 'test-runner'
              ? 'Test runner project ready (Vitest). Run npm test in Terminal.'
              : 'CLI/library project detected (no HTTP dev server). Run scripts directly in Terminal.',
          );
        }
        return;
      }

      if (!cmdInfo.devCommand) {
        const missingMsg =
          'No dev/start/serve script found in package.json. Run custom commands manually in Terminal.';
        webcontainerService.setStartupStage('error', {
          phase: 'server',
          message: missingMsg,
          timestamp: Date.now(),
          recoverable: true,
        });
        if (mode !== 'auto') toast(missingMsg);
        return;
      }

      if (mode === 'restart') {
        webcontainerService.setStartupStage('starting_server');
        await devServerManager.restart(cmdInfo.devCommand, targetProjectId);
        return;
      }

      if (!devServerManager.isRunning(targetProjectId) && !devServerManager.isStarting(targetProjectId)) {
        webcontainerService.setStartupStage('starting_server');
        void devServerManager.start(
          cmdInfo.devCommand,
          undefined,
          targetProjectId,
          webcontainerService.getSessionEpoch(),
        );
      }
    },
    [evaluateProjectTrust],
  );

  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const [_isExplorerDropTarget, setIsExplorerDropTarget] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  /* Hydrate open tabs once when no explicit tab state exists yet.
     Never auto-reopen a file after the user closes all tabs. */
  useEffect(() => {
    if (project.files.length === 0) return;
    if (hasHydratedViewRef.current) return;

    hasHydratedViewRef.current = true;
    const projectScoped = isGuestSession ? null : readProjectTabViewState(effectiveProjectId);
    if (projectScoped !== null) {
      const reconciled = reconcileProjectTabViewState(projectScoped, project.files);
      setOpenPaths(reconciled.openPaths);
      setActivePath(reconciled.activePath);
      setSplitOpenPaths(reconciled.splitOpenPaths ?? []);
      setSplitActivePath(reconciled.splitActivePath ?? null);
      return;
    }

    const legacy = isGuestSession ? null : reconcileViewState(readViewState(), project.files);
    if (legacy && legacy.openPaths.length > 0 && legacy.activePath) {
      setOpenPaths(legacy.openPaths);
      setActivePath(legacy.activePath);
      return;
    }

    if (openPaths.length === 0 && !activePath) {
      const preferred =
        project.files.find((file) => /(^|\/)(README\.md|package\.json)$/i.test(file.path)) ??
        project.files.find((file) => /(^|\/)(index|main|app|server)\./i.test(file.path)) ??
        project.files[0];
      if (preferred) {
        setOpenPaths([preferred.path]);
        setActivePath(preferred.path);
      }
    }
  }, [project.files, activePath, openPaths.length, effectiveProjectId, isGuestSession]);

  /* Remember the tab layout per project (including intentional empty arrays) */
  useEffect(() => {
    if (isGuestSession || !hasHydratedViewRef.current) return;
    writeProjectTabViewState(effectiveProjectId, {
      openPaths,
      activePath,
      splitOpenPaths,
      splitActivePath,
    });
    writeViewState({ openPaths, activePath });
  }, [isGuestSession, effectiveProjectId, openPaths, activePath, splitOpenPaths, splitActivePath]);

  // Synchronize tabs with workbench layout editor groups
  useEffect(() => {
    setWorkbenchLayout((prev) => {
      const isSplit = Boolean(splitActivePath && splitOpenPaths.length > 0);
      return {
        ...prev,
        editorLayout: {
          ...prev.editorLayout,
          mode: isSplit ? 'split' : 'single',
          splitDirection,
          splitRatio,
          groups: isSplit
            ? [
                { id: 'group-1', openPaths, activePath },
                { id: 'group-2', openPaths: splitOpenPaths, activePath: splitActivePath },
              ]
            : [{ id: 'group-1', openPaths, activePath }],
          activeGroupId: isSplit && splitActivePath ? 'group-2' : 'group-1',
        },
      };
    });
  }, [openPaths, activePath, splitOpenPaths, splitActivePath, splitDirection, splitRatio]);

  // Prune dirtyPaths when files are removed
  useEffect(() => {
    const known = new Set(project.files.map((file) => file.path));
    setDirtyPaths((current) => {
      let changed = false;
      const next = new Set<string>();
      for (const path of current) {
        if (known.has(path)) {
          next.add(path);
        } else {
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [project.files]);

  // Track currently mounted project and dependency fingerprint
  const mountedProjectIdRef = useRef<string | null>(null);
  const watcherAttachedRef = useRef<{ projectId: string; container: unknown } | null>(null);
  const prevFingerprintRef = useRef<string>(
    webcontainerService.computeDependencyFingerprint(project.files, project.dependencies, project.projectType)
  );

  const attachWebContainerWatcher = useCallback(
    (
      container: NonNullable<ReturnType<typeof webcontainerService.getInstance>>,
      targetProjectId: string,
      isCancelledFn: () => boolean,
    ) => {
      if (
        watcherAttachedRef.current?.projectId === targetProjectId &&
        watcherAttachedRef.current?.container === container
      ) {
        return;
      }
      watcherAttachedRef.current = { projectId: targetProjectId, container };
      webcontainerWatcher.start(container, {
        projectId: targetProjectId,
        getKnownFiles: () => projectFilesMirrorRef.current.map((f) => f.path),
        isEditorDirty: (filePath) => {
          const clean = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
          return dirtyPathsMirrorRef.current.has(clean) || dirtyPathsMirrorRef.current.has(filePath);
        },
        getEditorContent: (filePath) => {
          if (activePathMirrorRef.current === filePath && editorRef.current) {
            return editorRef.current.getValue();
          }
          return projectFilesMirrorRef.current.find((f) => f.path === filePath)?.content;
        },
        onFileCreate: (filePath, content) => {
          if (isCancelledFn()) return;
          const cleanCreatedPath = filePath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
          if (
            cleanCreatedPath === 'package.json' &&
            !projectFilesMirrorRef.current.some(
              (f) => f.path.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() === 'package.json',
            )
          ) {
            try {
              const parsed = JSON.parse(content) as {
                name?: string;
                scripts?: Record<string, string>;
              };
              if (parsed?.name === 'gb-coder-app' && parsed?.scripts?.help === 'node .help.js') {
                return;
              }
            } catch {
              // Not the synthetic fallback manifest
            }
          }
          const existing = projectFilesMirrorRef.current.find((f) => f.path === filePath);
          if (!existing) {
            const created = onCreateFileRef.current?.(filePath, content);
            if (created !== false) {
              projectFilesMirrorRef.current = [
                ...projectFilesMirrorRef.current,
                { path: filePath, content, language: monacoLanguageForPath(filePath) as ProjectFile['language'] },
              ];
            }
          } else {
            projectFilesMirrorRef.current = projectFilesMirrorRef.current.map((f) =>
              f.path === filePath ? { ...f, content } : f,
            );
            if (activePathMirrorRef.current === filePath && editorRef.current) {
              const model = editorRef.current.getModel();
              if (model && model.getValue() !== content) {
                try {
                  isExternalUpdateRef.current = true;
                  const pos = editorRef.current.getPosition();
                  model.setValue(content);
                  if (pos) editorRef.current.setPosition(pos);
                } finally {
                  setTimeout(() => {
                    isExternalUpdateRef.current = false;
                  }, 50);
                }
              }
            }
            onChangeFileRef.current(filePath, content);
          }

          // Route committed terminal manifest changes through the authoritative dependency sync coordinator
          dependencySyncCoordinator.notifyFilesChanged({
            projectId: targetProjectId,
            changedPaths: [filePath],
            files: projectFilesMirrorRef.current,
            origin: 'terminal',
          });
          // If package.json was created or added and no server is running, let startup flow handle initial boot
          const isPackageJson = filePath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() === 'package.json';
          if (
            isPackageJson &&
            !devServerManager.isRunning(targetProjectId) &&
            !devServerManager.isStarting(targetProjectId) &&
            !webcontainerService.isDevServerStarting()
          ) {
            const currentStage = webcontainerService.getState().startupStage;
            if (
              currentStage === 'installing' ||
              currentStage === 'booting' ||
              currentStage === 'mounting_files' ||
              currentStage === 'starting_server'
            ) {
              return;
            }
            void runManagedProjectStartup({
              container,
              files: projectFilesMirrorRef.current,
              dependencies: project.dependencies,
              projectType: project.projectType,
              targetProjectId,
              mode: 'auto',
              isCancelled: isCancelledFn,
            });
          }
        },
        onFileChange: (filePath, content) => {
          if (isCancelledFn()) return;
          projectFilesMirrorRef.current = projectFilesMirrorRef.current.map((f) =>
            f.path === filePath ? { ...f, content } : f,
          );
          if (activePathMirrorRef.current === filePath && editorRef.current) {
            const model = editorRef.current.getModel();
            if (model && model.getValue() !== content) {
              try {
                isExternalUpdateRef.current = true;
                const pos = editorRef.current.getPosition();
                model.setValue(content);
                if (pos) editorRef.current.setPosition(pos);
              } finally {
                setTimeout(() => {
                  isExternalUpdateRef.current = false;
                }, 50);
              }
            }
          }
          onChangeFileRef.current(filePath, content);
          dependencySyncCoordinator.notifyFilesChanged({
            projectId: targetProjectId,
            changedPaths: [filePath],
            files: projectFilesMirrorRef.current,
            origin: 'terminal',
          });
        },
        onFileDelete: (filePath) => {
          if (isCancelledFn()) return;
          projectFilesMirrorRef.current = projectFilesMirrorRef.current.filter((f) => f.path !== filePath);
          onDeleteFileRef.current?.(filePath);
          dependencySyncCoordinator.notifyFilesChanged({
            projectId: targetProjectId,
            changedPaths: [filePath],
            files: projectFilesMirrorRef.current,
            origin: 'terminal',
          });
        },
        onFileConflict: (conflict) => {
          if (isCancelledFn()) return;
          toast(
            `External file conflict: ${conflict.path} modified in terminal while unsaved in editor.`,
            { duration: 4000 },
          );
        },
      });
    },
    [project.dependencies, project.projectType, runManagedProjectStartup],
  );

  // Project-aware automatic startup (single authoritative coordinator)
  const hasProjectFiles = project.files.length > 0;
  const projectDependenciesRef = useRef(project.dependencies);
  projectDependenciesRef.current = project.dependencies;
  const projectTypeRef = useRef(project.projectType);
  projectTypeRef.current = project.projectType;
  const evaluateProjectTrustRef = useRef(evaluateProjectTrust);
  evaluateProjectTrustRef.current = evaluateProjectTrust;

  const buildCoordinatorDrivers = useCallback((): {
    webcontainer: WebContainerRuntimeDriver;
    nativeRuntime: NativeRuntimeDriver;
  } => {
    const wcDriver: WebContainerRuntimeDriver = {
      attachProject: (pid) => webcontainerService.attachProject(pid),
      boot: () => webcontainerService.boot(),
      hasInstance: () => Boolean(webcontainerService.getInstance()),
      isProjectMounted: (pid) => webcontainerService.isProjectMounted(pid),
      mountProject: async (files, deps, pType, pid) => {
        const filesToMount = files
          .filter((file) => {
            const conflict = editorConflictService.getConflict(pid, file.path);
            if (
              conflict &&
              (conflict.conflictType === 'file_deleted' ||
                conflict.conflictType === 'directory_deleted')
            ) {
              return false;
            }
            return true;
          })
          .map((file) => {
            const conflict = editorConflictService.getConflict(pid, file.path);
            if (conflict && conflict.externalContent) {
              return { ...file, content: conflict.externalContent };
            }
            return file;
          });
        const ok = await webcontainerService.mountProject(filesToMount, deps, pType, pid);
        if (ok !== false) {
          mountedProjectIdRef.current = pid;
          prevFingerprintRef.current = webcontainerService.computeDependencyFingerprint(
            files,
            deps,
            pType,
          );
          // Observe manifest baseline only; mounting files never proves dependencies are installed.
          dependencySyncCoordinator.observeManifestBaseline({
            projectId: pid,
            files,
            ecosystem: 'node',
            extraDependencies: deps,
          });
        }
        return ok;
      },
      flushFileSync: async () => { await webcontainerService.flushFileSync(); },
      ensureTerminalSession: async (container, pid) => {
        if (!container) return null;
        const session = await terminalSessionManager.getOrCreateSession(
          container as NonNullable<ReturnType<typeof webcontainerService.getInstance>>,
          {
            title: 'Terminal 1',
            projectId: pid,
            epoch: webcontainerService.getSessionEpoch(),
          },
        );
        terminalSessionManager.setActiveSessionId(session.id);
        return session.id;
      },
      needsDependencyInstall: (files, deps, pType, root) =>
        webcontainerService.needsDependencyInstall(files, deps, pType, root),
      installDependencies: (opts) => {
        const cleanRoot = (opts.cwd || '/').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        const pid = effectiveProjectIdRef.current;
        const epoch = webcontainerService.getSessionEpoch();
        return dependencySyncCoordinator.withScopeLock(pid, 'node', cleanRoot, async () => {
          if (effectiveProjectIdRef.current !== pid || epoch !== webcontainerService.getSessionEpoch() ||
              dependencySyncCoordinator.hasTerminalPackageActivity(pid)) {
            return Promise.resolve({ ok: false, exitCode: -1, error: 'Installation superseded or terminal owns workspace' });
          }
          const record = dependencySyncCoordinator.getTargetRecord(pid, cleanRoot ? `wc:${cleanRoot}` : 'wc:root');
          const ownership = { revision: record?.observedRevision ?? 0, generation: record?.generation ?? 0, epoch };
          const result = await webcontainerService.installDependencies(opts);
          return { ...result, ownership };
        });
      },
      recordInstallComplete: async (fp, meta) => {
        // Only record verified install completion for the exact initiating project/target/root/fingerprint.
        if (!meta?.verified || !meta.projectId || !meta.files) {
          return;
        }
        const epoch = webcontainerService.getSessionEpoch();
        const root = meta.workspaceRoot ?? '';
        const targetId = meta.targetId ?? (root ? `wc:${root}` : 'wc:root');
        const ownership = meta.ownership;
        const current = () => {
          const record = dependencySyncCoordinator.getTargetRecord(meta.projectId!, targetId);
          return ownership && ownership.epoch === webcontainerService.getSessionEpoch() &&
            record?.generation === ownership.generation && record.observedRevision === ownership.revision;
        };
        if (!current()) return;
        const verified = await webcontainerService.verifyInstalledDependencies(root, meta.files, meta.extraDependencies);
        if (!verified.installed || !current() || epoch !== webcontainerService.getSessionEpoch() ||
            webcontainerService.getActiveProjectId() !== meta.projectId) return;
        webcontainerService.recordInstallComplete(fp);
        dependencySyncCoordinator.recordInitialInstallComplete({
          projectId: meta.projectId,
          targetId: meta.targetId,
          workspaceRoot: meta.workspaceRoot ?? '',
          files: meta.files,
          ecosystem: 'node',
          extraDependencies: meta.extraDependencies,
          expectedFingerprint: meta.expectedFingerprint ?? fp,
          expectedRevision: ownership?.revision,
          verified: meta.verified,
        });
      },
      isDevServerRunning: (pid) => devServerManager.isRunning(pid),
      isDevServerStarting: (pid) => devServerManager.isStarting(pid),
      startDevServer: async (command, pid) =>
        devServerManager.start(command, undefined, pid, webcontainerService.getSessionEpoch()),
      restartDevServer: async (command, pid) => devServerManager.restart(command, pid),
      hasActivePreviewUrl: (pid) => {
        const st = webcontainerService.getState();
        return Boolean(st.serverUrl && (!st.activeProjectId || st.activeProjectId === pid));
      },
      onAttachWatcher: (container, pid, isStaleFn) => {
        if (!container) return;
        attachWebContainerWatcher(
          container as NonNullable<ReturnType<typeof webcontainerService.getInstance>>,
          pid,
          isStaleFn,
        );
      },
      setWebContainerStage: (stage, errorMsg) => {
        if (stage === 'error' && errorMsg) {
          webcontainerService.setStartupStage('error', {
            phase: 'general',
            message: errorMsg,
            timestamp: Date.now(),
            recoverable: false,
          });
        } else {
          webcontainerService.setStartupStage(stage);
        }
      },
      getActiveRuntimeCount: () =>
        (devServerManager.getActiveTargetCount() > 0 || devServerManager.isRunning() || devServerManager.isStarting() ? 1 : 0) +
        nativeRuntimeManager.getActiveRuntimeCount(),
      stopDevServer: async (pid) => {
        if (devServerManager.getState().projectId === pid || !devServerManager.getState().projectId) {
          return devServerManager.stop();
        }
        return true;
      },
      startTargetServer: (opts) => devServerManager.startTarget(opts),
      stopTargetServer: (targetId) => devServerManager.stopTarget(targetId),
      restartTargetServer: (targetId, command) => devServerManager.restartTarget(targetId, command),
      isTargetRunning: (targetId, pid) => devServerManager.isTargetRunning(targetId, pid),
      isTargetStarting: (targetId, pid) => devServerManager.isTargetStarting(targetId, pid),
      getTargetPort: (targetId) => devServerManager.getTarget(targetId)?.port ?? null,
      getTargetPreviewUrl: (targetId) => devServerManager.getTarget(targetId)?.url ?? null,
      selectTargetPreview: (targetId) => devServerManager.selectTargetPreview(targetId),
    };

    const nativeDriver: NativeRuntimeDriver = {
      hasExclusiveAccess: () => false,
      getActiveRuntimeCount: (pid) => nativeRuntimeManager.getActiveRuntimeCount(pid),
      activateProject: async (opts) => {
        await nativeRuntimeManager.activateProject(opts);
        const snap = opts.targetId
          ? nativeRuntimeManager.getTargetSnapshot(opts.projectId, opts.targetId)
          : nativeRuntimeManager.getSnapshot();
        if (snap?.status === 'error') {
          return { ok: false, error: snap.error || 'Native runtime initialization failed.' };
        }
        return { ok: true };
      },
      activateTarget: async (opts) => {
        const snap = await nativeRuntimeManager.activateTarget(opts);
        if (snap.status === 'error') {
          return { ok: false, error: snap.error || 'Native runtime initialization failed.' };
        }
        return { ok: true };
      },
      executeTarget: (pid, targetId, request, filesOverride) =>
        nativeRuntimeManager.executeTarget(pid, targetId, request, filesOverride),
      stopTarget: (pid, targetId) => {
        nativeRuntimeManager.stopTarget(pid, targetId);
      },
      cancelTarget: (pid, targetId) => {
        nativeRuntimeManager.cancelTarget(pid, targetId);
      },
      resetTarget: (pid, targetId, filesOverride) =>
        nativeRuntimeManager.resetTarget(pid, targetId, filesOverride, { autoRun: false }),
      disposeProject: (pid) => {
        nativeRuntimeManager.disposeProject(pid);
      },
    };

    return { webcontainer: wcDriver, nativeRuntime: nativeDriver };
  }, [attachWebContainerWatcher]);

  // Keep coordinator notified of project switching and server-listening transitions
  useEffect(() => {
    projectStartupCoordinator.notifyProjectSwitch(effectiveProjectId);
    dependencySyncCoordinator.notifyProjectSwitch(effectiveProjectId);
  }, [effectiveProjectId]);

  useEffect(() => {
    if (webcontainer.serverUrl && webcontainer.activeProjectId === effectiveProjectId) {
      projectStartupCoordinator.notifyServerListening(
        effectiveProjectId,
        webcontainer.serverPort ?? undefined,
        webcontainer.serverUrl,
      );
    }
  }, [webcontainer.serverUrl, webcontainer.serverPort, webcontainer.activeProjectId, effectiveProjectId]);

  useEffect(() => {
    return devServerManager.subscribe(() => {
      const ds = devServerManager.getState();
      if (ds.projectId && ds.projectId !== effectiveProjectId) return;
      for (const t of devServerManager.listTargets(effectiveProjectId)) {
        if (t.status === 'running' && t.port !== null && t.url) {
          projectStartupCoordinator.notifyTargetServerReady(effectiveProjectId, t.targetId, t.port, t.url);
        }
      }
    });
  }, [effectiveProjectId]);

  useEffect(() => {
    void projectStartupCoordinator.onConcurrencySettingsChanged(effectiveProjectId);
  }, [
    effectiveProjectId,
    executionSettingsState.maxConcurrentRuntimes,
    executionSettingsState.lowResourceMode,
    executionSettingsState.autoStopIdleRuntimes,
    executionSettingsState.idleTimeoutMinutes,
  ]);

  // Single authoritative automatic activation trigger (does NOT fire on editor tab/file edits)
  useEffect(() => {
    const currentFiles = projectFilesMirrorRef.current;
    const { webcontainer: wcDriver, nativeRuntime: nativeDriver } = buildCoordinatorDrivers();

    const configHash = computeExecutionConfigHash(currentFiles);
    const activationKey = `${effectiveProjectId}::${hasProjectFiles ? 'files' : 'empty'}::${configHash}::t${trustRevision}::${effectiveStartupMode}`;

    void projectStartupCoordinator.start({
      projectId: effectiveProjectId,
      files: currentFiles,
      dependencies: projectDependenciesRef.current,
      projectType: projectTypeRef.current,
      trustLevel: trustLevelRef.current,
      importSource: importSourceRef.current
        ? {
            repoFullName: importSourceRef.current.repoFullName,
            commitSha: importSourceRef.current.commitSha,
          }
        : undefined,
      isGuestSession,
      trigger: 'auto',
      activationKey,
      webcontainer: wcDriver,
      nativeRuntime: nativeDriver,
      evaluateTrust: (pid, files) => evaluateProjectTrustRef.current(pid, files),
      onRequireTrustPrompt: () => setIsTrustDialogOpen(true),
    });

    return () => {
      watcherAttachedRef.current = null;
      webcontainerWatcher.stop();
      void webcontainerService.flushFileSync();
    };
  }, [
    effectiveProjectId,
    project.projectType,
    hasProjectFiles,
    trustRevision,
    effectiveStartupMode,
    isGuestSession,
    buildCoordinatorDrivers,
  ]);

  // Ensure file watcher also attaches after explicit lazy runtime boot (MR-06)
  useEffect(() => {
    if (detectedNativeRuntime) return;
    if (
      webcontainer.startupStage !== 'runtime_ready' &&
      webcontainer.startupStage !== 'ready'
    ) {
      return;
    }
    const container = webcontainerService.getInstance();
    if (!container) return;
    const activeId = webcontainerService.getActiveProjectId();
    if (activeId && activeId !== effectiveProjectId) return;
    attachWebContainerWatcher(
      container,
      effectiveProjectId,
      () =>
        watcherAttachedRef.current?.projectId !== effectiveProjectId ||
        (webcontainerService.getActiveProjectId() !== null &&
          webcontainerService.getActiveProjectId() !== effectiveProjectId),
    );
  }, [effectiveProjectId, detectedNativeRuntime, webcontainer.startupStage, attachWebContainerWatcher]);

  // Sync edits cleanly into all initialized native WASM runtimes for active project without rebuilding workers
  useEffect(() => {
    if (nativeRuntimeManager.listProjectSessions(effectiveProjectId).length === 0) return;
    const timer = setTimeout(() => {
      void nativeRuntimeManager.syncProjectFiles(effectiveProjectId, project.files);
    }, 350);
    return () => clearTimeout(timer);
  }, [effectiveProjectId, project.files]);

  // Execute requested restarts / retries (from Retry Installation, Container Reset, App restore, etc.)
  useEffect(() => {
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let isDisposed = false;

    const unsubscribe = webcontainerService.onRestartRequest(() => {
      if (debounceTimer) clearTimeout(debounceTimer);
      const requestedEpoch = webcontainerService.getSessionEpoch();
      debounceTimer = setTimeout(() => {
        void (async () => {
          if (isDisposed) return;
          if (webcontainerService.getActiveProjectId() !== effectiveProjectId) return;
          if (webcontainerService.getSessionEpoch() !== requestedEpoch) return;

          try {
            await webcontainerService.flushFileSync();
            const container = await webcontainerService.boot();
            if (isDisposed || webcontainerService.getActiveProjectId() !== effectiveProjectId) return;

            if (!webcontainerService.isProjectMounted(effectiveProjectId) && projectFilesMirrorRef.current.length > 0) {
              const mounted = await webcontainerService.mountProject(
                projectFilesMirrorRef.current,
                project.dependencies,
                project.projectType,
                effectiveProjectId,
                requestedEpoch,
              );
              if (!mounted || isDisposed) return;
              mountedProjectIdRef.current = effectiveProjectId;
            }

            await runManagedProjectStartup({
              container,
              files: projectFilesMirrorRef.current,
              dependencies: project.dependencies,
              projectType: project.projectType,
              targetProjectId: effectiveProjectId,
              mode: 'restart',
              isCancelled: () =>
                isDisposed ||
                webcontainerService.getActiveProjectId() !== effectiveProjectId ||
                webcontainerService.getSessionEpoch() !== requestedEpoch,
            });
          } catch (err) {
            console.warn('[VSCodeMode] Restart execution failed:', err);
          }
        })();
      }, 60);
    });

    return () => {
      isDisposed = true;
      if (debounceTimer) clearTimeout(debounceTimer);
      unsubscribe();
    };
  }, [effectiveProjectId, project.dependencies, project.projectType, runManagedProjectStartup]);

  // Authoritative FEATURE-013 dependency synchronization context + passive terminal input observer
  const buildDependencySyncContext = useCallback((): DependencySyncContext => ({
    projectId: effectiveProjectId,
    files: projectFilesMirrorRef.current,
    dependencies: projectDependenciesRef.current,
    projectType: projectTypeRef.current,
    trustLevel: trustLevelRef.current,
    importSource: importSourceRef.current
      ? {
          repoFullName: importSourceRef.current.repoFullName,
          commitSha: importSourceRef.current.commitSha,
        }
      : undefined,
    isGuestSession,
    isTargetStopped: (targetId) => projectStartupCoordinator.isTargetExplicitlyStopped(effectiveProjectId, targetId),
    evaluateTrust: (pid, files) => evaluateProjectTrust(pid, files),
    onRequireTrustPrompt: () => setIsTrustDialogOpen(true),
    onNotify: (level, message) => {
      if (level === 'error') toast.error(message);
      else if (level === 'success') toast.success(message);
      else toast(message);
    },
    node: {
      isBooted: () => webcontainerService.getInstance() !== null,
      getActiveProjectId: () => webcontainerService.getActiveProjectId(),
      syncManifestFiles: async (pid, manifestFiles) => {
        for (const mf of manifestFiles) {
          await webcontainerService.syncFile(mf.path, mf.content, pid);
        }
      },
      flushFileSync: async () => {
        await webcontainerService.flushFileSync();
      },
      verifyInstalled: (workspaceRoot, files, extraDeps) =>
        webcontainerService.verifyInstalledDependencies(workspaceRoot, files, extraDeps),
      installDependencies: (opts) => webcontainerService.installDependencies(opts),
      recordInstallComplete: (fp) => webcontainerService.recordInstallComplete(fp),
      isTargetServerRunning: (targetId, pid) =>
        devServerManager.isTargetRunning(targetId, pid) ||
        (targetId === 'wc:root' && devServerManager.isRunning(pid)),
      isTargetExplicitlyStopped: (pid, targetId) => projectStartupCoordinator.isTargetExplicitlyStopped(pid, targetId),
      restartTargetServer: async (targetId, pid) => {
        if (devServerManager.isTargetRunning(targetId, pid)) {
          return devServerManager.restartTarget(targetId);
        }
        const cmdInfo = webcontainerService.detectCommands(projectFilesMirrorRef.current);
        if (cmdInfo.devCommand && devServerManager.isRunning(pid)) {
          const ok = await devServerManager.restart(cmdInfo.devCommand, pid);
          return { ok, error: ok ? undefined : devServerManager.getState().error || 'Failed to restart dev server.' };
        }
        return { ok: true };
      },
    },
    python: {
      isTargetReady: (pid, targetId) => {
        const snap = nativeRuntimeManager.getTargetSnapshot(pid, targetId);
        return Boolean(snap && snap.workerActive && (snap.status === 'ready' || snap.status === 'running'));
      },
      getLoadedPackages: (pid, targetId) => nativeRuntimeManager.listPythonPackagesForTarget(pid, targetId),
      syncTargetFiles: (pid, targetId, files) => nativeRuntimeManager.syncTargetFiles(pid, targetId, files),
      installPackages: (pid, targetId, packages, onLog) =>
        nativeRuntimeManager.installPythonPackagesForTarget(pid, targetId, packages, onLog),
      resetTarget: (pid, targetId, files) =>
        nativeRuntimeManager.resetTarget(pid, targetId, files, { autoRun: false }),
    },
  }), [effectiveProjectId, isGuestSession, evaluateProjectTrust]);

  const buildDependencySyncContextRef = useRef(buildDependencySyncContext);
  buildDependencySyncContextRef.current = buildDependencySyncContext;

  useEffect(() => {
    projectFilesMirrorRef.current = project.files;
    dependencySyncCoordinator.setContext(buildDependencySyncContext());
  }, [project.files, project.dependencies, project.projectType, effectiveProjectId, buildDependencySyncContext]);

  useEffect(() => {
    const unsubInput = terminalSessionManager.subscribeInput((pid, sessionId, data, meta) => {
      if (pid) dependencySyncCoordinator.notifyTerminalInput(pid, sessionId, data, meta);
    });
    const unsubOutput = terminalSessionManager.subscribeOutput((pid, sessionId, chunk) => {
      if (pid) dependencySyncCoordinator.notifyTerminalOutput(pid, sessionId, chunk);
    });
    const unsubClose = terminalSessionManager.subscribeClose((pid, sessionId) => {
      if (pid) dependencySyncCoordinator.notifyTerminalSessionClosed(pid, sessionId);
    });
    const unsubProcesses = webcontainerService.subscribePackageProcesses((detail) => {
      if (!detail?.projectId) return;
      const cleanRoot = (detail.cwd || '/').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      if (detail.phase === 'start') {
        dependencySyncCoordinator.markTerminalInstallActivity(
          detail.projectId,
          detail.command,
          cleanRoot,
          detail.operationId,
        );
      } else if (detail.phase === 'complete') {
        void dependencySyncCoordinator.notifyTerminalInstallCompleted(
          detail.projectId,
          cleanRoot,
          projectFilesMirrorRef.current,
          typeof detail.exitCode === 'number' ? detail.exitCode : 1,
          detail.operationId,
        );
      }
    });
    return () => {
      unsubInput();
      unsubOutput();
      unsubClose();
      unsubProcesses();
    };
  }, []);

  const openFile = useCallback((path: string) => {
    setOpenPaths((current) => {
      if (current.includes(path)) return current;
      if (current.length < MAX_TABS) return [...current, path];
      const evict = chooseEvictionTab(
        current,
        activePathMirrorRef.current,
        dirtyPathsMirrorRef.current,
        MAX_TABS,
      );
      const next = evict ? current.filter((p) => p !== evict) : current.slice(1);
      return [...next, path];
    });
    setActivePath(path);
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      window.dispatchEvent(new CustomEvent('workbench:close-mobile-sidebar'));
    }
  }, []);

  const clearGroupEditorRef = useCallback((groupId: string) => {
    if (groupId === 'group-2') {
      splitEditorRef.current = null;
      for (const d of splitEditorDisposablesRef.current) {
        try {
          d.dispose();
        } catch {
          // ignore
        }
      }
      splitEditorDisposablesRef.current = [];
      if (lastFocusedEditorRef.current === 'split') {
        lastFocusedEditorRef.current = 'primary';
        (window as unknown as { currentEditor?: unknown }).currentEditor = editorRef.current ?? undefined;
      }
    } else {
      editorRef.current = null;
      for (const d of editorDisposablesRef.current) {
        try {
          d.dispose();
        } catch {
          // ignore
        }
      }
      editorDisposablesRef.current = [];
      if (lastFocusedEditorRef.current === 'primary') {
        (window as unknown as { currentEditor?: unknown }).currentEditor = splitEditorRef.current ?? undefined;
        if (splitEditorRef.current) lastFocusedEditorRef.current = 'split';
      }
    }
  }, []);

  const discardDirtyEdits = useCallback((paths: string[]) => {
    const targetProjectId = effectiveProjectIdRef.current;
    const baseline =
      lastSavedSnapshotRef.current.projectId === targetProjectId
        ? lastSavedSnapshotRef.current.snapshot
        : null;
    const uniquePaths = Array.from(new Set(paths));

    for (const path of uniquePaths) {
      const savedContent = baseline?.get(path);
      if (savedContent !== undefined) {
        onChangeFileRef.current(path, savedContent, targetProjectId);
        projectFilesMirrorRef.current = projectFilesMirrorRef.current.map((f) =>
          f.path === path ? { ...f, content: savedContent } : f,
        );
        const editors = [editorRef.current, splitEditorRef.current];
        for (const ed of editors) {
          const model = ed?.getModel?.();
          if (!model || model.isDisposed?.()) continue;
          const uriStr = model.uri?.toString?.() ?? model.uri?.path ?? '';
          const parsed = parseProjectModelUriPath(uriStr);
          if (
            isModelOwnedByProject(uriStr, targetProjectId) &&
            parsed &&
            normalizeModelRelativePath(parsed.path) === normalizeModelRelativePath(path) &&
            model.getValue() !== savedContent
          ) {
            model.setValue(savedContent);
          }
        }
      }
    }

    setDirtyPaths((current) => {
      const next = new Set(current);
      for (const p of uniquePaths) next.delete(p);
      dirtyPathsMirrorRef.current = next;
      return next;
    });
  }, []);

  const openPathsRef = useRef<string[]>(openPaths);
  openPathsRef.current = openPaths;
  const splitOpenPathsRef = useRef<string[]>(splitOpenPaths);
  splitOpenPathsRef.current = splitOpenPaths;

  const performClosePrimaryTab = useCallback((path: string) => {
    hasHydratedViewRef.current = true;
    const current = openPathsRef.current;
    const index = current.indexOf(path);
    const remaining = current.filter((item) => item !== path);

    if (remaining.length === 0) {
      const splitCurrent = splitOpenPathsRef.current;
      const splitActive = splitActivePathMirrorRef.current;
      if (splitCurrent.length > 0) {
        setOpenPaths(splitCurrent);
        setActivePath(splitActive && splitCurrent.includes(splitActive) ? splitActive : splitCurrent[0]);
        setSplitOpenPaths([]);
        setSplitActivePath(null);
        clearGroupEditorRef('group-2');
      } else {
        setOpenPaths([]);
        setActivePath(null);
        clearGroupEditorRef('group-1');
      }
      return;
    }

    setOpenPaths(remaining);
    if (activePathMirrorRef.current === path) {
      const fallback = remaining[Math.min(Math.max(index, 0), remaining.length - 1)] ?? null;
      setActivePath(fallback);
    }
  }, [clearGroupEditorRef]);

  const confirmAndClosePaths = useCallback(
    (pathsToClose: string[], onCloseProceed: () => void, titleOverride?: string) => {
      const targetProjectId = effectiveProjectIdRef.current;
      const dirtyTargets = pathsToClose.filter((p) => dirtyPathsMirrorRef.current.has(p));
      if (dirtyTargets.length === 0) {
        onCloseProceed();
        return;
      }

      if (autoSaveEnabled) {
        void persistWorkspaceNow().then((ok) => {
          if (effectiveProjectIdRef.current !== targetProjectId) return;
          if (ok) {
            onCloseProceed();
          } else {
            toast.error('Save failed. Unsaved tab kept open so edits are not lost.');
          }
        });
        return;
      }

      const description =
        dirtyTargets.length === 1
          ? `Do you want to save the changes you made to "${dirtyTargets[0]}"? Your changes will be lost if you do not save them.`
          : `Do you want to save changes to ${dirtyTargets.length} unsaved file(s)? Your changes will be lost if you do not save them.`;

      setActionModalRequest({
        kind: 'save-discard-cancel',
        title: titleOverride ?? (dirtyTargets.length === 1 ? 'Unsaved Changes' : 'Close Unsaved Editors'),
        description,
        saveLabel: dirtyTargets.length === 1 ? 'Save' : 'Save All',
        discardLabel: 'Discard',
        cancelLabel: 'Cancel',
        onSave: async () => {
          const ok = await persistWorkspaceNow();
          if (effectiveProjectIdRef.current !== targetProjectId) return false;
          if (!ok) return false;
          onCloseProceed();
          return true;
        },
        onDiscard: () => {
          if (effectiveProjectIdRef.current !== targetProjectId) return;
          discardDirtyEdits(dirtyTargets);
          onCloseProceed();
        },
      });
    },
    [autoSaveEnabled, discardDirtyEdits, persistWorkspaceNow],
  );

  const closeTab = useCallback(
    (path: string, event?: React.MouseEvent) => {
      event?.stopPropagation();
      const stillOpenInSplit = splitOpenPathsRef.current.includes(path);
      if (stillOpenInSplit) {
        performClosePrimaryTab(path);
        return;
      }
      confirmAndClosePaths([path], () => performClosePrimaryTab(path), `Close ${path.split('/').pop() ?? path}`);
    },
    [confirmAndClosePaths, performClosePrimaryTab],
  );

  const activeFile = project.files.find((file) => file.path === activePath) ?? null;

  const treeRef = useRef<FileTreeViewHandle>(null);
  const fileOperationProjectRef = useRef(activeProjectId);
  fileOperationProjectRef.current = activeProjectId;

  const handleCreateFile = useCallback(
    (path: string, content = '') => {
      const checked = validateWorkspacePath(
        path,
        project.projectType,
        project.files.map((f) => f.path),
      );
      if (!checked.valid) {
        toast.error(checked.error ?? 'Invalid file name.');
        return false;
      }
      if (onCreateFile?.(checked.path, content) === false) return false;
      void defaultIdeRuntimeBridge.syncEditorWrite(effectiveProjectId, checked.path, content);
      openFile(checked.path);
      return true;
    },
    [onCreateFile, openFile, project.files, project.projectType, effectiveProjectId],
  );

  const handleCreateFolder = useCallback(
    (folderPath: string) => {
      const existingPaths = [
        ...project.files.map((f) => f.path),
        ...(project.folders ?? []),
      ];
      const checked = validateWorkspaceFolder(folderPath, existingPaths);
      if (!checked.valid) {
        toast.error(checked.error ?? 'Invalid folder name.');
        return false;
      }
      if (onCreateFolder) {
        const ok = onCreateFolder(checked.path);
        if (ok === false) return false;
      } else {
        const keepPath = `${checked.path}/.gitkeep`;
        if (onCreateFile?.(keepPath, '') === false) return false;
      }
      // Sync directory into WebContainer only if already booted (never boot an inactive runtime).
      const wcInstance = (window as unknown as {
        __GBCODER_WEBCONTAINER_INSTANCE__?: { fs?: { mkdir?: (p: string, opts?: { recursive?: boolean }) => Promise<void> } };
      }).__GBCODER_WEBCONTAINER_INSTANCE__;
      if (wcInstance?.fs?.mkdir && webcontainerService.getState().startupStage !== 'idle') {
        void wcInstance.fs.mkdir(checked.path, { recursive: true }).catch(() => {});
      }
      return true;
    },
    [onCreateFolder, onCreateFile, project.files, project.folders],
  );

  const handleRenameFile = useCallback(
    async (oldPath: string, newPath: string) => {
      const hasConflict = !project.files.some((f) => f.path === oldPath)
        ? editorConflictService.listConflicts(effectiveProjectId).some((c) => c.path.startsWith(`${oldPath}/`))
        : editorConflictService.hasConflict(effectiveProjectId, oldPath);
      if (hasConflict) {
        toast.error('Cannot rename: path has an unresolved external conflict. Please resolve the conflict first.', { duration: 4000 });
        return false;
      }

      const existing = project.files.map((f) => f.path);
      const isFolder = !project.files.some((f) => f.path === oldPath);
      const checked = isFolder
        ? validateWorkspaceFolder(newPath, existing, oldPath)
        : validateWorkspacePath(newPath, project.projectType, existing, oldPath);
      if (!checked.valid) {
        toast.error(checked.error ?? 'Invalid name.');
        return false;
      }
      const finalNew = checked.path;
      const operationEpoch = webcontainerService.getSessionEpoch();

      try {
        await webcontainerService.renameFile(oldPath, finalNew);
      } catch (err) {
        console.error('[VSCodeMode] Failed to rename file in WebContainer:', err);
        toast.error(`Failed to rename "${oldPath}". Virtual filesystem write failed.`);
        return false;
      }

      if (fileOperationProjectRef.current !== activeProjectId ||
          webcontainerService.getSessionEpoch() !== operationEpoch) return false;

      if (onRenameFile?.(oldPath, finalNew) === false) return false;
      void defaultIdeRuntimeBridge.syncEditorRename(effectiveProjectId, oldPath, finalNew);

      const updateList = (paths: string[]) => paths.map((p) => remapPath(p, oldPath, finalNew));
      setOpenPaths(updateList);
      setSplitOpenPaths(updateList);
      setActivePath((current) => current === null ? current : remapPath(current, oldPath, finalNew));
      setSplitActivePath((current) => current === null ? current : remapPath(current, oldPath, finalNew));
      setDirtyPaths((current) => {
        const next = new Set<string>();
        for (const p of current) next.add(remapPath(p, oldPath, finalNew));
        return next;
      });
      return true;
    },
    [onRenameFile, project.files, project.projectType, activeProjectId, effectiveProjectId],
  );

  const handleDeleteFile = useCallback(
    async (path: string): Promise<boolean | void> => {
      const hasConflict = editorConflictService
        .listConflicts(effectiveProjectId)
        .some((c) => c.path === path || c.path.startsWith(`${path}/`));
      if (hasConflict) {
        toast.error('Cannot delete: path has an unresolved external conflict. Please resolve the conflict first.', { duration: 4000 });
        return false;
      }

      const operationEpoch = webcontainerService.getSessionEpoch();
      try {
        await webcontainerService.deleteFile(path);
      } catch (err) {
        console.error('[VSCodeMode] Failed to delete file in WebContainer:', err);
        toast.error(`Failed to delete "${path}". Virtual filesystem write failed.`);
        return false;
      }

      if (fileOperationProjectRef.current !== activeProjectId ||
          webcontainerService.getSessionEpoch() !== operationEpoch) return false;

      if (onDeleteFile?.(path) === false) return false;
      void defaultIdeRuntimeBridge.syncEditorDelete(effectiveProjectId, path);

      const isTarget = (p: string) => p === path || p.startsWith(path + '/');
      const nextPrimary = openPathsRef.current.filter((p) => !isTarget(p));
      const nextSplit = splitOpenPathsRef.current.filter((p) => !isTarget(p));
      setOpenPaths(nextPrimary);
      setSplitOpenPaths(nextSplit);
      if (activePath && isTarget(activePath)) {
        const fallback = nextPrimary[0] ?? null;
        setActivePath(fallback);
        if (!fallback) clearGroupEditorRef('group-1');
      }
      if (splitActivePath && isTarget(splitActivePath)) {
        const fallback = nextSplit[0] ?? null;
        setSplitActivePath(fallback);
        if (!fallback) clearGroupEditorRef('group-2');
      }
      return true;
    },
    [onDeleteFile, activePath, splitActivePath, activeProjectId, effectiveProjectId, clearGroupEditorRef],
  );

  const handleDuplicateFile = useCallback(
    (path: string) => {
      onDuplicateFile?.(path);
    },
    [onDuplicateFile],
  );

  const handleChange = useCallback(
    (path: string, text: string) => {
      if (isExternalUpdateRef.current) return;
      const target = captureSyncTarget();
      if (!isSyncTargetCurrent(target)) return;
      if (
        !dirtyPathsMirrorRef.current.has(path) &&
        lastSavedSnapshotRef.current.projectId === target.pid &&
        lastSavedSnapshotRef.current.snapshot &&
        !lastSavedSnapshotRef.current.snapshot.has(path)
      ) {
        const prevFile = projectFilesMirrorRef.current.find((f) => f.path === path);
        if (prevFile !== undefined) {
          const nextSnap = new Map(lastSavedSnapshotRef.current.snapshot);
          nextSnap.set(path, prevFile.content);
          lastSavedSnapshotRef.current = { projectId: target.pid, snapshot: nextSnap };
        }
      }
      projectFilesMirrorRef.current = projectFilesMirrorRef.current.map((f) =>
        f.path === path ? { ...f, content: text } : f,
      );
      onChangeFile(path, text, target.pid);
      if (!isGuestSession && !editorConflictService.hasConflict(target.pid, path)) {
        syncScopedFile(path, text, target);
        void defaultIdeRuntimeBridge.syncEditorWrite(target.pid, path, text);
      }
      ataService.acquireTypes(text);
      if (!dirtyPathsMirrorRef.current.has(path)) {
        const next = new Set(dirtyPathsMirrorRef.current);
        next.add(path);
        dirtyPathsMirrorRef.current = next;
        setDirtyPaths(next);
      }
    },
    [onChangeFile, isGuestSession, captureSyncTarget, isSyncTargetCurrent, syncScopedFile],
  );

  const handleResolveKeepMine = useCallback(
    async (conflict: ExternalFileConflict) => {
      const targetProjectId = conflict.projectId || effectiveProjectId;
      if (!targetProjectId) {
        toast.error('Cannot resolve conflict without an active project.');
        return;
      }

      const conflictKey = `${targetProjectId}:${conflict.path}`;
      if (resolvingConflictsRef.current.has(conflictKey)) {
        return;
      }

      resolvingConflictsRef.current.add(conflictKey);
      editorConflictService.setConflictStatus(targetProjectId, conflict.path, 'resolving');

      try {
        const activeConflict = editorConflictService.getConflict(targetProjectId, conflict.path);
        if (!activeConflict) {
          throw new Error('Conflict record is no longer active.');
        }

        let container = webcontainerService.getInstance();
        if (!container) {
          const pending = (
            globalThis as unknown as { __GBCODER_WEBCONTAINER_BOOT_PROMISE__?: Promise<unknown> }
          ).__GBCODER_WEBCONTAINER_BOOT_PROMISE__;
          if (pending) {
            try {
              await pending;
              container = webcontainerService.getInstance();
            } catch {
              container = null;
            }
          }
        }
        if (!container) {
          throw new WebContainerWriteError(
            'RUNTIME_UNAVAILABLE',
            'Development runtime is unavailable. Please wait for WebContainer to be ready.',
            conflict.path,
            targetProjectId,
          );
        }

        webcontainerWatcher.markInternallySynced(conflict.path, conflict.monacoContent);
        await webcontainerService.writeFile(conflict.path, conflict.monacoContent, targetProjectId);

        const updatedFiles = projectFilesMirrorRef.current.map((f) =>
          f.path === conflict.path ? { ...f, content: conflict.monacoContent } : f,
        );
        projectFilesMirrorRef.current = updatedFiles;
        const previousSnapshot =
          lastSavedSnapshotRef.current.projectId === targetProjectId
            ? lastSavedSnapshotRef.current.snapshot
            : null;
        const saveRes = await saveProjectFiles(targetProjectId, updatedFiles, previousSnapshot);
        if (!saveRes.persisted) {
          if (saveRes.conflicts && saveRes.conflicts.length > 0) {
            toast.error(`Save conflict: ${saveRes.conflicts.join(', ')} changed in another tab.`);
          } else if (saveRes.projectMissing) {
            toast.error('Save blocked: this project was deleted in another tab.');
          } else {
            toast.error('Failed to save project changes to local database.');
          }
        } else if (lastSavedSnapshotRef.current.projectId === targetProjectId) {
          lastSavedSnapshotRef.current = { projectId: targetProjectId, snapshot: saveRes.snapshot };
        }

        onChangeFile(conflict.path, conflict.monacoContent);
        await webcontainerService.syncFile(conflict.path, conflict.monacoContent, targetProjectId);
        await webcontainerService.flushFileSync();

        if (activePathMirrorRef.current === conflict.path && editorRef.current) {
          const model = editorRef.current.getModel();
          if (model && model.getValue() !== conflict.monacoContent) {
            try {
              isExternalUpdateRef.current = true;
              model.setValue(conflict.monacoContent);
            } finally {
              setTimeout(() => {
                isExternalUpdateRef.current = false;
              }, 50);
            }
          }
        }

        const nextDirtyAfterKeep = new Set(dirtyPathsMirrorRef.current);
        nextDirtyAfterKeep.delete(conflict.path);
        dirtyPathsMirrorRef.current = nextDirtyAfterKeep;
        setDirtyPaths(nextDirtyAfterKeep);

        editorConflictService.resolveConflict(targetProjectId, conflict.path, 'keep_mine');
        setIsDiffMode(false);

        if (conflict.conflictType === 'file_deleted' || conflict.conflictType === 'directory_deleted') {
          toast.success(`Restored "${conflict.path}" to filesystem from editor buffer.`);
        } else {
          toast.success('Kept editor changes and updated terminal filesystem.');
        }
      } catch (err: unknown) {
        console.error('[VSCodeMode] Failed to resolve conflict (Keep Mine):', err);
        editorConflictService.setConflictStatus(
          targetProjectId,
          conflict.path,
          'recovery_required',
          (err as Error)?.message,
        );

        const isRuntimeUnavailable =
          err instanceof WebContainerWriteError && err.code === 'RUNTIME_UNAVAILABLE';
        if (isRuntimeUnavailable) {
          toast.error(
            'Cannot finish conflict resolution because the development runtime is unavailable. Your changes are preserved. Reconnect the runtime and retry.',
          );
        } else {
          toast.error(
            `Failed to save resolved changes: ${(err as Error)?.message || 'Storage error'}. Both versions remain preserved for recovery.`,
          );
        }
      } finally {
        resolvingConflictsRef.current.delete(conflictKey);
      }
    },
    [onChangeFile, effectiveProjectId],
  );

  const handleResolveUseExternal = useCallback(
    async (conflict: ExternalFileConflict) => {
      const targetProjectId = conflict.projectId || effectiveProjectId;
      if (!targetProjectId) {
        toast.error('Cannot resolve conflict without an active project.');
        return;
      }

      const conflictKey = `${targetProjectId}:${conflict.path}`;
      if (resolvingConflictsRef.current.has(conflictKey)) {
        return;
      }

      resolvingConflictsRef.current.add(conflictKey);
      editorConflictService.setConflictStatus(targetProjectId, conflict.path, 'resolving');

      try {
        const isDeletion =
          conflict.conflictType === 'file_deleted' ||
          conflict.conflictType === 'directory_deleted' ||
          conflict.externalContent === '';

        webcontainerWatcher.markInternallySynced(conflict.path, conflict.externalContent);

        if (isDeletion) {
          const updatedFiles = projectFilesMirrorRef.current.filter((f) => f.path !== conflict.path);
          projectFilesMirrorRef.current = updatedFiles;
          const previousSnapshot =
            lastSavedSnapshotRef.current.projectId === targetProjectId
              ? lastSavedSnapshotRef.current.snapshot
              : null;
          const saveRes = await saveProjectFiles(targetProjectId, updatedFiles, previousSnapshot);
          if (!saveRes.persisted) {
            if (saveRes.conflicts && saveRes.conflicts.length > 0) {
              toast.error(`Save conflict: ${saveRes.conflicts.join(', ')} changed in another tab.`);
            } else if (saveRes.projectMissing) {
              toast.error('Save blocked: this project was deleted in another tab.');
            } else {
              toast.error('Failed to save project changes to local database.');
            }
          } else if (lastSavedSnapshotRef.current.projectId === targetProjectId) {
            lastSavedSnapshotRef.current = { projectId: targetProjectId, snapshot: saveRes.snapshot };
          }

          const container = webcontainerService.getInstance();
          if (container) {
            const cleanPath = conflict.path.replace(/\\/g, '/').replace(/^\/+/, '').trim();
            try {
              await container.fs.rm(cleanPath, { force: true });
            } catch {
              // already gone
            }
          }

          onDeleteFile?.(conflict.path);
          setOpenPaths((paths) => paths.filter((p) => p !== conflict.path));
          setSplitOpenPaths((paths) => paths.filter((p) => p !== conflict.path));
          setActivePath((current) => (current === conflict.path ? null : current));
          setSplitActivePath((current) => (current === conflict.path ? null : current));
          const nextDirtyAfterDel = new Set(dirtyPathsMirrorRef.current);
          nextDirtyAfterDel.delete(conflict.path);
          dirtyPathsMirrorRef.current = nextDirtyAfterDel;
          setDirtyPaths(nextDirtyAfterDel);

          editorConflictService.resolveConflict(targetProjectId, conflict.path, 'use_external');
          setIsDiffMode(false);
          toast.success(`Removed "${conflict.path}" (accepted external deletion).`);
        } else {
          const updatedFiles = projectFilesMirrorRef.current.map((f) =>
            f.path === conflict.path ? { ...f, content: conflict.externalContent } : f,
          );
          projectFilesMirrorRef.current = updatedFiles;
          const previousSnapshot =
            lastSavedSnapshotRef.current.projectId === targetProjectId
              ? lastSavedSnapshotRef.current.snapshot
              : null;
          const saveRes = await saveProjectFiles(targetProjectId, updatedFiles, previousSnapshot);
          if (!saveRes.persisted) {
            if (saveRes.conflicts && saveRes.conflicts.length > 0) {
              toast.error(`Save conflict: ${saveRes.conflicts.join(', ')} changed in another tab.`);
            } else if (saveRes.projectMissing) {
              toast.error('Save blocked: this project was deleted in another tab.');
            } else {
              toast.error('Failed to save project changes to local database.');
            }
          } else if (lastSavedSnapshotRef.current.projectId === targetProjectId) {
            lastSavedSnapshotRef.current = { projectId: targetProjectId, snapshot: saveRes.snapshot };
          }

          if (activePathMirrorRef.current === conflict.path && editorRef.current) {
            const model = editorRef.current.getModel();
            if (model && model.getValue() !== conflict.externalContent) {
              try {
                isExternalUpdateRef.current = true;
                model.setValue(conflict.externalContent);
              } finally {
                setTimeout(() => {
                  isExternalUpdateRef.current = false;
                }, 50);
              }
            }
          }

          onChangeFile(conflict.path, conflict.externalContent);
          const nextDirtyAfterExt = new Set(dirtyPathsMirrorRef.current);
          nextDirtyAfterExt.delete(conflict.path);
          dirtyPathsMirrorRef.current = nextDirtyAfterExt;
          setDirtyPaths(nextDirtyAfterExt);

          editorConflictService.resolveConflict(targetProjectId, conflict.path, 'use_external');
          setIsDiffMode(false);
          toast.success('Reverted to external filesystem version.');
        }
      } catch (err: unknown) {
        console.error('[VSCodeMode] Failed to resolve conflict (Use External):', err);
        editorConflictService.setConflictStatus(
          targetProjectId,
          conflict.path,
          'recovery_required',
          (err as Error)?.message,
        );
        toast.error(
          `Could not safely apply external changes: ${(err as Error)?.message || 'Storage error'}. Both versions remain preserved for recovery.`,
        );
      } finally {
        resolvingConflictsRef.current.delete(conflictKey);
      }
    },
    [onChangeFile, onDeleteFile, effectiveProjectId],
  );

  const isSplitActive = Boolean(splitActivePath && splitOpenPaths.length > 0);

  const openToSide = useCallback((path: string) => {
    setSplitOpenPaths((current) => {
      if (current.includes(path)) return current;
      if (current.length < MAX_TABS) return [...current, path];
      const evict = chooseEvictionTab(
        current,
        splitActivePathMirrorRef.current,
        dirtyPathsMirrorRef.current,
        MAX_TABS,
      );
      const next = evict ? current.filter((p) => p !== evict) : current.slice(1);
      return [...next, path];
    });
    setSplitActivePath(path);
  }, []);

  const performCloseSplitTab = useCallback((path: string) => {
    hasHydratedViewRef.current = true;
    const current = splitOpenPathsRef.current;
    const index = current.indexOf(path);
    const remaining = current.filter((item) => item !== path);
    setSplitOpenPaths(remaining);
    if (remaining.length === 0) {
      setSplitActivePath(null);
      clearGroupEditorRef('group-2');
      return;
    }
    if (splitActivePathMirrorRef.current === path) {
      const fallback = remaining[Math.min(Math.max(index, 0), remaining.length - 1)] ?? null;
      setSplitActivePath(fallback);
    }
  }, [clearGroupEditorRef]);

  const closeSplitTab = useCallback((path: string, event?: React.MouseEvent) => {
    event?.stopPropagation();
    const stillOpenInPrimary = openPathsRef.current.includes(path);
    if (stillOpenInPrimary) {
      performCloseSplitTab(path);
      return;
    }
    confirmAndClosePaths([path], () => performCloseSplitTab(path), `Close ${path.split('/').pop() ?? path}`);
  }, [confirmAndClosePaths, performCloseSplitTab]);

  const closeOtherTabs = useCallback(
    (groupId: string, keepPath: string) => {
      if (groupId === 'group-2') {
        const toClose = splitOpenPathsRef.current.filter((p) => p !== keepPath);
        if (toClose.length === 0) return;
        const unprotected = toClose.filter((p) => !openPathsRef.current.includes(p));
        confirmAndClosePaths(
          unprotected,
          () => {
            setSplitOpenPaths([keepPath]);
            setSplitActivePath(keepPath);
          },
          'Close Other Editors',
        );
      } else {
        const toClose = openPathsRef.current.filter((p) => p !== keepPath);
        if (toClose.length === 0) return;
        const unprotected = toClose.filter((p) => !splitOpenPathsRef.current.includes(p));
        confirmAndClosePaths(
          unprotected,
          () => {
            setOpenPaths([keepPath]);
            setActivePath(keepPath);
          },
          'Close Other Editors',
        );
      }
    },
    [confirmAndClosePaths],
  );

  const closeSplitPane = useCallback(() => {
    const splitPaths = splitOpenPathsRef.current;
    const unprotected = splitPaths.filter((p) => !openPathsRef.current.includes(p));
    confirmAndClosePaths(
      unprotected,
      () => {
        setSplitOpenPaths([]);
        setSplitActivePath(null);
        clearGroupEditorRef('group-2');
      },
      'Close Split Pane',
    );
  }, [clearGroupEditorRef, confirmAndClosePaths]);

  const moveTabToOtherPane = useCallback(
    (path: string, from: 'left' | 'right') => {
      if (from === 'left') {
        performClosePrimaryTab(path);
        openToSide(path);
      } else {
        performCloseSplitTab(path);
        openFile(path);
      }
    },
    [performClosePrimaryTab, openToSide, performCloseSplitTab, openFile],
  );

  const activeFileContentRef = useRef<string | undefined>(undefined);
  activeFileContentRef.current = activeFile?.content;

  const editorDisposablesRef = useRef<Array<{ dispose: () => void }>>([]);
  const tsNavDisposableRef = useRef<{ dispose: () => void } | null>(null);
  const syncTsNavProviders = useCallback((monaco: typeof monacoEditor | null) => {
    tsNavDisposableRef.current?.dispose();
    tsNavDisposableRef.current = null;
    if (!monaco) return;
    tsNavDisposableRef.current = registerTsSemanticNavigationProviders(monaco, {
      getProjectId: () => effectiveProjectIdRef.current,
      getProjectFiles: () => projectFilesMirrorRef.current,
    });
  }, []);
  useEffect(() => {
    if (monacoRef.current) {
      syncTsNavProviders(monacoRef.current);
    }
    return () => {
      for (const d of editorDisposablesRef.current) {
        try {
          d.dispose();
        } catch {
          // ignore
        }
      }
      editorDisposablesRef.current = [];
      tsNavDisposableRef.current?.dispose();
      tsNavDisposableRef.current = null;
    };
  }, [effectiveProjectId, syncTsNavProviders]);

  const handleEditorMount = useCallback<OnMount>(
    (editor, monaco) => {
      // Dispose any previous listeners attached for this editor instance to avoid duplicate subscriptions.
      for (const d of editorDisposablesRef.current) {
        try {
          d.dispose();
        } catch {
          // ignore
        }
      }
      editorDisposablesRef.current = [];

      editorRef.current = editor;
      monacoRef.current = monaco;
      syncTsNavProviders(monaco);
      lastFocusedEditorRef.current = 'primary';
      (window as unknown as { monaco?: unknown; currentEditor?: unknown }).monaco = monaco;
      (window as unknown as { monaco?: unknown; currentEditor?: unknown }).currentEditor = editor;

      editorDisposablesRef.current.push(
        editor.onDidFocusEditorWidget(() => {
          lastFocusedEditorRef.current = 'primary';
          (window as unknown as { currentEditor?: unknown }).currentEditor = editor;
        }),
      );
      if (typeof monaco.editor.registerEditorOpener === 'function') {
        editorDisposablesRef.current.push(
          monaco.editor.registerEditorOpener({
            openCodeEditor: (
              _source: monacoEditor.editor.ICodeEditor,
              resource: monacoEditor.Uri,
              selectionOrPosition?: monacoEditor.IRange | monacoEditor.IPosition,
            ) => {
              const uriStr = resource?.toString?.() ?? resource?.path ?? '';
              const currentProjectId = effectiveProjectIdRef.current;
              if (!uriStr || !isModelOwnedByProject(uriStr, currentProjectId)) {
                return false;
              }
              const parsed = parseProjectModelUriPath(uriStr);
              if (!parsed?.path) return false;
              const relPath = normalizeModelRelativePath(parsed.path);
              const line =
                selectionOrPosition && 'startLineNumber' in selectionOrPosition
                  ? selectionOrPosition.startLineNumber
                  : selectionOrPosition && 'lineNumber' in selectionOrPosition
                    ? selectionOrPosition.lineNumber
                    : 1;
              const col =
                selectionOrPosition && 'startColumn' in selectionOrPosition
                  ? selectionOrPosition.startColumn
                  : selectionOrPosition && 'column' in selectionOrPosition
                    ? selectionOrPosition.column
                    : 1;
              navigateToLocationRef.current(relPath, line, col);
              return true;
            },
          }),
        );
      }
      editorDisposablesRef.current.push(
        editor.onDidChangeModel(() => {
          const pending = pendingEditorRevealRef.current;
          if (!pending || pending.projectId !== effectiveProjectIdRef.current) return;
          const model = editor.getModel();
          if (!model || model.isDisposed?.()) return;
          const uriStr = model.uri?.toString?.() ?? model.uri?.path ?? '';
          const parsed = parseProjectModelUriPath(uriStr);
          if (
            isModelOwnedByProject(uriStr, pending.projectId) &&
            parsed &&
            normalizeModelRelativePath(parsed.path) === normalizeModelRelativePath(pending.path)
          ) {
            pendingEditorRevealRef.current = null;
            if (pendingNavTimerRef.current) {
              clearTimeout(pendingNavTimerRef.current);
              pendingNavTimerRef.current = null;
            }
            const pos = { lineNumber: pending.line, column: pending.column };
            requestAnimationFrame(() => {
              editor.revealPositionInCenter(pos, 0);
              editor.setPosition(pos);
              editor.focus();
            });
          }
        }),
      );
      editorDisposablesRef.current.push(
        editor.onDidChangeModelContent(() => {
          const p = activePathMirrorRef.current;
          const pos = editor.getPosition();
          if (p && pos) {
            lastEditLocationRef.current = { path: p, line: pos.lineNumber, column: pos.column };
            setHasLastEdit((prev) => (prev ? prev : true));
          }
        }),
      );

      setCursor({
        line: editor.getPosition()?.lineNumber ?? 1,
        column: editor.getPosition()?.column ?? 1,
      });
      editorDisposablesRef.current.push(
        editor.onDidChangeCursorPosition((event) => {
          const nextCursor = { line: event.position.lineNumber, column: event.position.column };
          setCursor(nextCursor);
          if (activePathMirrorRef.current) {
            workspaceSessionRegistry.saveCursor(effectiveProjectId, activePathMirrorRef.current, nextCursor);
          }
        }),
      );

      let markerSyncTimer: ReturnType<typeof setTimeout> | null = null;
      const updateMarkers = () => {
        try {
          const allMarkers = monaco.editor.getModelMarkers({});
          const projectMarkers = allMarkers.filter((m: { resource?: { toString?: () => string; path?: string } }) => {
            const uriStr = m.resource?.toString?.() ?? m.resource?.path ?? '';
            return isModelOwnedByProject(uriStr, effectiveProjectId);
          });
          diagnosticsService.setEditorMarkers(projectMarkers, effectiveProjectId);
          if (markerSyncTimer) clearTimeout(markerSyncTimer);
          markerSyncTimer = setTimeout(() => {
            markerSyncTimer = null;
            const currentItems = diagnosticsService.getState().items.filter((it) => it.source === 'editor');
            void import('../../services/debugLab/debugLabStore')
              .then((mod) =>
                mod.syncEditorTimelineMarkers(
                  effectiveProjectId,
                  currentItems.map((it) => ({
                    severity: it.severity,
                    message: it.message,
                    path: it.path,
                    line: it.line,
                    column: it.column,
                    code: it.code,
                  })),
                ),
              )
              .catch(() => {});
          }, 250);
        } catch (err) {
          console.warn('[VSCodeMode] Marker update warning:', err);
        }
      };
      updateMarkers();
      editorDisposablesRef.current.push(monaco.editor.onDidChangeMarkers(updateMarkers));
      editorDisposablesRef.current.push({
        dispose: () => {
          if (markerSyncTimer) {
            clearTimeout(markerSyncTimer);
            markerSyncTimer = null;
          }
        },
      });

      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, async () => {
        await persistWorkspaceNow();
      });

      ataService.registerMonaco(monaco);
      const initialContent = activeFileContentRef.current;
      if (initialContent) {
        ataService.acquireTypes(initialContent, 0);
      }
    },
    [effectiveProjectId, persistWorkspaceNow, syncTsNavProviders],
  );

  const handleSplitEditorMount = useCallback<OnMount>((editor) => {
    for (const d of splitEditorDisposablesRef.current) {
      try {
        d.dispose();
      } catch {
        // ignore
      }
    }
    splitEditorDisposablesRef.current = [];
    splitEditorRef.current = editor;
    splitEditorDisposablesRef.current.push(
      editor.onDidFocusEditorWidget(() => {
        lastFocusedEditorRef.current = 'split';
        (window as unknown as { currentEditor?: unknown }).currentEditor = editor;
      }),
      editor.onDidChangeModelContent(() => {
        const p = splitActivePathMirrorRef.current;
        const pos = editor.getPosition();
        if (p && pos) {
          lastEditLocationRef.current = { path: p, line: pos.lineNumber, column: pos.column };
          setHasLastEdit((prev) => (prev ? prev : true));
        }
      }),
    );
  }, []);

  const navigateToLocation = useCallback(
    (path: string, line?: number, column?: number) => {
      const targetLine = line ?? 1;
      const targetCol = column ?? 1;
      if (!isNavigatingHistoryRef.current) {
        const hist = navHistoryRef.current;
        if (hist.projectId !== effectiveProjectId) {
          hist.projectId = effectiveProjectId;
          hist.entries = [];
          hist.index = -1;
        }
        const curEd = getActiveMonacoEditor();
        const curPath =
          lastFocusedEditorRef.current === 'split'
            ? splitActivePathMirrorRef.current
            : activePathMirrorRef.current;
        const curPos = curEd?.getPosition();
        if (curPath && hist.entries.length === 0) {
          hist.entries.push({
            path: curPath,
            line: curPos?.lineNumber ?? 1,
            column: curPos?.column ?? 1,
          });
          hist.index = 0;
        }
        const nextEntry = { path, line: targetLine, column: targetCol };
        const top = hist.entries[hist.index];
        if (!top || top.path !== nextEntry.path || top.line !== nextEntry.line || top.column !== nextEntry.column) {
          hist.entries = hist.entries.slice(0, hist.index + 1);
          hist.entries.push(nextEntry);
          if (hist.entries.length > 50) hist.entries.shift();
          hist.index = hist.entries.length - 1;
          setNavHistoryRevision((r) => r + 1);
        }
      }

      if (pendingNavTimerRef.current) {
        clearTimeout(pendingNavTimerRef.current);
        pendingNavTimerRef.current = null;
      }
      if (line !== undefined) {
        const pending = {
          projectId: effectiveProjectId,
          path,
          line: targetLine,
          column: targetCol,
        };
        pendingEditorRevealRef.current = pending;
        const applyIfMatched = () => {
          const ed = editorRef.current;
          const model = ed?.getModel?.();
          if (!ed || !model || model.isDisposed?.()) return false;
          const uriStr = model.uri?.toString?.() ?? model.uri?.path ?? '';
          const parsed = parseProjectModelUriPath(uriStr);
          if (
            isModelOwnedByProject(uriStr, pending.projectId) &&
            parsed &&
            normalizeModelRelativePath(parsed.path) === normalizeModelRelativePath(pending.path)
          ) {
            if (pendingEditorRevealRef.current === pending) {
              pendingEditorRevealRef.current = null;
            }
            ed.revealPositionInCenter({ lineNumber: pending.line, column: pending.column }, 0);
            ed.setPosition({ lineNumber: pending.line, column: pending.column });
            ed.focus();
            return true;
          }
          return false;
        };
        openFile(path);
        if (!applyIfMatched()) {
          pendingNavTimerRef.current = setTimeout(() => {
            pendingNavTimerRef.current = null;
            if (pendingEditorRevealRef.current === pending) {
              applyIfMatched();
            }
          }, 120);
        }
      } else {
        pendingEditorRevealRef.current = null;
        openFile(path);
      }
    },
    [effectiveProjectId, getActiveMonacoEditor, openFile],
  );
  navigateToLocationRef.current = navigateToLocation;

  // Consume cross-project navigation target targeting this exact project.
  useEffect(() => {
    if (!pendingNavTarget || pendingNavTarget.projectId !== effectiveProjectId) return;
    const exists = project.files.some((f) => f.path === pendingNavTarget.path);
    if (exists) {
      navigateToLocation(pendingNavTarget.path, pendingNavTarget.line, pendingNavTarget.column);
    } else {
      toast.error(`File "${pendingNavTarget.path}" is no longer available in this project.`);
    }
    onConsumeNavTarget?.(pendingNavTarget.seq);
  }, [pendingNavTarget, effectiveProjectId, project.files, navigateToLocation, onConsumeNavTarget]);

  const openPaletteMode = useCallback((mode: CommandPaletteInitialMode) => {
    setCommandPaletteMode(mode);
    setIsCommandPaletteOpen(true);
  }, []);

  const openQuickOpen = useCallback(() => {
    openPaletteMode('files');
  }, [openPaletteMode]);

  const openCommandPalette = useCallback(() => {
    openPaletteMode('commands');
  }, [openPaletteMode]);

  const navigateHistory = useCallback(
    (delta: -1 | 1) => {
      const hist = navHistoryRef.current;
      if (hist.projectId !== effectiveProjectId || hist.entries.length === 0) return;
      const nextIdx = hist.index + delta;
      if (nextIdx < 0 || nextIdx >= hist.entries.length) return;
      hist.index = nextIdx;
      setNavHistoryRevision((r) => r + 1);
      const target = hist.entries[nextIdx];
      isNavigatingHistoryRef.current = true;
      try {
        navigateToLocation(target.path, target.line, target.column);
      } finally {
        isNavigatingHistoryRef.current = false;
      }
    },
    [effectiveProjectId, navigateToLocation],
  );

  const jumpToProblem = useCallback(
    (delta: 1 | -1) => {
      const items = diagnosticsService
        .getState()
        .items.filter((it) => it.path)
        .slice()
        .sort((a, b) => {
          const pathCmp = (a.path ?? '').localeCompare(b.path ?? '');
          if (pathCmp !== 0) return pathCmp;
          const lineCmp = (a.line ?? 1) - (b.line ?? 1);
          if (lineCmp !== 0) return lineCmp;
          return (a.column ?? 1) - (b.column ?? 1);
        });
      if (items.length === 0) {
        toast('No problems reported in this workspace.');
        return;
      }
      const nextIdx = (problemCursorRef.current + delta + items.length) % items.length;
      problemCursorRef.current = nextIdx;
      const item = items[nextIdx];
      if (item.path) {
        navigateToLocation(item.path, item.line ?? 1, item.column ?? 1);
      }
    },
    [navigateToLocation],
  );

  // Global keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore during IME composition
      if (e.isComposing || e.keyCode === 229) return;

      // Do not steal keys while typing in an open dialog modal (excluding the Preview-Only Mode backdrop itself).
      if (
        e.key !== 'Escape' &&
        typeof document !== 'undefined' &&
        Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).some(
          (el) => el.getAttribute('aria-label') !== 'Fullscreen Live Preview',
        )
      ) {
        return;
      }

      const activeEl = document.activeElement as HTMLElement | null;
      const inEditableNonMonaco = Boolean(
        activeEl &&
          (activeEl.tagName === 'INPUT' ||
            activeEl.tagName === 'TEXTAREA' ||
            activeEl.isContentEditable) &&
          !activeEl.closest('.monaco-editor'),
      );
      const inTerminal = Boolean(activeEl?.closest('.xterm'));

      // F1: Command Palette
      if (e.key === 'F1') {
        e.preventDefault();
        openCommandPalette();
        return;
      }

      // Alt+[ / Alt+]: Browser-safe Navigate Back / Forward (skip inside inputs/terminal)
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !inEditableNonMonaco && !inTerminal) {
        if (e.key === '[') {
          e.preventDefault();
          navigateHistory(-1);
          return;
        }
        if (e.key === ']') {
          e.preventDefault();
          navigateHistory(1);
          return;
        }
      }

      // F11: Full Screen
      if (e.key === 'F11') {
        e.preventDefault();
        if (!document.fullscreenElement) {
          document.documentElement.requestFullscreen().catch(() => {});
        } else {
          document.exitFullscreen().catch(() => {});
        }
        return;
      }

      // Ctrl/Cmd + Shift + P: Command Palette
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'P' || e.key === 'p')) {
        e.preventDefault();
        openCommandPalette();
        return;
      }

      // Ctrl/Cmd + P: Quick Open
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault();
        openQuickOpen();
        return;
      }

      // Ctrl/Cmd + B: Toggle Primary Sidebar
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'b' || e.key === 'B')) {
        e.preventDefault();
        setWorkbenchLayout((prev) => ({
          ...prev,
          primarySidebar: { ...prev.primarySidebar, visible: !prev.primarySidebar.visible },
        }));
        return;
      }

      // Ctrl/Cmd + J: Toggle Bottom Panel
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'j' || e.key === 'J')) {
        e.preventDefault();
        setWorkbenchLayout((prev) => ({
          ...prev,
          bottomPanel: { ...prev.bottomPanel, visible: !prev.bottomPanel.visible },
        }));
        return;
      }

      // Ctrl/Cmd + `: Toggle Terminal in Bottom Panel
      if ((e.ctrlKey || e.metaKey) && e.key === '`') {
        e.preventDefault();
        setWorkbenchLayout((prev) => ({
          ...prev,
          bottomPanel: {
            ...prev.bottomPanel,
            visible: prev.bottomPanel.visible && prev.bottomPanel.activeViewId === 'terminal' ? false : true,
            activeViewId: 'terminal',
          },
        }));
        return;
      }

      // Ctrl/Cmd + Shift + E: Focus Explorer (sole owner inside VS Code IDE)
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'E' || e.key === 'e')) {
        e.preventDefault();
        e.stopPropagation();
        setWorkbenchLayout((prev) => ({
          ...prev,
          primarySidebar: { ...prev.primarySidebar, visible: true, activeViewId: 'explorer' },
        }));
        return;
      }

      // Alt+Shift+R: Focus Runtimes Manager (browser-safe alternative to Ctrl+Shift+R)
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && (e.key === 'R' || e.key === 'r')) {
        e.preventDefault();
        setWorkbenchLayout((prev) => ({
          ...prev,
          primarySidebar: { ...prev.primarySidebar, visible: true, activeViewId: 'runtimes' },
        }));
        return;
      }

      // Ctrl/Cmd + Shift + F: Search
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'F' || e.key === 'f')) {
        e.preventDefault();
        setWorkbenchLayout((prev) => ({
          ...prev,
          primarySidebar: { ...prev.primarySidebar, visible: true, activeViewId: 'search' },
        }));
        return;
      }

      // Escape: Close mobile sidebar only when no dialog/listbox owns Escape
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !document.querySelector('[role="dialog"], [role="listbox"]')
      ) {
        if (typeof window !== 'undefined' && window.innerWidth < 768) {
          window.dispatchEvent(new CustomEvent('workbench:close-mobile-sidebar'));
        }
      }

      // Ctrl/Cmd + Shift + G: Source Control
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'G' || e.key === 'g')) {
        e.preventDefault();
        setWorkbenchLayout((prev) => ({
          ...prev,
          primarySidebar: { ...prev.primarySidebar, visible: true, activeViewId: 'source-control' },
        }));
        return;
      }

      // Ctrl/Cmd + Shift + X: Extensions & Packages
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'X' || e.key === 'x')) {
        e.preventDefault();
        setWorkbenchLayout((prev) => ({
          ...prev,
          primarySidebar: { ...prev.primarySidebar, visible: true, activeViewId: 'packages' },
        }));
        return;
      }

      // Ctrl/Cmd + G: Go to Line/Column
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'g' || e.key === 'G')) {
        e.preventDefault();
        openPaletteMode('line');
        return;
      }

      // Ctrl/Cmd + Shift + O: Go to Symbol in Editor
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'O' || e.key === 'o')) {
        e.preventDefault();
        openPaletteMode('symbol');
        return;
      }

      // Alt+Shift+D: Open Debug & Run Lab (browser-safe alternative to Ctrl+Shift+D)
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && (e.key === 'D' || e.key === 'd')) {
        e.preventDefault();
        setDebugLabInitialTab('timeline');
        setIsDebugLabOpen(true);
        return;
      }

      // Ctrl/Cmd + ,: Open Settings / Preferences
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key === ',') {
        e.preventDefault();
        setIsSettingsOpen(true);
        return;
      }

      // Ctrl/Cmd + S: Save file
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        void persistWorkspaceNow();
        return;
      }

      // Ctrl/Cmd + W: Close current tab in focused editor group
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 'w' || e.key === 'W')) {
        if (lastFocusedEditorRef.current === 'split' && splitActivePath) {
          e.preventDefault();
          closeSplitTab(splitActivePath);
          return;
        }
        if (activePath) {
          e.preventDefault();
          closeTab(activePath);
          return;
        }
      }

      // Ctrl/Cmd + \: Split Editor
      if ((e.ctrlKey || e.metaKey) && e.key === '\\') {
        e.preventDefault();
        if (isSplitActive) {
          closeSplitPane();
        } else {
          const other =
            openPaths.find((p) => p !== activePath) ||
            project.files.find((f) => f.path !== activePath)?.path ||
            activePath;
          if (other) openToSide(other);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    openCommandPalette,
    openQuickOpen,
    openPaletteMode,
    navigateHistory,
    jumpToProblem,
    isSplitActive,
    openPaths,
    activePath,
    project.files,
    openToSide,
    closeSplitPane,
    closeSplitTab,
    splitActivePath,
    closeTab,
    persistWorkspaceNow,
  ]);

  const submitFiles = useCallback(
    async (files: File[]) => {
      if (!onAddImport || files.length === 0) return;
      await onAddImport({ files });
    },
    [onAddImport],
  );

  const handleExplorerDrop = useCallback(
    (event: React.DragEvent) => {
      if (!onAddImport || !carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      setIsExplorerDropTarget(false);
      const collected = collectTransfer(event.dataTransfer);
      void onAddImport(collected);
    },
    [onAddImport],
  );

  const handleExplorerDragOver = useCallback(
    (event: React.DragEvent) => {
      if (!onAddImport || !carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'copy';
      setIsExplorerDropTarget(true);
    },
    [onAddImport],
  );

  const activePreview = useMemo(() => {
    if (currentTrustPolicy.requiresConsent || !currentTrustPolicy.canAutoStart) return null;
    if (startupCoordinatorState.projectId === effectiveProjectId && startupCoordinatorState.explicitlyStopped &&
        !startupCoordinatorState.targets.some((target) =>
          !target.explicitlyStopped && (target.stage === 'ready' || target.stage === 'running') &&
          target.previewUrl === webcontainer.serverUrl)) return null;
    if (!webcontainer.serverUrl) return null;
    return {
      port: webcontainer.serverPort ?? 5173,
      label: `WebContainer (Port ${webcontainer.serverPort ?? 5173})`,
      url: webcontainer.serverUrl,
    };
  }, [
    currentTrustPolicy.requiresConsent,
    currentTrustPolicy.canAutoStart,
    startupCoordinatorState.projectId,
    startupCoordinatorState.explicitlyStopped,
    startupCoordinatorState.targets,
    effectiveProjectId,
    webcontainer.serverUrl,
    webcontainer.serverPort,
  ]);

  const staticPreviewBundle = useMemo(() => {
    if (detectedNativeRuntime) return { srcDoc: null, sourceMap: null };
    if (currentTrustPolicy.requiresConsent || !currentTrustPolicy.canAutoStart) {
      return { srcDoc: null, sourceMap: null };
    }
    if (activePreview?.url) return { srcDoc: null, sourceMap: null };
    if (webcontainer.runtimeError?.recoverable === false && webcontainer.runtimeError?.phase !== 'boot') {
      return { srcDoc: null, sourceMap: null };
    }
    if (webcontainerService.hasNpmManifest(project.files, project.dependencies, project.projectType)) {
      return { srcDoc: null, sourceMap: null };
    }
    if (!isStaticPreviewable(project.files, project.projectType)) {
      return { srcDoc: null, sourceMap: null };
    }
    if (
      webcontainerService.isSupported() &&
      webcontainer.startupStage !== 'error' &&
      webcontainer.startupStage !== 'idle'
    ) {
      return { srcDoc: null, sourceMap: null };
    }
    return buildInstrumentedStaticFallbackSrcDoc(
      project.files,
      effectiveProjectId || 'default-project',
      'index.html',
      project.projectType === 'plain' ? externalLibraries : [],
      previewDeterminismShims[effectiveProjectId] || '',
    );
  }, [
    effectiveProjectId,
    previewDeterminismShims,
    currentTrustPolicy.requiresConsent,
    currentTrustPolicy.canAutoStart,
    activePreview?.url,
    project.files,
    project.dependencies,
    project.projectType,
    externalLibraries,
    webcontainer.startupStage,
    webcontainer.runtimeError?.recoverable,
    webcontainer.runtimeError?.phase,
    detectedNativeRuntime,
  ]);
  const staticFallbackDoc = staticPreviewBundle.srcDoc;
  const visualEditSourceMap = staticPreviewBundle.sourceMap;

  // Clear visual edit session whenever active project switches or preview becomes cross-origin.
  useEffect(() => {
    setSelectedVisualElement(null);
    setStagedVisualStyles({});
    setPendingVisualProposal(null);
    setVisualEditSessionId(`ve-sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);
  }, [effectiveProjectId]);

  useEffect(() => {
    if (!isVisualEditOpen || activePreview?.url || !staticFallbackDoc || !visualEditSourceMap) {
      const win = previewIframeRef.current?.contentWindow;
      if (win) {
        try {
          win.postMessage(
            { channel: VISUAL_EDIT_CHANNEL, version: VISUAL_EDIT_VERSION, type: 'inspect-disable' },
            '*',
          );
        } catch {
          // ignore cross-origin or detached iframe
        }
      }
      return;
    }

    const iframeEl = previewIframeRef.current;
    const expectedWin = iframeEl?.contentWindow ?? null;
    const settings = loadVisualEditSettings();
    const enableProbe = () => {
      const w = previewIframeRef.current?.contentWindow;
      if (!w) return;
      try {
        w.postMessage(
          {
            channel: VISUAL_EDIT_CHANNEL,
            version: VISUAL_EDIT_VERSION,
            type: 'inspect-enable',
            projectId: effectiveProjectId,
            sessionId: visualEditSessionId,
            revision: visualEditSourceMap.revision,
            highlightColor: settings.highlightColor,
          },
          '*',
        );
      } catch {
        // ignore detached iframe
      }
    };

    enableProbe();
    const retryTimer = window.setTimeout(enableProbe, 350);

    const onMsg = (ev: MessageEvent) => {
      const currentWin = previewIframeRef.current?.contentWindow ?? expectedWin;
      const check = validateVisualEditMessage(
        { source: ev.source, origin: ev.origin, data: ev.data },
        {
          expectedSource: currentWin,
          expectedOrigin: 'null',
          expectedProjectId: effectiveProjectId,
          expectedSessionId: visualEditSessionId,
          expectedRevision: visualEditSourceMap.revision,
        },
      );
      if (!check.ok) return;
      if (check.message.type === 'inspect-exited') {
        setIsVisualEditOpen(false);
        return;
      }
      setSelectedVisualElement({
        projectId: check.message.projectId,
        sessionId: check.message.sessionId,
        revision: check.message.revision,
        ...check.message.element,
      });
      setStagedVisualStyles({});
    };

    window.addEventListener('message', onMsg);
    return () => {
      window.clearTimeout(retryTimer);
      window.removeEventListener('message', onMsg);
      const w = iframeEl?.contentWindow ?? expectedWin;
      if (w) {
        try {
          w.postMessage(
            { channel: VISUAL_EDIT_CHANNEL, version: VISUAL_EDIT_VERSION, type: 'revert-staged' },
            '*',
          );
          w.postMessage(
            { channel: VISUAL_EDIT_CHANNEL, version: VISUAL_EDIT_VERSION, type: 'inspect-disable' },
            '*',
          );
        } catch {
          // ignore
        }
      }
    };
  }, [isVisualEditOpen, activePreview?.url, staticFallbackDoc, visualEditSourceMap, effectiveProjectId, visualEditSessionId]);

  useEffect(() => {
    const broadcastVerifiedDevServer = () => {
      if (!activePreview?.url) {
        livePreviewChannel.broadcastServerOffline({
          projectId: effectiveProjectId,
          sessionEpoch: webcontainer.sessionEpoch,
        });
        return;
      }
      const hostOrigin = typeof window !== 'undefined' ? window.location.origin : null;
      const provenance = evaluatePreviewProvenance(
        activePreview.url,
        webcontainerService.getVerifiedPreviewOrigins(),
        hostOrigin,
      );
      livePreviewChannel.broadcastDevServer(activePreview.url, activePreview.port, activePreview.label, {
        projectId: effectiveProjectId,
        sessionEpoch: webcontainer.sessionEpoch,
        originVerified: provenance.allowed,
      });
    };

    broadcastVerifiedDevServer();

    return livePreviewChannel.subscribe((incoming) => {
      if (incoming.type !== 'preview_sync_request') return;
      if (incoming.projectId && incoming.projectId !== effectiveProjectId) return;
      if (activePreview?.url) {
        broadcastVerifiedDevServer();
      }
    });
  }, [activePreview?.url, activePreview?.port, activePreview?.label, effectiveProjectId, webcontainer.sessionEpoch]);

  const handleOpenInNewTab = useCallback(() => {
    if (!activePreview?.url) {
      if (
        webcontainer.startupStage === 'installing' ||
        webcontainer.startupStage === 'booting' ||
        webcontainer.startupStage === 'starting_server'
      ) {
        toast('Development server is still starting. Please wait for it to be ready.');
      } else {
        toast.error('Development server is not running. Start the dev server before opening preview.');
      }
      return;
    }

    try {
      const hostOrigin = typeof window !== 'undefined' ? window.location.origin : null;
      const provenance = evaluatePreviewProvenance(
        activePreview.url,
        webcontainerService.getVerifiedPreviewOrigins(),
        hostOrigin,
      );
      if (!provenance.allowed) {
        toast.error(provenance.reason || 'Preview URL rejected by provenance check.');
        return;
      }
      livePreviewChannel.broadcastDevServer(activePreview.url, activePreview.port, activePreview.label, {
        projectId: effectiveProjectId,
        sessionEpoch: webcontainer.sessionEpoch,
        originVerified: provenance.allowed,
      });
      const urlParam = encodeURIComponent(activePreview.url);
      const portParam = encodeURIComponent(String(activePreview.port));
      const projectParam = effectiveProjectId ? `&projectId=${encodeURIComponent(effectiveProjectId)}` : '';
      const popoutUrl = `/preview-popout?url=${urlParam}&port=${portParam}${projectParam}`;
      const newWin = window.open(popoutUrl, '_blank', 'noopener,noreferrer');
      if (!newWin && typeof window !== 'undefined') {
        const directWin = window.open(activePreview.url, '_blank');
        if (!directWin) {
          toast.error('Popup window was blocked by browser. Please allow popups for this site.');
        }
      }
    } catch (err) {
      console.error('[OpenInNewTab] Failed to open new tab:', err);
      toast.error('Could not open preview in new tab.');
    }
  }, [activePreview, webcontainer.startupStage, effectiveProjectId, webcontainer.sessionEpoch]);

  const handleReloadPreview = useCallback(async () => {
    if (!webcontainer.serverUrl || webcontainer.startupStage !== 'ready') {
      if (
        webcontainer.startupStage === 'installing' ||
        webcontainer.startupStage === 'booting' ||
        webcontainer.startupStage === 'starting_server'
      ) {
        toast('Development server is still starting. Please wait for it to be ready.');
      } else {
        toast.error('Development server is not running. Please start or restart the dev server.');
      }
      return;
    }

    if (isReloadingPreview) return;
    setIsReloadingPreview(true);
    setPreviewLoadError(null);

    try {
      livePreviewChannel.broadcastReload({
        projectId: effectiveProjectId,
        sessionEpoch: webcontainer.sessionEpoch,
      });
      const targetIframe = isPreviewFullscreen
        ? fullscreenIframeRef.current
        : previewIframeRef.current;

      if (targetIframe) {
        await previewReloadService.reloadPreview(targetIframe, {
          serverUrl: activePreview?.url,
          timeoutMs: 350,
        });
      }
    } catch (err) {
      console.warn('[VSCodeMode] Preview reload warning:', err);
    } finally {
      setTimeout(() => {
        setIsReloadingPreview(false);
      }, 400);
    }
  }, [webcontainer.serverUrl, webcontainer.startupStage, isReloadingPreview, isPreviewFullscreen, activePreview?.url, effectiveProjectId, webcontainer.sessionEpoch]);

  const handleIframeLoad = useCallback(() => {
    webcontainerService.setPreviewStatus('ready');
    projectStartupCoordinator.notifyPreviewReady(effectiveProjectIdRef.current);
    setPreviewLoadError(null);
    setPreviewRevision((n) => n + 1);
  }, []);

  const handleIframeError = useCallback(() => {
    webcontainerService.setPreviewStatus('error', 'Unable to render live preview.');
    setPreviewLoadError('Unable to render live preview. Check that the dev server is responding.');
  }, []);

  const handleTogglePreviewWidth = useCallback(() => {
    setWorkbenchLayout((prev) => {
      const isExpanded = prev.secondarySidebar.width > 600;
      const targetWidth = isExpanded ? 450 : Math.min(Math.floor((typeof window !== 'undefined' ? window.innerWidth : 1440) * 0.65), 1050);
      return {
        ...prev,
        secondarySidebar: {
          ...prev.secondarySidebar,
          width: targetWidth,
          visible: true,
        },
      };
    });
  }, []);

  const enterPreviewOnlyMode = useCallback(() => {
    const ed = editorRef.current;
    const pos = ed?.getPosition?.();
    const sel = ed?.getSelection?.();
    const scrollTop = typeof ed?.getScrollTop === 'function' ? ed.getScrollTop() : undefined;
    const scrollLeft = typeof ed?.getScrollLeft === 'function' ? ed.getScrollLeft() : undefined;
    if (pos) {
      savedPreviewCursorRef.current = {
        lineNumber: pos.lineNumber,
        column: pos.column,
        selection: sel
          ? {
              startLineNumber: sel.startLineNumber,
              startColumn: sel.startColumn,
              endLineNumber: sel.endLineNumber,
              endColumn: sel.endColumn,
            }
          : null,
        scrollTop,
        scrollLeft,
      };
    }
    setIsPreviewFullscreen(true);
  }, []);

  const exitPreviewOnlyMode = useCallback(() => {
    setIsPreviewFullscreen(false);
    const saved = savedPreviewCursorRef.current;
    window.requestAnimationFrame(() => {
      const ed = editorRef.current;
      if (saved && ed) {
        if (saved.selection && typeof ed.setSelection === 'function') {
          ed.setSelection(saved.selection);
        } else {
          ed.setPosition?.({ lineNumber: saved.lineNumber, column: saved.column });
        }
        if (typeof saved.scrollTop === 'number' && typeof ed.setScrollTop === 'function') {
          ed.setScrollTop(saved.scrollTop);
        }
        if (typeof saved.scrollLeft === 'number' && typeof ed.setScrollLeft === 'function') {
          ed.setScrollLeft(saved.scrollLeft);
        }
        if (!saved.scrollTop && saved.scrollTop !== 0) {
          ed.revealPositionInCenterIfOutsideViewport?.({
            lineNumber: saved.lineNumber,
            column: saved.column,
          });
        }
      }
      ed?.focus?.();
    });
  }, []);

  // Reset Preview-Only Mode on project switch so Project A overlay never masks Project B
  useEffect(() => {
    setIsPreviewFullscreen(false);
    savedPreviewCursorRef.current = null;
  }, [effectiveProjectId]);

  // Capture F8 / Shift+F8 before Monaco's built-in marker action so menu & keyboard share identical problem ordering.
  useEffect(() => {
    const handleProblemKeyCapture = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key !== 'F8' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (
        typeof document !== 'undefined' &&
        Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).some(
          (el) => el.getAttribute('aria-label') !== 'Fullscreen Live Preview',
        )
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      jumpToProblem(e.shiftKey ? -1 : 1);
    };
    window.addEventListener('keydown', handleProblemKeyCapture, true);
    return () => window.removeEventListener('keydown', handleProblemKeyCapture, true);
  }, [jumpToProblem]);

  // Alt+P toggles Preview-Only Mode (#56) preserving file, cursor & unsaved buffers
  useEffect(() => {
    const handlePreviewShortcut = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        if (isPreviewFullscreen) {
          exitPreviewOnlyMode();
        } else {
          enterPreviewOnlyMode();
        }
      }
    };
    window.addEventListener('keydown', handlePreviewShortcut, true);
    return () => window.removeEventListener('keydown', handlePreviewShortcut, true);
  }, [isPreviewFullscreen, enterPreviewOnlyMode, exitPreviewOnlyMode]);

  useEffect(() => {
    if (!isPreviewFullscreen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      // Do not close Preview-Only Mode when a nested modal/dialog is open above it.
      if (
        isCommandPaletteOpen ||
        isDesignLabOpenRef.current ||
        isVisualRegressionOpenRef.current ||
        isDebugLabOpenRef.current ||
        isSnippetManagerOpenRef.current ||
        isExternalLibraryManagerOpenRef.current ||
        isStorageLabOpenRef.current ||
        isProjectToolsOpenRef.current ||
        isDataToolsOpenRef.current ||
        isPerfToolsOpenRef.current ||
        isExportShareOpenRef.current ||
        pendingVisualProposal
      ) {
        return;
      }
      const openDialog = Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).some(
        (el) => el.getAttribute('aria-label') !== 'Fullscreen Live Preview',
      );
      if (openDialog) return;
      e.preventDefault();
      exitPreviewOnlyMode();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isPreviewFullscreen, exitPreviewOnlyMode, isCommandPaletteOpen, pendingVisualProposal]);

  const monacoOptions = useMemo(
    () => ({
      fontFamily,
      fontSize: workbenchLayout.settings.fontSize || fontSize,
      lineHeight: workbenchLayout.settings.lineHeight || 20,
      minimap: { enabled: workbenchLayout.settings.minimap },
      automaticLayout: true,
      scrollBeyondLastLine: false,
      tabSize: workbenchLayout.settings.tabSize || 2,
      bracketPairColorization: { enabled: true },
      guides: {
        bracketPairs: true,
        indentation: true,
      },
      formatOnPaste: true,
      formatOnType: true,
      parameterHints: { enabled: true },
      quickSuggestions: { other: true, comments: false, strings: true },
      suggestOnTriggerCharacters: true,
      acceptSuggestionOnEnter: 'on' as const,
      tabCompletion: 'on' as const,
      // Restored in QA-FOLLOWUP-04 after upgrading monaco-editor 0.52.2 -> 0.58.0,
      // which handles WordHighlighter runDelayer.trigger() cancellations via
      // `.catch(onUnexpectedError)` and fixes word-highlighter memory leaks.
      // Scoped to 'singleFile' to prevent cross-file/project bleed.
      occurrencesHighlight: 'singleFile' as const,
      wordWrap: (workbenchLayout.settings.wordWrap ? 'on' : 'off') as 'on' | 'off',
    }),
    [fontFamily, fontSize, workbenchLayout.settings],
  );

  const activeLanguage = activeFile ? monacoLanguageForPath(activeFile.path) : null;
  const hasFiles = project.files.length > 0;

  const runtimeActionPendingRef = useRef(false);

  const handleReloadPageWithConfirm = useCallback(() => {
    if (dirtyPathsMirrorRef.current.size > 0) {
      const ok = window.confirm(
        `You have ${dirtyPathsMirrorRef.current.size} unsaved file(s). Save your work first, or continue reloading to reset the WebContainer runtime?`
      );
      if (!ok) return;
    }
    window.location.reload();
  }, []);

  const handleRetryBoot = useCallback(async () => {
    if (runtimeActionPendingRef.current) return;
    const trustPolicy = evaluateProjectTrust(effectiveProjectId, project.files);
    if (!trustPolicy.canAutoStart || trustPolicy.requiresConsent) {
      setIsTrustDialogOpen(true);
      return;
    }
    runtimeActionPendingRef.current = true;
    try {
      const container = await webcontainerService.retryBoot();
      if (!webcontainerService.isProjectMounted(effectiveProjectId)) {
        await webcontainerService.mountProject(
          project.files,
          project.dependencies,
          project.projectType,
          effectiveProjectId,
        );
        mountedProjectIdRef.current = effectiveProjectId;
      } else {
        await webcontainerService.flushFileSync();
      }
      await runManagedProjectStartup({
        container,
        files: project.files,
        dependencies: project.dependencies,
        projectType: project.projectType,
        targetProjectId: effectiveProjectId,
        mode: 'manual_start',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(msg);
    } finally {
      runtimeActionPendingRef.current = false;
    }
  }, [effectiveProjectId, project.files, project.dependencies, project.projectType, runManagedProjectStartup, evaluateProjectTrust]);

  const handleStartDevServer = useCallback(async () => {
    if (runtimeActionPendingRef.current) return;
    if (!hasFiles) {
      toast('Nothing to serve — load or create project files first.');
      return;
    }
    const trustPolicy = evaluateProjectTrust(effectiveProjectId, project.files);
    if (!trustPolicy.canAutoStart || trustPolicy.requiresConsent) {
      setIsTrustDialogOpen(true);
      return;
    }
    runtimeActionPendingRef.current = true;
    try {
      openTerminal();
      const { webcontainer: wcDriver, nativeRuntime: nativeDriver } = buildCoordinatorDrivers();
      await projectStartupCoordinator.start({
        projectId: effectiveProjectId,
        files: project.files,
        dependencies: project.dependencies,
        projectType: project.projectType,
        trustLevel: trustLevelRef.current,
        importSource: importSourceRef.current
          ? {
              repoFullName: importSourceRef.current.repoFullName,
              commitSha: importSourceRef.current.commitSha,
            }
          : undefined,
        trigger: 'manual-start',
        ignoreResourceRecommendation: true,
        webcontainer: wcDriver,
        nativeRuntime: nativeDriver,
        evaluateTrust: (pid, files) => evaluateProjectTrust(pid, files),
        onRequireTrustPrompt: () => setIsTrustDialogOpen(true),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(msg);
    } finally {
      runtimeActionPendingRef.current = false;
    }
  }, [hasFiles, openTerminal, project.files, project.dependencies, project.projectType, effectiveProjectId, buildCoordinatorDrivers, evaluateProjectTrust]);

  // MR-06: Subscribe to IDE Runtime Bridge + passively hydrate/scan workspace (zero runtime boot)
  useEffect(() => {
    const unsub = defaultIdeRuntimeBridge.subscribe(() => {
      setRuntimeTick((t) => t + 1);
    });
    return unsub;
  }, []);

  useEffect(() => {
    defaultIdeRuntimeBridge.attachPersistenceHooks({
      onPersistFile: async (pid, entry) => {
        if (!pid || pid !== effectiveProjectIdRef.current) return;
        const target = captureSyncTarget(pid);
        // Editor-origin writes already flow through App's snapshot-diffing autosave
        // (saveProjectFiles with savedFilesRef). Bypassing savedFilesRef here leaves
        // orphaned records in IndexedDB when a file is renamed or deleted before debounce settles.
        if (entry.updatedByOrigin === 'editor') return;
        const currentFiles = projectFilesMirrorRef.current;
        const nextFiles: ProjectFile[] = currentFiles.some((f) => f.path === entry.path)
          ? currentFiles.map((f) => (f.path === entry.path ? { ...f, content: entry.content } : f))
          : [...currentFiles, { path: entry.path, content: entry.content, language: 'javascript' }];
        await saveProjectFiles(pid, nextFiles, snapshotOf(currentFiles)).catch(() => {});
        if (!isSyncTargetCurrent(target)) return;
        onChangeFile(entry.path, entry.content, target.pid);
      },
      onDeleteFile: async (pid, path) => {
        if (!pid || pid !== effectiveProjectIdRef.current) return;
        const target = captureSyncTarget(pid);
        const currentFiles = projectFilesMirrorRef.current;
        const nextFiles = currentFiles.filter((f) => f.path !== path);
        await saveProjectFiles(pid, nextFiles, snapshotOf(currentFiles)).catch(() => {});
        if (!isSyncTargetCurrent(target)) return;
      },
    });
    defaultIdeRuntimeBridge.registerDirtyBufferFlusher(effectiveProjectId, async () => {
      handleFlushEditor?.();
    });
  }, [effectiveProjectId, onChangeFile, handleFlushEditor, captureSyncTarget, isSyncTargetCurrent]);

  useEffect(() => {
    defaultIdeRuntimeBridge.hydrateWorkspace(effectiveProjectId, project.files);
    defaultIdeRuntimeBridge.scanAndResolve({
      projectId: effectiveProjectId,
      files: project.files,
      sourceKind: importSource ? 'github' : 'local',
      trustLevel,
    });
  }, [effectiveProjectId, project.files, importSource, trustLevel]);

  const runtimeSnapshot = useMemo(
    () => defaultIdeRuntimeBridge.getSnapshot(effectiveProjectId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [effectiveProjectId, runtimeTick],
  );

  const handleScanWorkspaceRuntimes = useCallback(() => {
    setIsRuntimeScanning(true);
    setRuntimePanelError(null);
    try {
      defaultIdeRuntimeBridge.scanAndResolve({
        projectId: effectiveProjectId,
        files: project.files,
        sourceKind: importSource ? 'github' : 'local',
        trustLevel,
      });
    } catch (err) {
      setRuntimePanelError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRuntimeScanning(false);
    }
  }, [effectiveProjectId, project.files, importSource, trustLevel]);

  const handleRunRuntimeTarget = useCallback(
    async (targetId: string, options?: { engineId?: string; experimentalConfirmed?: boolean }) => {
      setBusyRuntimeTargetId(targetId);
      setRuntimePanelError(null);
      try {
        const targetRes = runtimeSnapshot.resolution?.targets.find((t) => t.targetId === targetId);
        const chosenEngine = options?.engineId ?? targetRes?.selectedEngineId ?? undefined;
        const customMount =
          chosenEngine === 'webcontainer'
            ? {
                syncWrite: async (relPath: string, content: string) => {
                  await webcontainerService.writeFile(relPath, content, effectiveProjectId);
                },
                syncDelete: async (relPath: string) => {
                  await webcontainerService.deleteFile(relPath);
                },
                syncRename: async (oldRel: string, newRel: string) => {
                  await webcontainerService.renameFile(oldRel, newRel);
                },
              }
            : undefined;

        const session = await defaultIdeRuntimeBridge.runTarget({
          projectId: effectiveProjectId,
          targetId,
          files: project.files,
          engineId: chosenEngine,
          trustLevel,
          importSource: importSource
            ? { repoFullName: importSource.repoFullName, commitSha: importSource.commitSha }
            : undefined,
          experimentalConfirmed: options?.experimentalConfirmed,
          customMountProjection: customMount,
        });
        setActiveTerminalSessionId(session.sessionId);
        if (chosenEngine === 'webcontainer' && targetRes?.kind === 'dev-server') {
          await handleStartDevServer();
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setRuntimePanelError(msg);
        if (err instanceof RuntimeError &&
            (err.code === 'EXECUTION_DENIED_UNTRUSTED' || err.code === 'EXECUTION_DENIED_CONSENT_STALE')) {
          setIsTrustDialogOpen(true);
        } else {
          toast.error(msg);
        }
      } finally {
        setBusyRuntimeTargetId(null);
      }
    },
    [
      effectiveProjectId,
      project.files,
      trustLevel,
      importSource,
      runtimeSnapshot.resolution,
      handleStartDevServer,
    ],
  );

  const handleStopIdleRuntimes = useCallback(async () => {
    const [bridgeStopped, planStopped] = await Promise.all([
      defaultIdeRuntimeBridge.stopIdle(),
      projectStartupCoordinator.stopIdleTargets(effectiveProjectId),
    ]);
    const total = bridgeStopped.length + planStopped.length;
    toast(total > 0 ? `Stopped ${total} idle runtime(s).` : 'No idle runtimes to stop.');
  }, [effectiveProjectId]);

  const handleStopAllRuntimes = useCallback(async () => {
    projectStartupCoordinator.markStopped(effectiveProjectId);
    if (devServerManager.getState().projectId === effectiveProjectId &&
        (devServerManager.isRunning(effectiveProjectId) || devServerManager.isStarting(effectiveProjectId))) {
      if (!(await devServerManager.stop())) {
        toast.error(devServerManager.getState().error || 'Could not stop the development server.');
        return;
      }
    }
    await projectStartupCoordinator.stopAllTargets(effectiveProjectId);
    nativeRuntimeManager.disposeProject(effectiveProjectId);
    await defaultIdeRuntimeBridge.stopAll(effectiveProjectId);
    for (const session of terminalSessionManager.listSessions(effectiveProjectId)) {
      defaultTerminalRouter.unregisterSession(session.id);
    }
    terminalSessionManager.teardownForProject(effectiveProjectId);
    terminalProfileSessionStore.teardownProject(effectiveProjectId);
    toast('Stopped all active runtimes.');
  }, [effectiveProjectId]);

  const handleClearRuntimeCache = useCallback(async (engineId?: string) => {
    const removed = await defaultIdeRuntimeBridge.clearRuntimeCache(engineId);
    toast(`Cleared ${removed} cached runtime asset entry(s).`);
  }, []);

  const handleOpenRuntimesPanel = useCallback(() => {
    setWorkbenchLayout((prev) => ({
      ...prev,
      primarySidebar: { ...prev.primarySidebar, visible: true, activeViewId: 'runtimes' },
    }));
  }, []);

  const handleInstallDependencies = useCallback(async () => {
    if (runtimeActionPendingRef.current) return;
    if (!hasFiles) {
      toast('Nothing to install — load or create project files first.');
      return;
    }
    const trustPolicy = evaluateProjectTrust(effectiveProjectId, project.files);
    if (!trustPolicy.canAutoInstall || trustPolicy.requiresConsent) {
      setIsTrustDialogOpen(true);
      return;
    }
    runtimeActionPendingRef.current = true;
    try {
      openTerminal();
      const { webcontainer: wcDriver, nativeRuntime: nativeDriver } = buildCoordinatorDrivers();
      const result = await projectStartupCoordinator.start({
        projectId: effectiveProjectId,
        files: project.files,
        dependencies: project.dependencies,
        projectType: project.projectType,
        trustLevel: trustLevelRef.current,
        importSource: importSourceRef.current
          ? {
              repoFullName: importSourceRef.current.repoFullName,
              commitSha: importSourceRef.current.commitSha,
            }
          : undefined,
        trigger: 'install-only',
        ignoreResourceRecommendation: true,
        webcontainer: wcDriver,
        nativeRuntime: nativeDriver,
        evaluateTrust: (pid, files) => evaluateProjectTrust(pid, files),
        onRequireTrustPrompt: () => setIsTrustDialogOpen(true),
      });
      if (result.stage === 'ready') {
        toast.success('Dependencies installed successfully.');
      } else if (result.error) {
        toast.error(result.error.message);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(msg);
    } finally {
      runtimeActionPendingRef.current = false;
    }
  }, [hasFiles, openTerminal, project.files, project.dependencies, project.projectType, effectiveProjectId, buildCoordinatorDrivers, evaluateProjectTrust]);

  const handleRestartDevServer = useCallback(async () => {
    if (runtimeActionPendingRef.current) return;
    if (isGuestSession) {
      toast('WebContainer dev server is disabled in disposable guest sessions. Static live preview is active.');
      return;
    }
    if (!hasFiles) {
      toast('Nothing to restart — load or create project files first.');
      return;
    }
    const trustPolicy = evaluateProjectTrust(effectiveProjectId, project.files);
    if (!trustPolicy.canAutoStart || trustPolicy.requiresConsent) {
      setIsTrustDialogOpen(true);
      return;
    }
    runtimeActionPendingRef.current = true;
    try {
      openTerminal();
      const container = await webcontainerService.boot();
      if (webcontainerService.isProjectMounted(effectiveProjectId)) {
        await webcontainerService.flushFileSync();
      } else {
        await webcontainerService.mountProject(
          project.files,
          project.dependencies,
          project.projectType,
          effectiveProjectId,
        );
        mountedProjectIdRef.current = effectiveProjectId;
      }

      await runManagedProjectStartup({
        container,
        files: project.files,
        dependencies: project.dependencies,
        projectType: project.projectType,
        targetProjectId: effectiveProjectId,
        mode: 'restart',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(msg);
    } finally {
      runtimeActionPendingRef.current = false;
    }
  }, [openTerminal, hasFiles, project.files, project.dependencies, project.projectType, effectiveProjectId, runManagedProjectStartup, evaluateProjectTrust, isGuestSession]);

  const handleNewTerminal = useCallback(async () => {
    const trust = evaluateProjectTrust(effectiveProjectId, project.files);
    if (!trust.canAutoStart || trust.requiresConsent) {
      setIsTrustDialogOpen(true);
      return;
    }
    openTerminal();
    try {
      await webcontainerService.boot();
      if (webcontainerService.getActiveProjectId() !== effectiveProjectId) return;
      if (!webcontainerService.isProjectMounted(effectiveProjectId)) {
        await webcontainerService.mountProject(project.files, project.dependencies, project.projectType, effectiveProjectId);
      }
      if (webcontainerService.getActiveProjectId() !== effectiveProjectId) return;
      const session = await webcontainerService.createTerminalSession({ projectId: effectiveProjectId });
      if (webcontainerService.getActiveProjectId() !== effectiveProjectId) {
        terminalSessionManager.closeSession(session.id);
        return;
      }
      terminalSessionManager.setActiveSessionId(session.id);
      setActiveTerminalSessionId(session.id);
    } catch (err) {
      toast.error(`Terminal unavailable: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [effectiveProjectId, evaluateProjectTrust, openTerminal, project.files, project.dependencies, project.projectType]);

  const handleToggleSplitTerminal = useCallback(async () => {
    openTerminal();
    const splitId = terminalSessionManager.getSplitSessionId();
    if (splitId && terminalSessionManager.getSession(splitId)?.projectId === effectiveProjectId) {
      terminalSessionManager.setSplitSessionId(null);
    } else {
      const sessions = terminalSessionManager.listSessions(effectiveProjectId);
      let activeId = terminalSessionManager.getActiveSessionId();
      if (!sessions.some((s) => s.id === activeId)) {
        await handleNewTerminal();
        activeId = terminalSessionManager.getActiveSessionId();
      }
      if (webcontainerService.getActiveProjectId() !== effectiveProjectId) return;
      const other = sessions.find((s) => s.id !== activeId);
      if (other) {
        terminalSessionManager.setSplitSessionId(other.id);
      } else {
        try {
          const session = await webcontainerService.createTerminalSession({ projectId: effectiveProjectId });
          if (webcontainerService.getActiveProjectId() !== effectiveProjectId) {
            terminalSessionManager.closeSession(session.id);
            return;
          }
          terminalSessionManager.setSplitSessionId(session.id);
        } catch (err) {
          toast.error(`Split terminal unavailable: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  }, [openTerminal, effectiveProjectId, handleNewTerminal]);

  const handleResetContainer = useCallback(() => {
    if (isGuestSession) {
      toast('WebContainer remount is disabled in disposable guest sessions.');
      return;
    }
    if (!hasFiles) {
      toast('Nothing to remount — load or create project files first.');
      return;
    }
    void webcontainerService
      .mountProject(project.files, project.dependencies, project.projectType, effectiveProjectId)
      .then((mounted) => {
        if (!mounted || fileOperationProjectRef.current !== activeProjectId) return;
        mountedProjectIdRef.current = effectiveProjectId;
        const trustPolicy = evaluateProjectTrust(effectiveProjectId, project.files);
        if (!trustPolicy.canAutoStart || trustPolicy.requiresConsent) {
          toast('Filesystem remounted (execution paused until project is trusted).');
          return;
        }
        if (
          webcontainerService.hasNpmManifest(project.files) ||
          isStaticPreviewable(project.files, project.projectType)
        ) {
          webcontainerService.requestRestart('Container reset');
          toast.success('WebContainer virtual filesystem remounted');
        } else {
          toast('Filesystem remounted — no package.json or static HTML, staying idle.');
        }
      });
  }, [hasFiles, project.files, project.dependencies, project.projectType, activeProjectId, effectiveProjectId, evaluateProjectTrust, isGuestSession]);

  const handleCloudSync = useCallback(async () => {
    if (isGuestSession) {
      toast.error('Cloud sync is disabled in disposable guest sessions. Use Save as New Project first.');
      return;
    }
    if (!authUser) {
      toast.error('Sign in with GitHub to save projects to Private Cloud.');
      return;
    }
    if (!activeProjectId) {
      toast.error('No active project to sync.');
      return;
    }

    setIsCloudSyncing(true);
    const toastId = toast.loading('Syncing project to Private Cloud...');
    try {
      // 1. Flush any in-flight Monaco editor edits into file set before saving
      let filesToSync = project.files;
      if (activePath && editorRef.current) {
        const currentModel = editorRef.current.getModel();
        if (currentModel) {
          const currentText = currentModel.getValue();
          filesToSync = filesToSync.map((f) =>
            f.path === activePath ? { ...f, content: currentText } : f
          );
        }
      }

      const previousSnapshot =
        lastSavedSnapshotRef.current.projectId === activeProjectId
          ? lastSavedSnapshotRef.current.snapshot
          : null;
      const syncSaveRes = await saveProjectFiles(activeProjectId, filesToSync, previousSnapshot);
      if (!syncSaveRes.persisted) {
        if (syncSaveRes.conflicts && syncSaveRes.conflicts.length > 0) {
          toast.error(
            `Cloud sync blocked: ${syncSaveRes.conflicts.join(', ')} changed in another tab. Reload to resolve before syncing.`,
            { id: toastId },
          );
        } else if (syncSaveRes.projectMissing) {
          toast.error('Cloud sync blocked: this project was deleted in another tab.', { id: toastId });
        } else {
          toast.error('Could not save local changes before syncing to Private Cloud.', { id: toastId });
        }
        return;
      }
      if (lastSavedSnapshotRef.current.projectId === activeProjectId) {
        lastSavedSnapshotRef.current = { projectId: activeProjectId, snapshot: syncSaveRes.snapshot };
      }
      await webcontainerService.flushFileSync();

      const existing = await getCloudProject(activeProjectId);
      const attemptId = crypto.randomUUID().slice(0, 8);
      let updated;
      if (existing) {
        updated = await saveProjectToCloud(existing.id, filesToSync, {
          expectedRevision: existing.cloud_revision,
          name: projectName,
          attemptId,
          isPrivateRepo: Boolean(importSourceRef.current?.isPrivate),
        });
        setCloudRevision(updated.cloud_revision);
        toast.success(`Synced "${projectName}" to Private Cloud (Rev ${updated.cloud_revision}).`, {
          id: toastId,
        });
      } else {
        updated = await createCloudProject({
          name: projectName,
          project_type: 'react',
          editor_style: 'vscode',
          entry: 'index.html',
          files: filesToSync,
          isPrivateRepo: Boolean(importSourceRef.current?.isPrivate),
        });
        setCloudRevision(updated.cloud_revision);
        toast.success(`Saved "${projectName}" to Private Cloud (Rev 1).`, {
          id: toastId,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to sync to Private Cloud.';
      toast.error(msg, { id: toastId });
    } finally {
      setIsCloudSyncing(false);
    }
  }, [authUser, activeProjectId, activePath, project.files, projectName, isGuestSession]);

  // Render view content for any dockable container
  const renderViewContent = useCallback(
    (viewId: ViewId, containerId: ContainerId): React.ReactNode => {
      switch (viewId) {
        case 'explorer':
          return (
            <div className="flex h-full w-full flex-col overflow-hidden bg-[#181818] text-[#cccccc] font-sans select-none">
              {/* Explorer Action Header (35px) */}
              <div className="flex h-[35px] shrink-0 items-center justify-between border-b border-[#2b2b2b] px-3 select-none bg-[#181818]">
                <span className="text-[11px] font-bold tracking-wider uppercase text-[#858585]">
                  Explorer
                </span>
                <div className="flex items-center gap-0.5">
                  <Tooltip label="New File" side="bottom">
                    <button
                      type="button"
                      onClick={() => treeRef.current?.startNewFile()}
                      aria-label="New File"
                      data-testid="explorer-new-file"
                      className="flex h-6 w-6 items-center justify-center rounded-[2px] text-[#cccccc] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
                    >
                      <Codicon name="new-file" className="text-[13px]" />
                    </button>
                  </Tooltip>
                  <Tooltip label="New Folder" side="bottom">
                    <button
                      type="button"
                      onClick={() => treeRef.current?.startNewFolder()}
                      aria-label="New Folder"
                      data-testid="explorer-new-folder"
                      className="flex h-6 w-6 items-center justify-center rounded-[2px] text-[#cccccc] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
                    >
                      <Codicon name="new-folder" className="text-[13px]" />
                    </button>
                  </Tooltip>
                  <Tooltip label="Collapse All Folders" side="bottom">
                    <button
                      type="button"
                      onClick={() => treeRef.current?.collapseAll()}
                      aria-label="Collapse All Folders"
                      data-testid="explorer-collapse-all"
                      className="flex h-6 w-6 items-center justify-center rounded-[2px] text-[#cccccc] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
                    >
                      <Codicon name="collapse-all" className="text-[13px]" />
                    </button>
                  </Tooltip>
                  <Tooltip label="Load Folder from Disk" side="bottom">
                    <button
                      type="button"
                      onClick={() => folderInputRef.current?.click()}
                      aria-label="Load Folder"
                      data-testid="explorer-load-folder"
                      className="flex h-6 w-6 items-center justify-center rounded-[2px] text-[#cccccc] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
                    >
                      <Codicon name="folder-opened" className="text-[13px]" />
                    </button>
                  </Tooltip>
                </div>
              </div>

              {/* Accordion List */}
              <div
                className="min-h-0 flex-1 overflow-y-auto"
                data-testid="vscode-explorer-scroll"
                onDragOver={handleExplorerDragOver}
                onDragLeave={() => setIsExplorerDropTarget(false)}
                onDrop={handleExplorerDrop}
              >
                {/* INFO Accordion */}
                <div className="border-b border-[#2b2b2b]">
                  <button
                    type="button"
                    onClick={() => setIsInfoOpen(!isInfoOpen)}
                    className="flex h-[22px] w-full items-center gap-1.5 px-2 text-left text-[11px] font-bold tracking-wider text-[#cccccc] hover:bg-[#2a2d2e] uppercase select-none cursor-pointer"
                  >
                    <Codicon
                      name="chevron-right"
                      className={`text-[12px] text-[#858585] transition-transform duration-100 ${
                        isInfoOpen ? 'rotate-90 text-[#cccccc]' : ''
                      }`}
                    />
                    <span>Info</span>
                  </button>
                  {isInfoOpen && (
                    <div className="px-5 py-2 text-[11px] text-[#858585] space-y-1 bg-[#1f1f1f]">
                      <p><span className="text-[#858585]">Framework:</span> React + Vite</p>
                      <p><span className="text-[#858585]">Runtime:</span> In-Browser WebContainer</p>
                      <p><span className="text-[#858585]">Files:</span> {project.files.length} loaded</p>
                      <p><span className="text-[#858585]">Cost:</span> $0.00 (Local-First Compute)</p>
                    </div>
                  )}
                </div>

                {/* PROJECT_NAME Accordion (Contains FileTreeView) */}
                <div className="border-b border-[#2b2b2b]">
                  <button
                    type="button"
                    onClick={() => setIsProjectRootOpen(!isProjectRootOpen)}
                    className="flex h-[22px] w-full items-center gap-1.5 px-2 text-left text-[11px] font-bold tracking-wider text-[#cccccc] hover:bg-[#2a2d2e] uppercase select-none cursor-pointer"
                  >
                    <Codicon
                      name="chevron-right"
                      className={`text-[12px] text-[#858585] transition-transform duration-100 ${
                        isProjectRootOpen ? 'rotate-90 text-[#cccccc]' : ''
                      }`}
                    />
                    <span className="truncate">{projectName}</span>
                    <span className="ml-auto rounded-[2px] bg-[#2a2d2e] px-1 text-[10px] text-[#858585] font-mono">
                      {project.files.length}
                    </span>
                  </button>

                  {isProjectRootOpen && (
                    <FileTreeView
                      ref={treeRef}
                      files={project.files}
                      folders={project.folders}
                      activePath={activePath}
                      dirtyPaths={dirtyPaths}
                      onOpen={openFile}
                      onOpenToSide={openToSide}
                      onCreateFile={handleCreateFile}
                      onCreateFolder={handleCreateFolder}
                      onRename={handleRenameFile}
                      onDelete={handleDeleteFile}
                      onDuplicate={handleDuplicateFile}
                      onOpenTimeline={(p) => handleOpenTimelineForPath(p)}
              onRunFileInRuntime={(filePath) => {
                openTerminal();
                requestAnimationFrame(() => {
                  window.dispatchEvent(
                    new CustomEvent('gb-coder:terminal-run-file', { detail: { filePath } }),
                  );
                });
              }}
                      onCopyToProject={
                        openProjectTabs.length > 1
                          ? (p) => setCopySourcePath(p)
                          : undefined
                      }
                    />
                  )}
                </div>

                {/* OUTLINE Accordion */}
                <div className="border-b border-[#2b2b2b]">
                  <button
                    type="button"
                    onClick={() => setIsOutlineOpen(!isOutlineOpen)}
                    className="flex h-[22px] w-full items-center gap-1.5 px-2 text-left text-[11px] font-bold tracking-wider text-[#cccccc] hover:bg-[#2a2d2e] uppercase select-none cursor-pointer"
                  >
                    <Codicon
                      name="chevron-right"
                      className={`text-[12px] text-[#858585] transition-transform duration-100 ${
                        isOutlineOpen ? 'rotate-90 text-[#cccccc]' : ''
                      }`}
                    />
                    <span>Outline</span>
                  </button>
                  {isOutlineOpen && (
                    <div className="px-5 py-2 text-[11px] text-[#858585] italic bg-[#1f1f1f]">
                      {activePath ? `Active symbol structure: ${activePath}` : 'No symbols to display'}
                    </div>
                  )}
                </div>

                {/* TIMELINE Accordion */}
                <div className="border-b border-[#2b2b2b]">
                  <button
                    type="button"
                    data-testid="explorer-timeline-accordion"
                    onClick={() => setIsTimelineOpen(!isTimelineOpen)}
                    className="flex h-[22px] w-full items-center gap-1.5 px-2 text-left text-[11px] font-bold tracking-wider text-[#cccccc] hover:bg-[#2a2d2e] uppercase select-none cursor-pointer"
                  >
                    <Codicon
                      name="chevron-right"
                      className={`text-[12px] text-[#858585] transition-transform duration-100 ${
                        isTimelineOpen ? 'rotate-90 text-[#cccccc]' : ''
                      }`}
                    />
                    <span>Timeline</span>
                  </button>
                  {isTimelineOpen && isGuestSession && (
                    <div
                      data-testid="guest-timeline-disabled"
                      className="px-3 py-3 text-[11px] text-[#858585] bg-[#1f1f1f]"
                    >
                      File Timeline is disabled in disposable guest sessions so temporary edits are not saved to permanent browser storage.
                    </div>
                  )}
                  {isTimelineOpen && !isGuestSession && (
                    <LazyChunkBoundary
                      key={`timeline-boundary-${effectiveProjectId}-${timelineChunkAttempt}`}
                      label="File Timeline"
                      variant="panel"
                      testId="timeline-chunk-error"
                      onRetry={() => setTimelineChunkAttempt((n) => n + 1)}
                      onClose={() => setIsTimelineOpen(false)}
                    >
                      <Suspense
                        fallback={
                          <div
                            data-testid="file-timeline-loading"
                            className="px-3 py-3 text-[11px] text-[#858585] bg-[#1f1f1f]"
                          >
                            Loading timeline...
                          </div>
                        }
                      >
                        <LazyFileTimelinePanel
                          key={effectiveProjectId}
                          projectId={effectiveProjectId}
                          activePath={activePath}
                          overridePath={timelineOverridePath}
                          isActiveFileDirty={Boolean(activePath && dirtyPaths.has(activePath))}
                          onSelectRevision={(targetPath, revision, allRevisions) => {
                            setTimelineDiffState({
                              filePath: targetPath,
                              revision,
                              allRevisions,
                            });
                          }}
                          onOpenProjectTimeMachine={() => setIsSnapshotsOpen(true)}
                        />
                      </Suspense>
                    </LazyChunkBoundary>
                  )}
                </div>
              </div>
            </div>
          );

        case 'code-assist':
          return (
            <CodeAssistPanel
              project={project}
              projectId={effectiveProjectId}
              activePath={activePath ?? undefined}
              getEditorContent={(filePath) => {
                if (activePathMirrorRef.current === filePath && editorRef.current) return editorRef.current.getValue();
                return projectFilesMirrorRef.current.find((f) => f.path === filePath)?.content;
              }}
              isEditorDirty={(filePath) => {
                const clean = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
                return dirtyPathsMirrorRef.current.has(clean) || dirtyPathsMirrorRef.current.has(filePath);
              }}
              onApplyFiles={handleApplyCodeAssistFiles}
              currentContainer={containerId === 'secondary_sidebar' ? 'secondary_sidebar' : 'primary_sidebar'}
              onToggleContainer={() => {
                const targetContainer: 'primary_sidebar' | 'secondary_sidebar' =
                  containerId === 'secondary_sidebar' ? 'primary_sidebar' : 'secondary_sidebar';
                setWorkbenchLayout((prev) =>
                  moveAssistToContainer(prev, targetContainer, lastNonAssistLeftViewRef.current)
                );
              }}
              onClose={() => {
                const activeContainer: 'primary_sidebar' | 'secondary_sidebar' =
                  containerId === 'secondary_sidebar' ? 'secondary_sidebar' : 'primary_sidebar';
                setWorkbenchLayout((prev) =>
                  closeCodeAssist(prev, activeContainer, lastNonAssistLeftViewRef.current)
                );
              }}
            />
          );

        case 'search':
          return (
            <WorkspaceSearchPanel
              files={project.files}
              activePath={activePath}
              projectId={effectiveProjectId}
              openSearchTargets={openSearchTargets}
              onNavigateToLocation={navigateToLocation}
              onNavigateToProjectLocation={onNavigateToProjectLocation}
              onChangeFile={handleChange}
            />
          );

        case 'source-control':
          if (isGuestSession) {
            return (
              <div
                data-testid="guest-git-disabled"
                className="p-4 text-xs text-content-secondary"
              >
                <p className="font-medium text-content-primary">Git Source Control Unavailable</p>
                <p className="mt-1">
                  Git repositories, history, and remote credentials are disabled inside disposable guest sessions. Save as a new project to use Git.
                </p>
              </div>
            );
          }
          return (
            <GitSourceControlPanel
              projectId={effectiveProjectId}
              files={project.files}
              dirtyPaths={dirtyPaths}
              activePath={activePath}
              onOpenFile={openFile}
              onFilesChanged={handleGitFilesChanged}
              onFlushEditor={handleFlushEditor}
            />
          );

        case 'database':
          if (isGuestSession) {
            return (
              <div
                data-testid="guest-database-disabled"
                className="p-4 text-xs text-content-secondary"
              >
                <p className="font-medium text-content-primary">Local Database Studio Unavailable</p>
                <p className="mt-1">
                  Persistent local databases are disabled inside disposable guest sessions to prevent temporary data from entering permanent browser storage.
                </p>
              </div>
            );
          }
          return (
            <React.Suspense fallback={<div className="p-3 text-xs opacity-70">Loading Database Studio...</div>}>
              <LazyDatabasePanel projectId={effectiveProjectId} />
            </React.Suspense>
          );

        case 'runtimes':
          return (
            <RuntimeManagerPanel
              snapshot={runtimeSnapshot}
              coordinatorSnapshot={startupCoordinatorState}
              isScanning={isRuntimeScanning}
              isBusyTargetId={busyRuntimeTargetId}
              errorMessage={runtimePanelError}
              onStartPlanTarget={(targetId) => {
                void projectStartupCoordinator.startTarget(effectiveProjectId, targetId, {
                  explicitUser: true,
                  ignoreResourceRecommendation: true,
                });
              }}
              onStopPlanTarget={(targetId) => {
                void projectStartupCoordinator.stopTarget(effectiveProjectId, targetId);
              }}
              onRestartPlanTarget={(targetId) => {
                void projectStartupCoordinator.restartTarget(effectiveProjectId, targetId);
              }}
              onRetryPlanTarget={(targetId) => {
                void projectStartupCoordinator.retryTarget(effectiveProjectId, targetId);
              }}
              onCancelPlanTarget={(targetId) => {
                projectStartupCoordinator.cancelTarget(effectiveProjectId, targetId);
              }}
              onToggleRetainPlanTarget={(targetId, retained) => {
                projectStartupCoordinator.setTargetRetained(effectiveProjectId, targetId, retained);
              }}
              onStartAllEligible={() => {
                void projectStartupCoordinator.startAllEligible(effectiveProjectId);
              }}
              onSelectPrimaryPlanTarget={(targetId) => {
                void projectStartupCoordinator.selectPrimaryTarget(effectiveProjectId, targetId, {
                  persist: true,
                });
              }}
              onSelectPreviewPort={(port) => {
                devServerManager.selectPort(port);
                defaultPreviewRouter.selectActive(effectiveProjectId, `${effectiveProjectId}:wc:${port}`);
                setWorkbenchLayout((prev) => showLivePreview(prev));
              }}
              onOpenRuntimeSettings={() => setIsSettingsOpen(true)}
              onInspectTargetDiagnostics={(targetId) =>
                projectStartupCoordinator.getTargetDiagnostics(effectiveProjectId, targetId)
              }
              onSyncDependenciesNow={(targetId, opts) => {
                void dependencySyncCoordinator.syncNow({
                  projectId: effectiveProjectId,
                  targetId,
                  files: projectFilesMirrorRef.current,
                  approveTrust: opts?.approveTrust,
                  confirmReinit: opts?.confirmReinit,
                  context: buildDependencySyncContextRef.current(),
                });
              }}
              onCancelDependencySync={(targetId) => {
                dependencySyncCoordinator.cancelTarget(effectiveProjectId, targetId);
              }}
              onOpenManifest={(manifestPath) => openFile(manifestPath)}
              hasSessionForTarget={(targetId) =>
                terminalSessionManager
                  .listSessions(effectiveProjectId)
                  .some((s) => s.targetId === targetId) ||
                terminalProfileSessionStore
                  .listProjectSessions(effectiveProjectId)
                  .some((s) => s.targetId === targetId)
              }
              onOpenTargetConsole={(targetId, runtimeId, options) => {
                openTerminal();
                const profileId =
                  runtimeId === 'webcontainer'
                    ? 'node'
                    : runtimeId.startsWith('native:')
                      ? runtimeId.slice('native:'.length)
                      : 'output';
                requestAnimationFrame(() => {
                  window.dispatchEvent(
                    new CustomEvent('gb-coder:terminal-open-profile', {
                      detail: {
                        targetId,
                        profileId,
                        split: options?.split ?? false,
                        focusExisting: options?.focusExisting ?? false,
                      },
                    }),
                  );
                });
              }}
              onScanWorkspace={handleScanWorkspaceRuntimes}
              onRunTarget={(targetId, options) => {
                void handleRunRuntimeTarget(targetId, options);
              }}
              onStopTarget={(targetId) => {
                void defaultIdeRuntimeBridge.stopTarget(effectiveProjectId, targetId);
              }}
              onRestartSession={(sessionId) => {
                void defaultIdeRuntimeBridge.restartSession(sessionId).catch((err) => {
                  const msg = err instanceof Error ? err.message : String(err);
                  setRuntimePanelError(msg);
                  toast.error(msg);
                });
              }}
              onInterruptSession={(sessionId) => {
                void defaultIdeRuntimeBridge.interruptSession(sessionId);
              }}
              onSelectOverride={({ subprojectId, targetId, engineId }) => {
                defaultIdeRuntimeBridge.selectRuntimeOverride({
                  projectId: effectiveProjectId,
                  subprojectId,
                  targetId,
                  engineId,
                  files: project.files,
                  trustLevel,
                });
              }}
              onResetPreference={({ subprojectId, targetId }) => {
                defaultIdeRuntimeBridge.resetRuntimePreference({
                  projectId: effectiveProjectId,
                  subprojectId,
                  targetId,
                  files: project.files,
                  trustLevel,
                });
              }}
              onApproveTrust={() => {
                defaultIdeRuntimeBridge.approveProjectTrust(effectiveProjectId, project.files);
                toast.success('Project trust approved for browser-only execution.');
              }}
              onClearCache={(engineId) => {
                void handleClearRuntimeCache(engineId);
              }}
              onStopIdle={() => {
                void handleStopIdleRuntimes();
              }}
              onStopAll={() => {
                void handleStopAllRuntimes();
              }}
              onResolveConflict={(conflictId, strategy, manualContent) => {
                void defaultIdeRuntimeBridge.resolveFileConflict(conflictId, strategy, manualContent);
              }}
              terminalEntries={(sessionId) => defaultTerminalRouter.getEntries(sessionId)}
              activeTerminalSessionId={activeTerminalSessionId}
              onSelectTerminalSession={(sessionId) => {
                setActiveTerminalSessionId(sessionId);
                try {
                  defaultTerminalRouter.selectSession(sessionId);
                } catch {
                  // Ignore stale session selection
                }
              }}
              onSendTerminalInput={(sessionId, input) => {
                void defaultTerminalRouter.sendInput(sessionId, input);
              }}
              onInterruptTerminal={(sessionId) => {
                void defaultTerminalRouter.interrupt(sessionId);
              }}
              projectFiles={project.files}
              onRunTestsInTerminal={(cmd) => {
                setWorkbenchLayout((prev) => ({
                  ...prev,
                  bottomPanel: { ...prev.bottomPanel, visible: true, activeViewId: 'terminal' },
                }));
                const targetSession = activeTerminalSessionId || defaultTerminalRouter.listSessions()[0]?.sessionId;
                if (targetSession) {
                  void defaultTerminalRouter.sendInput(targetSession, `${cmd}\r`);
                }
              }}
            />
          );

        case 'packages':
          return (
            <div className="flex h-full w-full flex-col overflow-hidden bg-[var(--sidebar)]">
              <DependenciesPanel
                project={project}
                projectId={effectiveProjectId}
                resolvedPackages={[]}
                unresolvedPackages={[]}
                isResolving={false}
                onPin={(name, ver) => {
                  if (project.dependencies) {
                    project.dependencies[name] = ver;
                  }
                }}
                onUnpin={(name) => {
                  if (project.dependencies) {
                    delete project.dependencies[name];
                  }
                }}
                onClose={() => {
                  setWorkbenchLayout((prev) => ({
                    ...prev,
                    primarySidebar: { ...prev.primarySidebar, activeViewId: 'explorer' },
                  }));
                }}
                onOpenManifest={(manifestPath) => openFile(manifestPath)}
                onOpenSettings={() => setIsSettingsOpen(true)}
                onChangeFile={(path, content) => {
                  const target = captureSyncTarget();
                  if (!isSyncTargetCurrent(target)) return;
                  onChangeFile(path, content, target.pid);
                  syncScopedFile(path, content, target);
                  const nextFiles = projectFilesMirrorRef.current.map((f) =>
                    f.path === path ? { ...f, content } : f,
                  );
                  projectFilesMirrorRef.current = nextFiles;
                  dependencySyncCoordinator.notifyFilesChanged({
                    projectId: target.pid,
                    changedPaths: [path],
                    files: nextFiles,
                    origin: 'package-ui',
                    context: buildDependencySyncContextRef.current(),
                  });
                }}
              />
            </div>
          );

        case 'preview':
          return (
            <WorkbenchLivePreview
              key={effectiveProjectId}
              activePreview={activePreview}
              staticFallbackDoc={staticFallbackDoc}
              activeProjectId={activeProjectId || (project as { id?: string }).id || null}
              sessionEpoch={webcontainerService.getSessionEpoch()}
              webcontainerState={webcontainer}
              deviceViewport={deviceViewport}
              setDeviceViewport={setDeviceViewport}
              isReloadingPreview={isReloadingPreview}
              onReloadPreview={handleReloadPreview}
              onOpenInNewTab={handleOpenInNewTab}
              previewLoadError={previewLoadError}
              copiedUrl={copiedUrl}
              setCopiedUrl={setCopiedUrl}
              previewIframeRef={previewIframeRef}
              onIframeLoad={handleIframeLoad}
              onIframeError={handleIframeError}
              onOpenTerminal={openTerminal}
              onStartDevServer={handleStartDevServer}
              onInstallDependencies={handleInstallDependencies}
              onRestartDevServer={handleRestartDevServer}
              onRetryBoot={handleRetryBoot}
              onReloadPage={handleReloadPageWithConfirm}
              coordinatorSnapshot={startupCoordinatorState}
              onCancelStartup={() => {
                projectStartupCoordinator.cancel(effectiveProjectId, 'Startup cancelled by user.');
                if (devServerManager.isStarting(effectiveProjectId)) {
                  void devServerManager.stop();
                }
              }}
              onRetryFailedStage={() => {
                const { webcontainer: wcDriver, nativeRuntime: nativeDriver } = buildCoordinatorDrivers();
                void projectStartupCoordinator.retry(effectiveProjectId, {
                  files: project.files,
                  dependencies: project.dependencies,
                  projectType: project.projectType,
                  webcontainer: wcDriver,
                  nativeRuntime: nativeDriver,
                  evaluateTrust: (pid, files) => evaluateProjectTrust(pid, files),
                  onRequireTrustPrompt: () => setIsTrustDialogOpen(true),
                });
              }}
              onStartManually={() => void handleStartDevServer()}
              onSelectTarget={(targetId) => {
                const { webcontainer: wcDriver, nativeRuntime: nativeDriver } = buildCoordinatorDrivers();
                void projectStartupCoordinator.start({
                  projectId: effectiveProjectId,
                  files: project.files,
                  dependencies: project.dependencies,
                  projectType: project.projectType,
                  trustLevel: trustLevelRef.current,
                  importSource: importSourceRef.current
                    ? {
                        repoFullName: importSourceRef.current.repoFullName,
                        commitSha: importSourceRef.current.commitSha,
                      }
                    : undefined,
                  targetId,
                  trigger: 'manual-start',
                  ignoreResourceRecommendation: true,
                  webcontainer: wcDriver,
                  nativeRuntime: nativeDriver,
                  evaluateTrust: (pid, files) => evaluateProjectTrust(pid, files),
                  onRequireTrustPrompt: () => setIsTrustDialogOpen(true),
                });
              }}
              onOpenRuntimeSettings={() => setIsSettingsOpen(true)}
              onOpenRestrictedMode={() => {
                runtimeTrustRegistry.revokeConsent(effectiveProjectId);
                setTrustRevision((n) => n + 1);
                setIsTrustDialogOpen(false);
                toast('Opened in Restricted Mode (edit-only).');
              }}
              onMaximizeWidth={handleTogglePreviewWidth}
              onFullscreen={enterPreviewOnlyMode}
              onOpenWebsiteAudit={() => setIsWebsiteAuditOpen(true)}
              onOpenVisualRegression={() => setIsVisualRegressionOpen(true)}
              isVisualEditActive={isVisualEditOpen}
              onToggleVisualEdit={() => setIsVisualEditOpen((v) => !v)}
              visualEditPanel={
                isVisualEditOpen ? (
                  <Suspense fallback={null}>
                    <VisualStyleInspectorPanel
                      projectId={effectiveProjectId}
                      sourceMap={visualEditSourceMap}
                      files={project.files}
                      selectedElement={selectedVisualElement}
                      stagedStyles={stagedVisualStyles}
                      settings={loadVisualEditSettings()}
                      isCrossOriginUnsupported={Boolean(activePreview?.url) || !staticFallbackDoc}
                      onSelectAncestorMarker={(markerId) => {
                        previewIframeRef.current?.contentWindow?.postMessage(
                          {
                            channel: VISUAL_EDIT_CHANNEL,
                            version: VISUAL_EDIT_VERSION,
                            type: 'select-marker',
                            projectId: effectiveProjectId,
                            sessionId: visualEditSessionId,
                            markerId,
                          },
                          '*',
                        );
                      }}
                      onStageStyle={(prop, value) => {
                        const next = { ...stagedVisualStyles, [prop]: value };
                        setStagedVisualStyles(next);
                        const settings = loadVisualEditSettings();
                        if (settings.liveStagedPreview && selectedVisualElement) {
                          const safeMap = sanitizeStagedStyleMap({ [prop]: value });
                          previewIframeRef.current?.contentWindow?.postMessage(
                            {
                              channel: VISUAL_EDIT_CHANNEL,
                              version: VISUAL_EDIT_VERSION,
                              type: 'stage-styles',
                              projectId: effectiveProjectId,
                              sessionId: visualEditSessionId,
                              markerId: selectedVisualElement.markerId,
                              styles: safeMap,
                            },
                            '*',
                          );
                        }
                      }}
                      onRevertStaged={() => {
                        setStagedVisualStyles({});
                        previewIframeRef.current?.contentWindow?.postMessage(
                          {
                            channel: VISUAL_EDIT_CHANNEL,
                            version: VISUAL_EDIT_VERSION,
                            type: 'revert-staged',
                          },
                          '*',
                        );
                      }}
                      onReviewDiff={(proposal) => setPendingVisualProposal(proposal)}
                      onJumpToSource={(filePath, line, column) => navigateToLocation(filePath, line, column)}
                      onClearSelection={() => {
                        setSelectedVisualElement(null);
                        setStagedVisualStyles({});
                      }}
                      onExit={() => {
                        setIsVisualEditOpen(false);
                        setSelectedVisualElement(null);
                        setStagedVisualStyles({});
                      }}
                    />
                  </Suspense>
                ) : null
              }
              trustRequired={currentTrustPolicy.requiresConsent}
              trustReason={currentTrustPolicy.reason}
              onReviewTrust={() => setIsTrustDialogOpen(true)}
              nativeRuntimeActive={Boolean(detectedNativeRuntime) && !activePreview?.url}
              nativeRuntimeState={nativeRuntimeState}
              projectFiles={project.files}
              activeFilePath={activePath}
              onRunNative={(req?: NativeExecutionRequest) => {
                void (async () => {
                  const snap = nativeRuntimeManager.getSnapshot();
                  if (snap.status === 'initializing' || snap.status === 'running') return;
                  const needsActivation =
                    Boolean(detectedNativeRuntime) &&
                    (snap.status === 'idle' ||
                      snap.status === 'error' ||
                      snap.projectId !== effectiveProjectId ||
                      snap.runtimeId !== detectedNativeRuntime);
                  if (needsActivation && detectedNativeRuntime) {
                    await nativeRuntimeManager.activateProject({
                      projectId: effectiveProjectId,
                      runtimeId: detectedNativeRuntime,
                      files: projectFilesMirrorRef.current,
                      trustLevel: trustLevelRef.current,
                      importSource: importSourceRef.current,
                      autoRun: false,
                    });
                    if (nativeRuntimeManager.getSnapshot().status !== 'ready') return;
                  }
                  const result = await nativeRuntimeManager.execute(
                    req ?? {},
                    projectFilesMirrorRef.current,
                  );
                  if (!result.ok && result.stderr) {
                    toast.error(result.stderr);
                  }
                })();
              }}
              onCancelNative={() => nativeRuntimeManager.cancel()}
              onResetNative={() => {
                void nativeRuntimeManager.reset(projectFilesMirrorRef.current);
              }}
            />
          );

        case 'terminal':
          return (
            <div className="h-full w-full overflow-hidden bg-[var(--background)]" data-testid="terminal-container">
              <Suspense fallback={<div className="flex h-full items-center justify-center text-xs text-content-muted">Loading terminal...</div>}>
                <TerminalTab
                  project={project}
                  resolvedPackages={[]}
                  unresolvedPackages={[]}
                  isResolvingPackages={false}
                  isActive={workbenchLayout.bottomPanel.visible && workbenchLayout.bottomPanel.activeViewId === 'terminal'}
                  projectId={effectiveProjectId}
                  activeFilePath={activePath}
                  terminalFontSize={workbenchLayout.settings.terminalFontSize}
                  onRevealRuntime={() => handleOpenRuntimesPanel()}
                  onOpenSettings={() => setIsSettingsOpen(true)}
                />
              </Suspense>
            </div>
          );

        case 'problems':
          return (
            <ProblemsPanel
              onNavigateToLocation={(uri: string, line?: number, col?: number) => navigateToLocation(uri, line ?? 1, col ?? 1)}
              activeProjectId={effectiveProjectId}
            />
          );

        case 'output':
          return <OutputPanel activeProjectId={effectiveProjectId} />;

        case 'ports': {
          const devPorts = devServerManager.getActivePorts();
          const activePortList = devPorts.length > 0
            ? devPorts
            : webcontainer.serverPort && webcontainer.serverUrl
            ? [{ port: webcontainer.serverPort, url: webcontainer.serverUrl, active: true }]
            : [];
          const isDevServerStarting = webcontainer.startupStage === 'starting_server' || devServerManager.isStarting();

          return (
            <div className="flex h-full flex-col overflow-hidden bg-[#1f1f1f] text-xs font-sans select-none">
              {/* Header */}
              <div className="flex h-8 shrink-0 items-center justify-between border-b border-[#2b2b2b] px-3 bg-[#181818] text-[#cccccc]">
                <div className="flex items-center gap-2">
                  <Codicon name="radio-tower" className="text-[13px] text-[#4ec9b0]" />
                  <span className="font-semibold text-[11px] tracking-wide uppercase">Forwarded Ports</span>
                  {activePortList.length > 0 && (
                    <span className="rounded bg-[#0078d4]/20 text-[#75beff] px-1.5 py-0.2 text-[10px] font-mono">
                      {activePortList.length}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={handleStartDevServer}
                    className="flex items-center gap-1 rounded px-2 py-0.5 text-[11px] text-[#cccccc] hover:bg-white/10 hover:text-white transition-colors"
                    title="Forward Port / Start Server"
                  >
                    <Codicon name="add" className="text-[12px]" />
                    <span>Forward a Port</span>
                  </button>
                </div>
              </div>

              {/* Body */}
              <div className="flex-1 overflow-auto p-3">
                {activePortList.length > 0 ? (
                  <div className="rounded border border-[#2b2b2b] bg-[#252526] overflow-hidden">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-[#2b2b2b] bg-[#181818] text-[11px] text-[#858585]">
                          <th className="py-1.5 px-3 font-medium">Port</th>
                          <th className="py-1.5 px-3 font-medium">Local Address</th>
                          <th className="py-1.5 px-3 font-medium">Process</th>
                          <th className="py-1.5 px-3 font-medium text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activePortList.map((p) => (
                          <tr key={p.port} className="border-b border-[#2b2b2b]/50 hover:bg-white/5 transition-colors">
                            <td className="py-2 px-3 font-mono text-[12px] text-white">
                              <span className="inline-flex items-center gap-1.5">
                                <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                                {p.port}
                              </span>
                            </td>
                            <td className="py-2 px-3 font-mono text-[11px]">
                              <a
                                href={p.url}
                                target="_blank"
                                rel="noreferrer"
                                className="text-[#75beff] hover:underline truncate max-w-[280px] inline-block align-middle"
                              >
                                {p.url}
                              </a>
                            </td>
                            <td className="py-2 px-3 text-[11px] text-[#cccccc]">
                              Development Server (Vite)
                            </td>
                            <td className="py-2 px-3 text-right">
                              <div className="flex items-center justify-end gap-1">
                                <button
                                  type="button"
                                  onClick={() => window.open(p.url, '_blank')}
                                  title="Open in Browser"
                                  className="p-1 rounded text-[#858585] hover:text-white hover:bg-white/10"
                                >
                                  <Codicon name="link-external" className="text-[12px]" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    void navigator.clipboard.writeText(p.url);
                                    toast.success('Port URL copied to clipboard');
                                  }}
                                  title="Copy Local Address"
                                  className="p-1 rounded text-[#858585] hover:text-white hover:bg-white/10"
                                >
                                  <Codicon name="copy" className="text-[12px]" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    projectStartupCoordinator.markStopped(effectiveProjectId);
                                    void devServerManager.stop();
                                  }}
                                  title="Stop Server Process"
                                  className="p-1 rounded text-[#858585] hover:text-rose-400 hover:bg-white/10"
                                >
                                  <Codicon name="stop-circle" className="text-[12px]" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : isDevServerStarting ? (
                  <div className="flex flex-col items-center justify-center py-10 text-center text-[#858585]">
                    <div className="h-6 w-6 rounded-full border-2 border-emerald-400 border-t-transparent animate-spin mb-3" />
                    <p className="text-[12px] text-[#cccccc] font-medium">Forwarding local port...</p>
                    <p className="text-[11px] text-[#858585] mt-1">Starting development server in terminal.</p>
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center py-10 text-center text-[#858585]">
                    <Codicon name="plug" className="text-3xl text-[#555555] mb-2" />
                    <p className="text-[12px] text-[#cccccc] font-medium">No forwarded ports</p>
                    <p className="text-[11px] text-[#858585] mt-1 max-w-sm">
                      There are no active forwarded ports in this workspace. Start the dev server to forward a local port.
                    </p>
                    <button
                      type="button"
                      onClick={handleStartDevServer}
                      className="mt-3 inline-flex items-center gap-1.5 rounded-[3px] bg-[#0078d4] px-3 py-1 text-[12px] font-medium text-white hover:bg-[#006cbd] transition-colors"
                    >
                      <Codicon name="play" className="text-[12px]" />
                      <span>Start Dev Server</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        }

        default:
          return <div className="p-4 text-[var(--muted-foreground)]">Panel content not found.</div>;
      }
    },
    [
      project,
      enterPreviewOnlyMode,
      activePath,
      dirtyPaths,
      openFile,
      openToSide,
      handleCreateFile,
      handleCreateFolder,
      handleRenameFile,
      handleDeleteFile,
      handleDuplicateFile,
      handleApplyCodeAssistFiles,
      handleChange,
      effectiveProjectId,
      navigateToLocation,
      onChangeFile,
      activePreview,
      webcontainer,
      nativeRuntimeState,
      detectedNativeRuntime,
      deviceViewport,
      isReloadingPreview,
      handleReloadPreview,
      handleOpenInNewTab,
      previewLoadError,
      copiedUrl,
      handleIframeLoad,
      handleIframeError,
      openTerminal,
      LazyFileTimelinePanel,
      timelineChunkAttempt,
      handleStartDevServer,
      handleInstallDependencies,
      handleRestartDevServer,
      handleRetryBoot,
      startupCoordinatorState,
      buildCoordinatorDrivers,
      evaluateProjectTrust,
      handleReloadPageWithConfirm,
      handleTogglePreviewWidth,
      staticFallbackDoc,
      isVisualEditOpen,
      selectedVisualElement,
      stagedVisualStyles,
      visualEditSourceMap,
      visualEditSessionId,
      currentTrustPolicy.requiresConsent,
      currentTrustPolicy.reason,
      isInfoOpen,
      isOutlineOpen,
      isTimelineOpen,
      isProjectRootOpen,
      projectName,
      handleExplorerDragOver,
      handleExplorerDrop,
      workbenchLayout.bottomPanel.visible,
      workbenchLayout.bottomPanel.activeViewId,
      runtimeSnapshot,
      isRuntimeScanning,
      busyRuntimeTargetId,
      runtimePanelError,
      activeTerminalSessionId,
      trustLevel,
      handleScanWorkspaceRuntimes,
      handleOpenRuntimesPanel,
      workbenchLayout.settings.terminalFontSize,
      handleRunRuntimeTarget,
      handleClearRuntimeCache,
      handleStopIdleRuntimes,
      handleStopAllRuntimes,
      activeProjectId,
      handleFlushEditor,
      handleGitFilesChanged,
      handleOpenTimelineForPath,
      onNavigateToProjectLocation,
      captureSyncTarget,
      isSyncTargetCurrent,
      syncScopedFile,
      openProjectTabs.length,
      openSearchTargets,
      timelineOverridePath,
      isGuestSession,
    ],
  );

  // =========================================================================
  // Unified Authoritative Command Registry (BUG-002)
  // Powers all 8 header menus, mobile compact menu, and Command Palette.
  // =========================================================================
  const detectedPackageScripts = useMemo<Record<string, string>>(() => {
    const pkgFile = project.files.find((f) => f.path.toLowerCase() === 'package.json');
    if (!pkgFile?.content) return {};
    try {
      const parsed = JSON.parse(pkgFile.content) as { scripts?: Record<string, string> };
      const scripts = parsed?.scripts ?? {};
      return Object.fromEntries(
        Object.entries(scripts).filter(([name, command]) =>
          /^[\w:.-]+$/.test(name) && typeof command === 'string' && command.trim().length > 0),
      );
    } catch {
      return {};
    }
  }, [project.files]);

  const pendingScriptTasksRef = useRef(new Map<string, AbortController | true>());
  const handleRunScriptTask = useCallback(async (scriptName: string) => {
    if (!Object.prototype.hasOwnProperty.call(detectedPackageScripts, scriptName)) {
      toast.error(`No "${scriptName}" script found in package.json.`);
      return;
    }
    const trust = evaluateProjectTrust(effectiveProjectId, project.files);
    if (!trust.canAutoStart || trust.requiresConsent) {
      setIsTrustDialogOpen(true);
      return;
    }
    const key = `${effectiveProjectId}:${scriptName}`;
    if (pendingScriptTasksRef.current.has(key)) {
      toast(`"${scriptName}" is already running.`);
      return;
    }
    pendingScriptTasksRef.current.set(key, true);
    openTerminal();
    let sessionId: string | null = null;
    let controller: AbortController | null = null;
    try {
      const cmdInfo = webcontainerService.detectCommands(project.files);
      if (cmdInfo.manifestParseError || cmdInfo.executionKind === 'unsupported' ||
          cmdInfo.compatibilityStatus === 'unsupported_version') {
        throw new Error(cmdInfo.runtimeWarning || cmdInfo.manifestParseError || 'Unsupported package manager.');
      }
      const container = await webcontainerService.boot();
      if (webcontainerService.getActiveProjectId() !== effectiveProjectId) return;
      if (!webcontainerService.isProjectMounted(effectiveProjectId)) {
        await webcontainerService.mountProject(project.files, project.dependencies, project.projectType, effectiveProjectId);
      } else {
        await webcontainerService.flushFileSync();
      }
      if (webcontainerService.getActiveProjectId() !== effectiveProjectId) return;
      const session = await terminalSessionManager.createSession(container, {
        title: `Task: ${scriptName}`,
        projectId: effectiveProjectId,
        epoch: webcontainerService.getSessionEpoch(),
      });
      sessionId = session.id;
      if (webcontainerService.getActiveProjectId() !== effectiveProjectId) {
        terminalSessionManager.closeSession(session.id);
        return;
      }
      controller = new AbortController();
      pendingScriptTasksRef.current.set(key, controller);
      controller.signal.addEventListener('abort', () => {
        if (pendingScriptTasksRef.current.get(key) === controller) {
          pendingScriptTasksRef.current.delete(key);
        }
      }, { once: true });
      terminalSessionManager.attachTask(session.id, controller);
      terminalSessionManager.setActiveSessionId(session.id);
      setActiveTerminalSessionId(session.id);
      const pm = cmdInfo.packageManager;
      terminalSessionManager.pushSystemOutput(session.id, `\r\n[Task] ${pm} run ${scriptName}\r\n`);
      const result = await webcontainerService.runCommand(
        pm,
        ['run', scriptName],
        (chunk) => {
          if (webcontainerService.getActiveProjectId() === effectiveProjectId &&
              terminalSessionManager.getSession(session.id)?.epoch === session.epoch) {
            terminalSessionManager.pushSystemOutput(session.id, chunk);
          }
        },
        { projectId: effectiveProjectId, signal: controller.signal },
      );
      const exitCode = controller.signal.aborted ? -1 : result.exitCode;
      terminalSessionManager.finishTask(session.id, controller, exitCode);
      terminalSessionManager.pushSystemOutput(session.id,
        `\r\n[Task] ${scriptName} ${controller.signal.aborted ? 'cancelled' : `exited with code ${result.exitCode}`}.\r\n`);
      if (!controller.signal.aborted) {
        if (result.exitCode === 0) toast.success(`"${scriptName}" completed (exit 0).`);
        else toast.error(`"${scriptName}" failed (exit ${result.exitCode}).`);
      }
    } catch (err) {
      if (sessionId && controller) {
        terminalSessionManager.finishTask(sessionId, controller, -1);
        terminalSessionManager.pushSystemOutput(sessionId,
          `\r\n[Task] ${scriptName} ${controller.signal.aborted ? 'cancelled' : `failed: ${err instanceof Error ? err.message : String(err)}`}.\r\n`);
      }
      if (!controller?.signal.aborted) toast.error(`"${scriptName}" failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (pendingScriptTasksRef.current.get(key) === (controller ?? true)) {
        pendingScriptTasksRef.current.delete(key);
      }
    }
  }, [detectedPackageScripts, effectiveProjectId, evaluateProjectTrust, openTerminal, project.files, project.dependencies, project.projectType]);

  const activeTerminalSummaryId = terminalSessionManager.getActiveSessionId();
  const activeTerminalSessions = terminalSessionsSnapshot;
  const effectiveTerminalId =
    activeTerminalSessionId && activeTerminalSessions.some((s) => s.id === activeTerminalSessionId)
      ? activeTerminalSessionId
      : activeTerminalSummaryId;

  const restoreActiveEditorFocus = useCallback(() => {
    if (
      isSnippetManagerOpenRef.current ||
      isExternalLibraryManagerOpenRef.current ||
      isStorageLabOpenRef.current ||
      isVisualRegressionOpenRef.current ||
      isDebugLabOpenRef.current ||
      isDesignLabOpenRef.current ||
      isProjectToolsOpenRef.current ||
      isDataToolsOpenRef.current ||
      isPerfToolsOpenRef.current ||
      isExportShareOpenRef.current ||
      document.querySelector('[role="dialog"], [role="alertdialog"]')
    ) {
      return;
    }
    getActiveMonacoEditor()?.focus();
  }, [getActiveMonacoEditor]);

  const assistDockLocation = getAssistDockLocation(workbenchLayout);

  const workbenchCommands = useMemo(
    () =>
      buildWorkbenchCommands({
        projectName,
        effectiveProjectId,
        isGuestSession,
        hasFiles,
        activePath,
        activeLanguage,
        openPaths,
        dirtyCount: dirtyPaths.size,
        isSplitActive,
        autoSaveEnabled,
        layout: workbenchLayout,
        assistDockLocation,
        isDark,
        isFullscreen: isDocFullscreen,
        isPreviewOnly: isPreviewFullscreen,
        columnSelectionEnabled,
        hasPreviewUrl: Boolean(activePreview?.url),
        hasRepoBadge: Boolean(!isGuestSession && importSource?.repoFullName && !importSource?.isPrivate),
        canAddImport: Boolean(onAddImport),
        canNavigateBack:
          navHistoryRevision >= 0 &&
          navHistoryRef.current.projectId === effectiveProjectId &&
          navHistoryRef.current.index > 0,
        canNavigateForward:
          navHistoryRevision >= 0 &&
          navHistoryRef.current.projectId === effectiveProjectId &&
          navHistoryRef.current.index < navHistoryRef.current.entries.length - 1,
        hasLastEdit,
        problemCount: diagnostics.items.length,
        activeTerminalCount: activeTerminalSessions.length,
        activeTerminalId: effectiveTerminalId,
        detectedScripts: detectedPackageScripts,
        hasDevServerRunning: devServerManager.isRunning(effectiveProjectId),
        openProjectTabs,
        canOpenEnvCredentials: Boolean(onOpenEnvCredentials && !isGuestSession),
        canCloseAllProjects: Boolean(onCloseAllProjects),
        canOpenAdditionalProject: Boolean(onOpenAdditionalProject),
        canCloseActiveProjectTab: Boolean(onCloseOpenProject),
        canStartGuestSession: Boolean(!isGuestSession && onStartGuestSession),
        canSaveGuestAsProject: Boolean(isGuestSession && onSaveGuestAsProject),
        canExportGuestZip: Boolean(isGuestSession && onExportGuestZip),
        canEndGuestSession: Boolean(isGuestSession && onEndGuestSession),
        getActiveEditor: getActiveMonacoEditor,
        onFocusEditor: () => getActiveMonacoEditor()?.focus(),
        notify: {
          info: (msg) => toast(msg),
          success: (msg) => toast.success(msg),
          error: (msg) => toast.error(msg),
        },
        onNewFile: () => {
          setActionModalRequest({
            kind: 'input',
            title: 'New File',
            label: 'File path',
            placeholder: 'e.g. src/helper.ts',
            confirmLabel: 'Create File',
            validate: (val) => {
              const check = validateWorkspacePath(
                val,
                project.projectType,
                project.files.map((f) => f.path),
              );
              return check.valid ? null : check.error ?? 'Invalid file path.';
            },
            onConfirm: (val) => {
              handleCreateFile(val, '');
            },
          });
        },
        onNewFolder: () => {
          setActionModalRequest({
            kind: 'input',
            title: 'New Folder',
            label: 'Folder path',
            placeholder: 'e.g. src/components',
            confirmLabel: 'Create Folder',
            validate: (val) => {
              const check = validateWorkspaceFolder(
                val,
                project.files.map((f) => f.path),
              );
              return check.valid ? null : check.error ?? 'Invalid folder path.';
            },
            onConfirm: (val) => {
              handleCreateFolder(val);
            },
          });
        },
        onNewProject: () => {
          if (onOpenAdditionalProject) {
            onOpenAdditionalProject();
          } else if (onOpenProjects) {
            onOpenProjects();
          } else {
            toast('Open the Projects Dashboard to create a new project.');
          }
        },
        onNewEmptyProject: () => {
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('gb-coder:open-new-empty-project'));
            return;
          }
          if (onOpenAdditionalProject) {
            onOpenAdditionalProject();
          } else if (onOpenProjects) {
            onOpenProjects();
          }
        },
        onOpenQuickOpen: openQuickOpen,
        onOpenLocalFiles: () => localFileInputRef.current?.click(),
        onOpenLocalFolder: () => localFolderInputRef.current?.click(),
        onSave: async () => { await persistWorkspaceNow(); },
        onSaveAs: () => {
          if (!activePath) return;
          const activeContent =
            getActiveMonacoEditor()?.getModel()?.getValue() ??
            project.files.find((f) => f.path === activePath)?.content ??
            '';
          setActionModalRequest({
            kind: 'input',
            title: 'Save As',
            description: `Create a new file from "${activePath}". Existing paths cannot be silently overwritten.`,
            label: 'New file path',
            initialValue: activePath,
            confirmLabel: 'Save As',
            validate: (val) => {
              if (!val) return 'Enter a file path.';
              if (project.files.some((f) => f.path === val)) {
                return `"${val}" already exists. Choose a different path.`;
              }
              const check = validateWorkspacePath(
                val,
                project.projectType,
                project.files.map((f) => f.path),
              );
              return check.valid ? null : check.error ?? 'Invalid file path.';
            },
            onConfirm: async (val) => {
              const ok = handleCreateFile(val, activeContent);
              if (ok !== false) {
                await persistWorkspaceNow();
                toast.success(`Saved copy to "${val}".`);
              }
            },
          });
        },
        onSaveAll: async () => {
          await persistWorkspaceNow();
          await webcontainerService.flushFileSync();
          toast.success('All workspace files saved.');
        },
        onToggleAutoSave: () => {
          onToggleAutoSave?.();
          toast.success(autoSaveEnabled ? 'Auto Save disabled' : 'Auto Save enabled');
        },
        onRenameActiveFile: () => {
          if (!activePath) return;
          setActionModalRequest({
            kind: 'input',
            title: 'Rename File',
            label: 'New file path',
            initialValue: activePath,
            confirmLabel: 'Rename',
            validate: (val) => {
              if (!val || val === activePath) return 'Enter a different file path.';
              const check = validateWorkspacePath(
                val,
                project.projectType,
                project.files.map((f) => f.path),
                activePath,
              );
              return check.valid ? null : check.error ?? 'Invalid file path.';
            },
            onConfirm: async (val) => {
              await handleRenameFile(activePath, val);
            },
          });
        },
        onDuplicateActiveFile: () => {
          if (!activePath) return;
          handleDuplicateFile(activePath);
        },
        onOpenExportShare: (tab) => {
          setExportShareInitialTab(tab);
          setIsExportShareOpen(true);
        },
        onOpenShareBadge: () => setIsShareBadgeModalOpen(true),
        onOpenProjects,
        onOpenRecovery: () => {
          if (isGuestSession) {
            toast('Project File Recovery is disabled in disposable guest sessions.');
            return;
          }
          setIsRecoveryModalOpen(true);
        },
        onCloseEditor: () => {
          if (lastFocusedEditorRef.current === 'split' && splitActivePath) {
            closeSplitTab(splitActivePath);
            return;
          }
          if (activePath) closeTab(activePath);
        },
        onCloseAllEditors: () => {
          const allOpen = Array.from(new Set([...openPathsRef.current, ...splitOpenPathsRef.current]));
          if (allOpen.length === 0) return;
          const doCloseAll = () => {
            hasHydratedViewRef.current = true;
            setOpenPaths([]);
            setActivePath(null);
            setSplitOpenPaths([]);
            setSplitActivePath(null);
            clearGroupEditorRef('group-1');
            clearGroupEditorRef('group-2');
          };
          confirmAndClosePaths(allOpen, doCloseAll, 'Close All Editors');
        },
        onCloseWorkspace: () => {
          const dirtyTargets = Array.from(dirtyPathsMirrorRef.current);
          if (dirtyTargets.length > 0) {
            const targetProjectId = effectiveProjectIdRef.current;
            setActionModalRequest({
              kind: 'save-discard-cancel',
              title: 'Close Workspace',
              description:
                dirtyTargets.length === 1
                  ? `Do you want to save the changes you made to "${dirtyTargets[0]}" before closing the workspace?`
                  : `Do you want to save changes to ${dirtyTargets.length} unsaved file(s) before closing the workspace?`,
              saveLabel: dirtyTargets.length === 1 ? 'Save & Close' : 'Save All & Close',
              discardLabel: 'Discard & Close',
              cancelLabel: 'Cancel',
              onSave: async () => {
                const ok = await persistWorkspaceNow();
                if (effectiveProjectIdRef.current !== targetProjectId) return false;
                if (!ok) return false;
                onExit();
                return true;
              },
              onDiscard: () => {
                if (effectiveProjectIdRef.current !== targetProjectId) return;
                discardDirtyEdits(dirtyTargets);
                setTimeout(() => {
                  if (effectiveProjectIdRef.current === targetProjectId) {
                    onExit();
                  }
                }, 0);
              },
            });
            return;
          }
          onExit();
        },
        onOpenSettings: () => setIsSettingsOpen(true),
        onOpenCommandPalette: openCommandPalette,
        onOpenLinePalette: () => openPaletteMode('line'),
        onOpenSymbolPalette: () => openPaletteMode('symbol'),
        onOpenWorkspaceSymbolPalette: () => openPaletteMode('workspaceSymbol'),
        onNavigateBack: () => navigateHistory(-1),
        onNavigateForward: () => navigateHistory(1),
        onPreviousEditor: () => {
          if (!activePath || openPaths.length < 2) return;
          const idx = openPaths.indexOf(activePath);
          const prev = openPaths[(idx - 1 + openPaths.length) % openPaths.length];
          if (prev) navigateToLocation(prev);
        },
        onNextEditor: () => {
          if (!activePath || openPaths.length < 2) return;
          const idx = openPaths.indexOf(activePath);
          const next = openPaths[(idx + 1) % openPaths.length];
          if (next) navigateToLocation(next);
        },
        onJumpToLastEdit: () => {
          const loc = lastEditLocationRef.current;
          if (loc) navigateToLocation(loc.path, loc.line, loc.column);
        },
        onJumpToNextProblem: () => jumpToProblem(1),
        onJumpToPrevProblem: () => jumpToProblem(-1),
        onUpdateLayout: setWorkbenchLayout,
        onFocusSidebarView: (viewId) =>
          setWorkbenchLayout((prev) => ({
            ...prev,
            primarySidebar: { ...prev.primarySidebar, visible: true, activeViewId: viewId },
          })),
        onFocusBottomView: (viewId) =>
          setWorkbenchLayout((prev) => ({
            ...prev,
            bottomPanel: { ...prev.bottomPanel, visible: true, activeViewId: viewId },
          })),
        onToggleSplitEditor: () => {
          if (isSplitActive) {
            splitEditorRef.current = null;
            lastFocusedEditorRef.current = 'primary';
            closeSplitPane();
          } else {
            const other =
              openPaths.find((p) => p !== activePath) ||
              project.files.find((f) => f.path !== activePath)?.path ||
              activePath;
            if (other) openToSide(other);
          }
        },
        onApplyPreset: (preset) => setWorkbenchLayout((prev) => WORKBENCH_PRESETS[preset](prev)),
        onShowLivePreview: () => setWorkbenchLayout((prev) => showLivePreview(prev)),
        onTogglePreviewOnly: () => {
          if (isPreviewFullscreen) exitPreviewOnlyMode();
          else enterPreviewOnlyMode();
        },
        onShowCodeAssist: () => setWorkbenchLayout((prev) => showCodeAssist(prev)),
        onMoveAssistLeft: () =>
          setWorkbenchLayout((prev) =>
            moveAssistToContainer(prev, 'primary_sidebar', lastNonAssistLeftViewRef.current),
          ),
        onMoveAssistRight: () =>
          setWorkbenchLayout((prev) =>
            moveAssistToContainer(prev, 'secondary_sidebar', lastNonAssistLeftViewRef.current),
          ),
        onRemoveAssistFromRight: () => setWorkbenchLayout((prev) => removeAssistFromRight(prev)),
        onResetLayout: () => {
          setWorkbenchLayout((prev) => resetPanelLayout(prev));
          toast.success('Panel layout reset');
        },
        onCustomizeLayout: () => window.dispatchEvent(new CustomEvent('workbench:customize-layout')),
        onToggleTheme: () => setTheme(isDark ? 'light' : 'dark'),
        onToggleWordWrap: () =>
          setWorkbenchLayout((prev) => ({
            ...prev,
            settings: { ...prev.settings, wordWrap: !prev.settings.wordWrap },
          })),
        onToggleMinimap: () =>
          setWorkbenchLayout((prev) => ({
            ...prev,
            settings: { ...prev.settings, minimap: !prev.settings.minimap },
          })),
        onZoomIn: () =>
          setWorkbenchLayout((prev) => ({
            ...prev,
            settings: { ...prev.settings, fontSize: Math.min(28, (prev.settings.fontSize || fontSize) + 1) },
          })),
        onZoomOut: () =>
          setWorkbenchLayout((prev) => ({
            ...prev,
            settings: { ...prev.settings, fontSize: Math.max(10, (prev.settings.fontSize || fontSize) - 1) },
          })),
        onResetZoom: () =>
          setWorkbenchLayout((prev) => ({
            ...prev,
            settings: { ...prev.settings, fontSize: 13 },
          })),
        onToggleZenMode: () => {
          setWorkbenchLayout((prev) => {
            const willBeZen = !prev.modes?.zenMode;
            if (willBeZen) {
              toast('Entered Zen Mode. Use View -> Zen Mode to exit.');
            }
            return {
              ...prev,
              activityBar: { visible: !willBeZen },
              primarySidebar: { ...prev.primarySidebar, visible: !willBeZen },
              secondarySidebar: { ...prev.secondarySidebar, visible: !willBeZen },
              bottomPanel: { ...prev.bottomPanel, visible: !willBeZen },
              statusBar: { visible: !willBeZen },
              modes: { zenMode: willBeZen, centeredLayout: willBeZen },
            };
          });
        },
        onToggleCenteredLayout: () =>
          setWorkbenchLayout((prev) => ({
            ...prev,
            modes: {
              ...prev.modes,
              zenMode: Boolean(prev.modes?.zenMode),
              centeredLayout: !prev.modes?.centeredLayout,
            },
          })),
        onToggleFullScreen: () => {
          if (!document.fullscreenElement) {
            document.documentElement.requestFullscreen().catch(() => {
              toast('Fullscreen mode is blocked or unsupported in this browser.');
            });
          } else {
            document.exitFullscreen().catch(() => {});
          }
        },
        onRefreshPreview: () => void handleReloadPreview(),
        onOpenPreviewInNewTab: () => handleOpenInNewTab(),
        onToggleMultiDevicePreview: () =>
          window.dispatchEvent(new CustomEvent('gb-coder:toggle-multi-preview')),
        onToggleColumnSelection: () => {
          setColumnSelectionEnabled((prev) => {
            const next = !prev;
            editorRef.current?.updateOptions({ columnSelection: next });
            splitEditorRef.current?.updateOptions({ columnSelection: next });
            toast(next ? 'Column Selection Mode enabled' : 'Column Selection Mode disabled');
            return next;
          });
        },
        onRunActiveTarget: async () => {
          const targets = (runtimeSnapshot.resolution?.targets ?? []).filter(
            (target) => target.status !== 'unsupported' && target.status !== 'planned-only' &&
              Boolean(target.selectedEngineId),
          );
          const runTarget = (target: typeof targets[number]) => {
            if (target.kind === 'dev-server' && target.selectedEngineId === 'webcontainer') {
              void handleStartDevServer();
            } else {
              void handleRunRuntimeTarget(target.targetId, { engineId: target.selectedEngineId! });
            }
          };
          if (targets.length === 1) {
            runTarget(targets[0]);
          } else if (targets.length > 1) {
            setActionModalRequest({
              kind: 'input',
              title: 'Run Active Target',
              label: `Target (${targets.map((t) => `${t.targetId}: ${t.targetName} [${t.selectedEngineId}]`).join(', ')})`,
              initialValue: targets.find((t) => t.kind === 'dev-server')?.targetId ?? targets[0].targetId,
              confirmLabel: 'Run Target',
              validate: (id) => targets.some((t) => t.targetId === id) ? null : 'Choose one of the listed target IDs.',
              onConfirm: (id) => runTarget(targets.find((t) => t.targetId === id)!),
            });
          } else if (webcontainerService.hasNpmManifest(project.files, project.dependencies, project.projectType)) {
            const commands = webcontainerService.detectCommands(project.files);
            if (commands.devCommand && commands.executionKind !== 'unsupported') await handleStartDevServer();
            else toast.error('No compatible runnable target. Choose a supported script with Run Task.');
          } else if (project.files.some((file) => file.path === 'index.html')) {
            await handleStartDevServer();
          } else {
            toast.error('No compatible runnable target found for this project.');
          }
        },
        onStartDevServer: () => handleStartDevServer(),
        onRestartDevServer: () => handleRestartDevServer(),
        onStopDevServer: async () => {
          projectStartupCoordinator.markStopped(effectiveProjectId);
          if (!devServerManager.isRunning(effectiveProjectId) && !devServerManager.isStarting(effectiveProjectId)) return;
          if (await devServerManager.stop()) {
            webcontainerService.setStartupStage('idle');
            toast('Development server stopped.');
          } else {
            toast.error(devServerManager.getState().error || 'Could not confirm server termination.');
          }
        },
        onInstallDependencies: () => handleInstallDependencies(),
        onSyncDependenciesNow: () => {
          void dependencySyncCoordinator.syncNow({
            projectId: effectiveProjectId,
            files: projectFilesMirrorRef.current,
            context: buildDependencySyncContextRef.current(),
          });
        },
        onRunScriptTask: (scriptName) => void handleRunScriptTask(scriptName),
        onChooseScriptTask: () => {
          const names = Object.keys(detectedPackageScripts);
          if (!names.length) return;
          setActionModalRequest({
            kind: 'input',
            title: 'Run Task',
            label: `Project script (${names.join(', ')})`,
            initialValue: names.includes('build') ? 'build' : names[0],
            confirmLabel: 'Run Task',
            validate: (value) => names.includes(value) ? null : 'Choose a script listed in package.json.',
            onConfirm: (value) => { void handleRunScriptTask(value); },
          });
        },
        onOpenRuntimes: handleOpenRuntimesPanel,
        onScanRuntimes: () => {
          handleOpenRuntimesPanel();
          handleScanWorkspaceRuntimes();
        },
        onStopIdleRuntimes: () => handleStopIdleRuntimes(),
        onStopAllRuntimes: () => {
          const activeCount = runtimeSnapshot.statusSummary?.activeSessionCount ?? 0;
          if (activeCount > 1) {
            setActionModalRequest({
              kind: 'confirm',
              title: 'Stop All Runtimes',
              description: `Stop ${activeCount} active runtime sessions? Running processes and dev servers will be terminated.`,
              confirmLabel: 'Stop All',
              destructive: true,
              onConfirm: () => handleStopAllRuntimes(),
            });
            return;
          }
          void handleStopAllRuntimes();
        },
        onClearRuntimeCache: () => handleClearRuntimeCache(),
        onOpenDebugLab: (tab) => {
          setDebugLabInitialTab(tab);
          setIsDebugLabOpen(true);
        },
        onNewTerminal: handleNewTerminal,
        onNewTerminalWithProfile: () => {
          openTerminal();
          requestAnimationFrame(() => {
            const trigger = document.querySelector<HTMLElement>('[data-testid="terminal-profile-dropdown-btn"]');
            trigger?.click();
          });
        },
        onSelectDefaultProfile: () => {
          openTerminal();
          requestAnimationFrame(() => {
            window.dispatchEvent(new CustomEvent('gb-coder:terminal-select-default-profile'));
          });
        },
        onNewNodeTerminal: () => {
          openTerminal();
          requestAnimationFrame(() => {
            window.dispatchEvent(
              new CustomEvent('gb-coder:terminal-open-profile', { detail: { profileId: 'node' } }),
            );
          });
        },
        onNewPythonConsole: () => {
          openTerminal();
          requestAnimationFrame(() => {
            window.dispatchEvent(
              new CustomEvent('gb-coder:terminal-open-profile', { detail: { profileId: 'python' } }),
            );
          });
        },
        onSplitWithProfile: () => {
          openTerminal();
          requestAnimationFrame(() => {
            window.dispatchEvent(
              new CustomEvent('gb-coder:terminal-open-profile', { detail: { profileId: 'python', split: true } }),
            );
          });
        },
        onRunActiveFileInRuntime: () => {
          if (!activePath) return;
          openTerminal();
          requestAnimationFrame(() => {
            window.dispatchEvent(
              new CustomEvent('gb-coder:terminal-run-file', { detail: { filePath: activePath } }),
            );
          });
        },
        onRevealRuntime: () => handleOpenRuntimesPanel(),
        onSplitTerminal: handleToggleSplitTerminal,
        onFocusTerminal: () => {
          openTerminal();
          requestAnimationFrame(() => {
            window.dispatchEvent(new CustomEvent('gb-coder:terminal-focus-next'));
            window.dispatchEvent(new Event('gb-coder:focus-terminal'));
          });
        },
        onRenameTerminal: () => {
          if (!effectiveTerminalId) return;
          const existing = terminalSessionManager.getSession(effectiveTerminalId);
          setActionModalRequest({
            kind: 'input',
            title: 'Rename Terminal',
            label: 'Terminal name',
            initialValue: existing?.title ?? 'Terminal',
            confirmLabel: 'Rename',
            // eslint-disable-next-line no-control-regex
            validate: (val) => val && val.length <= 80 && !/[\x00-\x1f\x7f]/.test(val)
              ? null : 'Enter a name of 1–80 printable characters.',
            onConfirm: (val) => {
              terminalSessionManager.renameSession(effectiveTerminalId, val);
              toast.success(`Terminal renamed to "${val}".`);
            },
          });
        },
        onClearTerminal: () => {
          if (!effectiveTerminalId) return;
          terminalSessionManager.clearSession(effectiveTerminalId);
          toast('Terminal output cleared.');
        },
        onKillTerminal: () => {
          if (!effectiveTerminalId) return;
          defaultTerminalRouter.unregisterSession(effectiveTerminalId);
          terminalSessionManager.closeSession(effectiveTerminalId);
          setActiveTerminalSessionId(terminalSessionManager.listSessions(effectiveProjectId)[0]?.id ?? null);
          toast('Terminal session terminated.');
        },
        onCloseTerminalPanel: () =>
          setWorkbenchLayout((prev) => ({
            ...prev,
            bottomPanel: {
              ...prev.bottomPanel,
              visible:
                prev.bottomPanel.visible && prev.bottomPanel.activeViewId === 'terminal'
                  ? false
                  : true,
              activeViewId: 'terminal',
            },
          })),
        onOpenKeyboardShortcuts: () =>
          window.dispatchEvent(new CustomEvent('open-keyboard-shortcuts')),
        onOpenWalkthrough: () => {
          setProjectToolsInitialTab('walkthrough');
          setIsProjectToolsOpen(true);
        },
        onOpenDocumentation: () => {
          window.open('https://github.com/girishlade111/GB-CODER-PUBLIC-ALPHA#readme', '_blank', 'noopener,noreferrer');
        },
        onReportIssue: () => {
          const params = new URLSearchParams({
            title: 'Bug report: ',
            body: `GB Coder Version: ${(import.meta.env.VITE_APP_VERSION as string | undefined) ?? 'Public Alpha (0.0.0)'}\nBrowser: ${typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown'}\n\nSteps to reproduce:\n1. \n`,
          });
          window.open(
            `https://github.com/girishlade111/GB-CODER-PUBLIC-ALPHA/issues/new?${params.toString()}`,
            '_blank',
            'noopener,noreferrer',
          );
        },
        onOpenAbout: () => {
          setActionModalRequest({
            kind: 'about',
            title: 'About GB Coder',
            version: (import.meta.env.VITE_APP_VERSION as string | undefined) ?? 'Public Alpha (0.0.0)',
            details: [
              { label: 'Environment', value: import.meta.env.MODE },
              { label: 'Active Project', value: projectName },
              { label: 'Open Files', value: `${openPaths.length} / ${project.files.length}` },
              { label: 'WebContainer', value: webcontainer.isSupported ? webcontainer.startupStage : 'Unsupported' },
              { label: 'Auto Save', value: isGuestSession ? 'Disabled (Guest)' : autoSaveEnabled ? 'Enabled' : 'Disabled' },
              { label: 'Theme', value: isDark ? 'Dark Modern' : 'Light Modern' },
            ],
          });
        },
        onOpenStorageExplorer: () =>
          window.dispatchEvent(new CustomEvent('gb-coder:open-storage-offline', { detail: { tab: 'storage' } })),
        onOpenOfflineReadiness: () =>
          window.dispatchEvent(new CustomEvent('gb-coder:open-storage-offline', { detail: { tab: 'offline' } })),
        onOpenStorageLab: () => setIsStorageLabOpen(true),
        onOpenVisualRegression: () => setIsVisualRegressionOpen(true),
        onOpenDesignLab: (tab) => {
          setDesignLabInitialTab(tab);
          setIsDesignLabOpen(true);
        },
        onOpenProjectTools: (tab) => {
          setProjectToolsInitialTab(tab);
          setIsProjectToolsOpen(true);
        },
        onOpenDataTools: (tab) => {
          setDataToolsInitialTab(tab);
          setIsDataToolsOpen(true);
        },
        onOpenPerfTools: (tab) => {
          setPerfToolsInitialTab(tab);
          setIsPerfToolsOpen(true);
        },
        onOpenSnippetManager: () => setIsSnippetManagerOpen(true),
        onOpenExternalLibraries: () => setIsExternalLibraryManagerOpen(true),
        onOpenTimeMachine: () => {
          if (isGuestSession) {
            toast('Time Machine checkpoints are disabled in disposable guest sessions.');
            return;
          }
          setIsSnapshotsOpen(true);
        },
        onOpenFileTimeline: () => {
          if (isGuestSession) {
            toast('File Timeline is disabled in disposable guest sessions.');
            return;
          }
          handleOpenTimelineForPath(null);
        },
        onToggleVisualSourceEdit: () => setIsVisualEditOpen((v) => !v),
        onOpenWebsiteAudit: () => setIsWebsiteAuditOpen(true),
        onOpenSyntaxRewrite: () => setIsSyntaxRewriteOpen(true),
        onCloudSync: handleCloudSync,
        onOpenEnvCredentials,
        onCloseAllProjects,
        onOpenAdditionalProject,
        onCloseActiveProjectTab: onCloseOpenProject ? () => onCloseOpenProject(effectiveProjectId) : undefined,
        onSelectOpenProject,
        onStartGuestSession,
        onSaveGuestAsProject,
        onExportGuestZip,
        onEndGuestSession,
      }),
    [
      projectName,
      effectiveProjectId,
      isGuestSession,
      hasFiles,
      activePath,
      activeLanguage,
      openPaths,
      dirtyPaths.size,
      isSplitActive,
      autoSaveEnabled,
      workbenchLayout,
      assistDockLocation,
      isDark,
      isDocFullscreen,
      isPreviewFullscreen,
      columnSelectionEnabled,
      activePreview?.url,
      importSource?.repoFullName,
      importSource?.isPrivate,
      onAddImport,
      diagnostics.items.length,
      activeTerminalSessions.length,
      navHistoryRevision,
      hasLastEdit,
      effectiveTerminalId,
      detectedPackageScripts,
      handleRunScriptTask,
      webcontainer.isSupported,
      webcontainer.startupStage,
      openProjectTabs,
      onOpenEnvCredentials,
      onCloseAllProjects,
      onOpenAdditionalProject,
      onCloseOpenProject,
      onStartGuestSession,
      onSaveGuestAsProject,
      onExportGuestZip,
      onEndGuestSession,
      getActiveMonacoEditor,
      project.projectType,
      project.files,
      project.dependencies,
      handleCreateFile,
      handleCreateFolder,
      handleRenameFile,
      handleDuplicateFile,
      onOpenProjects,
      openQuickOpen,
      persistWorkspaceNow,
      onToggleAutoSave,
      closeTab,
      closeSplitTab,
      splitActivePath,
      clearGroupEditorRef,
      confirmAndClosePaths,
      discardDirtyEdits,
      onExit,
      openCommandPalette,
      openPaletteMode,
      navigateHistory,
      navigateToLocation,
      jumpToProblem,
      closeSplitPane,
      openToSide,
      enterPreviewOnlyMode,
      exitPreviewOnlyMode,
      setTheme,
      fontSize,
      handleReloadPreview,
      handleOpenInNewTab,
      runtimeSnapshot.resolution?.targets,
      runtimeSnapshot.statusSummary?.activeSessionCount,
      handleRunRuntimeTarget,
      handleStartDevServer,
      handleRestartDevServer,
      handleInstallDependencies,
      openTerminal,
      handleOpenRuntimesPanel,
      handleScanWorkspaceRuntimes,
      handleStopIdleRuntimes,
      handleStopAllRuntimes,
      handleClearRuntimeCache,
      handleNewTerminal,
      handleToggleSplitTerminal,
      handleOpenTimelineForPath,
      handleCloudSync,
      onSelectOpenProject,
    ],
  );

  const commandRegistry = useMemo(
    () => createCommandRegistry(workbenchCommands),
    [workbenchCommands],
  );

  const executeWorkbenchCommand = useCallback(
    async (commandId: string) => {
      const result = await commandRegistry.execute(commandId);
      if (result.skipped) return;
      if (result.disabledReason) {
        toast(result.disabledReason);
      } else if (!result.ok && result.error) {
        toast.error(`Command failed: ${result.error}`);
      }
    },
    [commandRegistry],
  );

  return (
    <>
      {/* Hidden inputs for File -> Open Local Files / Open Folder */}
      <input
        ref={localFileInputRef}
        type="file"
        multiple
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (files.length > 0 && onAddImport) {
            void onAddImport({ files });
          }
        }}
      />
      <input
        ref={localFolderInputRef}
        type="file"
        multiple
        // @ts-expect-error webkitdirectory is supported in Chromium/WebKit browsers
        webkitdirectory=""
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (files.length > 0 && onAddImport) {
            void onAddImport({ files });
          }
        }}
      />

      <WorkbenchShell
        projectName={projectName}
        projectTabBar={projectTabBar}
        banner={recoveryBanner}
        layout={workbenchLayout}
        commands={workbenchCommands}
        onExecuteCommand={executeWorkbenchCommand}
        onUpdateLayout={setWorkbenchLayout}
        onApplyPreset={(preset) => {
          setWorkbenchLayout((prev) => WORKBENCH_PRESETS[preset](prev));
        }}
        onResetLayout={() => {
          setWorkbenchLayout((prev) => resetPanelLayout(prev));
        }}
        onOpenSettings={() => setIsSettingsOpen(true)}
        onOpenProjects={onOpenProjects}
        onExit={onExit}
        onCloudSync={isGuestSession ? undefined : handleCloudSync}
        isCloudSyncing={isCloudSyncing}
        cloudRevision={isGuestSession ? null : cloudRevision}
        onOpenShareBadge={
          !isGuestSession && importSource?.repoFullName && !importSource?.isPrivate
            ? () => setIsShareBadgeModalOpen(true)
            : undefined
        }
        onOpenExportShare={() => {
          setExportShareInitialTab('share');
          setIsExportShareOpen(true);
        }}
        onSave={() => {
          void persistWorkspaceNow();
        }}
        onOpenQuickOpen={openQuickOpen}
        onOpenCommandPalette={openCommandPalette}
        renderViewContent={renderViewContent}
        editorAreaProps={{
          projectId: effectiveProjectId,
          layout: workbenchLayout.editorLayout,
          files: project.files,
          dirtyPaths,
          activeConflict: activeConflict ?? null,
          isDiffMode,
          onToggleDiffMode: () => setIsDiffMode((prev) => !prev),
          onResolveKeepMine: handleResolveKeepMine,
          onResolveUseExternal: handleResolveUseExternal,
          onSelectTab: (groupId, path) => {
            if (groupId === 'group-2') {
              setSplitActivePath(path);
            } else {
              setActivePath(path);
            }
          },
          onCloseTab: (groupId, path, event) => {
            if (groupId === 'group-2') {
              closeSplitTab(path, event);
            } else {
              closeTab(path, event);
            }
          },
          onCloseOtherTabs: closeOtherTabs,
          onGroupEditorClear: clearGroupEditorRef,
          onExecuteEmptyAction: (commandId) => {
            void executeWorkbenchCommand(commandId);
          },
          canOpenFolder: Boolean(onAddImport),
          onSplitEditor: (direction) => {
            if (isSplitActive) {
              setSplitDirection(direction);
            } else {
              const other =
                openPaths.find((p) => p !== activePath) ||
                project.files.find((f) => f.path !== activePath)?.path ||
                activePath;
              if (other) {
                setSplitDirection(direction);
                openToSide(other);
              }
            }
          },
          onCloseSplit: closeSplitPane,
          onMoveTabToOtherGroup: (path, fromGroupId) => {
            moveTabToOtherPane(path, fromGroupId === 'group-1' ? 'left' : 'right');
          },
          onSplitResize: (ratio) => setSplitRatio(ratio),
          onFileChange: handleChange,
          onEditorMount: handleEditorMount,
          onSplitEditorMount: handleSplitEditorMount,
          monacoLanguageForPath,
          isDark,
          monacoOptions,
        }}
        webcontainerState={webcontainer}
        runtimeSummary={runtimeSnapshot.statusSummary}
        onStartDevServer={() => {
          void handleStartDevServer();
        }}
        onStopIdleRuntimes={() => {
          void handleStopIdleRuntimes();
        }}
        onStopAllRuntimes={() => {
          void handleStopAllRuntimes();
        }}
        dirtyCount={dirtyPaths.size}
        isCodeAssistGenerating={codeAssistState.isGenerating}
        diagnostics={diagnostics}
        onOpenSnapshots={() => {
          if (isGuestSession) {
            toast('Time Machine checkpoints are disabled in disposable guest sessions.');
            return;
          }
          setIsSnapshotsOpen(true);
        }}
        onOpenVoiceCommands={() => setIsVoiceCommandsOpen(true)}
        onResetContainer={handleResetContainer}
        onNewTerminal={handleNewTerminal}
        onToggleSplitTerminal={handleToggleSplitTerminal}
        cursor={cursor}
        activeLanguage={activeLanguage}
      />

      {/* Fullscreen Preview Overlay */}
      {isPreviewFullscreen && (
        <div
          className="fixed inset-0 z-50 flex flex-col bg-[var(--background)] text-white shadow-2xl"
          role="dialog"
          aria-label="Fullscreen Live Preview"
        >
          <header className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--sidebar)] px-4">
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  activePreview?.url
                    ? 'bg-emerald-400 animate-pulse'
                    : staticFallbackDoc
                      ? 'bg-sky-400'
                      : 'bg-amber-400'
                } shrink-0`}
              />
              <span className="font-semibold text-xs text-white truncate">
                {activePreview?.label || (staticFallbackDoc ? 'Static HTML Preview' : 'Development Preview')}
              </span>
              <span
                data-testid="preview-only-status-badge"
                className={`hidden sm:inline-flex items-center rounded px-2 py-0.5 text-[11px] font-medium border ${
                  activePreview?.url
                    ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                    : staticFallbackDoc
                      ? 'bg-sky-500/10 text-sky-300 border-sky-500/20'
                      : 'bg-amber-500/10 text-amber-300 border-amber-500/20'
                }`}
              >
                {activePreview?.url ? 'Live Dev Server' : staticFallbackDoc ? 'Static Preview' : 'Waiting / Offline'}
              </span>
              <span className="hidden md:inline font-mono text-[10px] text-gray-400">
                {deviceViewport === 'mobile' ? '375px' : deviceViewport === 'tablet' ? '768px' : '100%'}
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  if (activePreview?.url) {
                    void handleReloadPreview();
                  } else if (staticFallbackDoc) {
                    setStaticPreviewReloadNonce((n) => n + 1);
                  }
                }}
                disabled={isReloadingPreview || (!activePreview?.url && !staticFallbackDoc)}
                className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-xs bg-[var(--card)] hover:bg-[var(--muted)] text-gray-200 transition-colors ${
                  !activePreview?.url && !staticFallbackDoc ? 'opacity-50 cursor-not-allowed' : ''
                }`}
                title="Reload preview"
                data-testid="fullscreen-preview-reload-btn"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isReloadingPreview ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline text-[11px]">
                  {isReloadingPreview ? 'Reloading...' : 'Reload'}
                </span>
              </button>

              <button
                type="button"
                onClick={handleOpenInNewTab}
                disabled={!activePreview?.url}
                className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-xs bg-[var(--card)] hover:bg-[var(--muted)] text-gray-200 transition-colors ${
                  !activePreview?.url ? 'opacity-50 cursor-not-allowed' : ''
                }`}
                title="Open in new tab"
                data-testid="fullscreen-preview-open-new-tab-btn"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span className="hidden sm:inline text-[11px]">New Tab</span>
              </button>

              <div className="hidden sm:flex items-center rounded border border-[var(--border)] bg-[var(--card)] p-0.5 text-[11px]" role="group" aria-label="Preferred preview viewport" data-testid="preview-only-viewport-group">
                {(['desktop', 'tablet', 'mobile'] as const).map((vp) => (
                  <button
                    key={vp}
                    type="button"
                    aria-pressed={deviceViewport === vp}
                    data-testid={`preview-only-vp-${vp}`}
                    onClick={() => setDeviceViewport(vp)}
                    className={`rounded px-2 py-0.5 capitalize transition-colors ${
                      deviceViewport === vp ? 'bg-[#0078d4] text-white font-medium' : 'text-gray-300 hover:text-white'
                    }`}
                  >
                    {vp}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={exitPreviewOnlyMode}
                data-testid="exit-preview-only-btn"
                className="flex items-center gap-1.5 rounded bg-[var(--primary)] text-[var(--primary-foreground)] hover:bg-[var(--accent)] px-3 py-1 text-xs font-semibold text-white transition-colors"
                title="Exit Preview-Only Mode (Esc or Alt+P)"
              >
                <Minimize2 className="h-3.5 w-3.5" />
                <span>Exit Preview-Only</span>
              </button>
            </div>
          </header>

          {(() => {
            const hostOrigin = typeof window !== 'undefined' ? window.location.origin : null;
            const fullscreenProvenance = activePreview?.url
              ? evaluatePreviewProvenance(
                  activePreview.url,
                  webcontainerService.getVerifiedPreviewOrigins(),
                  hostOrigin,
                )
              : null;
            if (activePreview?.url && fullscreenProvenance?.allowed) {
              const iframeAttrs = getPreviewIframeAttributes(fullscreenProvenance);
              return (
                <div className="flex flex-1 min-h-0 items-center justify-center bg-[#181818]">
                  <iframe
                    key={iframeAttrs.key}
                    ref={fullscreenIframeRef}
                    src={activePreview.url}
                    title="Fullscreen live preview"
                    onLoad={handleIframeLoad}
                    onError={handleIframeError}
                    style={{
                      width: deviceViewport === 'mobile' ? '375px' : deviceViewport === 'tablet' ? '768px' : '100%',
                    }}
                    className="h-full border-0 bg-white transition-all duration-200"
                    allow={iframeAttrs.allow}
                    sandbox={iframeAttrs.sandbox}
                    data-testid="fullscreen-preview-iframe"
                  />
                </div>
              );
            }
            if (staticFallbackDoc) {
              return (
                <div className="flex flex-1 min-h-0 items-center justify-center bg-[#181818]">
                  <iframe
                    key={`static-po-${staticPreviewReloadNonce}`}
                    ref={fullscreenIframeRef}
                    title="Preview-only static preview"
                    srcDoc={staticFallbackDoc}
                    sandbox="allow-scripts"
                    style={{
                      width: deviceViewport === 'mobile' ? '375px' : deviceViewport === 'tablet' ? '768px' : '100%',
                    }}
                    className="h-full border-0 bg-white transition-all duration-200"
                    data-testid="fullscreen-preview-iframe"
                  />
                </div>
              );
            }
            if (activePreview?.url && fullscreenProvenance && !fullscreenProvenance.allowed) {
              return (
                <div className="flex flex-1 flex-col items-center justify-center p-6 text-center text-[#858585]">
                  <p className="text-sm font-semibold text-white">Preview blocked by security policy</p>
                  <p className="text-xs text-[#858585] mt-1">
                    {fullscreenProvenance.reason || 'Unverified preview origin.'}
                  </p>
                </div>
              );
            }
            return (
              <div className="flex flex-1 flex-col items-center justify-center p-6 text-center text-[#858585]">
                <div className="h-8 w-8 rounded-full border-2 border-emerald-400 border-t-transparent animate-spin mb-4" />
                <p className="text-sm font-semibold text-white">Starting development server...</p>
                <p className="text-xs text-[#858585] mt-1">Live preview will appear as soon as the port opens.</p>
              </div>
            );
          })()}
        </div>
      )}

      {/* Hidden file & folder inputs */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".html,.htm,.css,.js,.mjs,.cjs,.jsx,.ts,.tsx,.vue,.json,.md,.txt,.zip,.env,.yml,.yaml,.toml"
        aria-label="Import files into workspace"
        className="hidden"
        data-testid="explorer-file-input"
        onChange={(event) => {
          const raw = Array.from(event.target.files ?? []);
          const clean = raw.filter((f) => !/(^|[/\\])node_modules([/\\]|$)/i.test(f.name));
          void submitFiles(clean);
          event.target.value = '';
        }}
      />
      <input
        ref={folderInputRef}
        type="file"
        multiple
        // @ts-expect-error — webkitdirectory is standard in Chromium
        webkitdirectory=""
        directory=""
        aria-label="Import folder into workspace"
        className="hidden"
        data-testid="explorer-folder-input"
        onChange={(event) => {
          const raw = Array.from(event.target.files ?? []);
          const clean = raw.filter((file) => {
            const relPath =
              (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
              file.name;
            return !/(^|[/\\])(node_modules|\.git|dist|build|\.next|\.nuxt|\.cache|coverage|\.turbo|vendor|__pycache__|\.venv|venv)([/\\]|$)/i.test(
              relPath,
            );
          });
          void submitFiles(clean);
          event.target.value = '';
        }}
      />

      {/* Modals */}
      <WorkbenchSettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        projectId={effectiveProjectId}
        projectName={projectName}
        settings={workbenchLayout.settings}
        onUpdateSettings={(newSettings) => {
          setWorkbenchLayout((prev) => ({
            ...prev,
            settings: { ...prev.settings, ...newSettings },
          }));
        }}
        onResetLayout={() => {
          setWorkbenchLayout((prev) => resetPanelLayout(prev));
        }}
      />

      <VoiceCommandPanel
        isOpen={isVoiceCommandsOpen}
        onClose={() => setIsVoiceCommandsOpen(false)}
      />

      {isRecoveryModalOpen && !isGuestSession && effectiveProjectId && (
        <Suspense fallback={null}>
          <LazyProjectFileRecoveryModal
            isOpen={isRecoveryModalOpen}
            projectId={effectiveProjectId}
            projectName={projectName}
            projectType={project.projectType}
            projectEntry={project.entry}
            importSource={importSource}
            currentFiles={project.files}
            onClose={() => setIsRecoveryModalOpen(false)}
            onRecovered={async (payload) => {
              if (effectiveProjectIdRef.current !== payload.projectId) return;
              lastSavedSnapshotRef.current = {
                projectId: payload.projectId,
                snapshot: snapshotOf(payload.nextFiles),
              };
              projectFilesMirrorRef.current = payload.nextFiles;
              const touchedSet = new Set([...payload.updatedPaths, ...payload.removedPaths]);
              const nextDirty = new Set(dirtyPathsMirrorRef.current);
              let dirtyChanged = false;
              for (const p of touchedSet) {
                if (nextDirty.delete(p)) dirtyChanged = true;
              }
              if (dirtyChanged) {
                dirtyPathsMirrorRef.current = nextDirty;
                setDirtyPaths(nextDirty);
              }
              if (payload.removedPaths.length > 0) {
                const removedSet = new Set(payload.removedPaths);
                setOpenPaths((prev) => prev.filter((p) => !removedSet.has(p)));
                setSplitOpenPaths((prev) => prev.filter((p) => !removedSet.has(p)));
                setActivePath((prev) =>
                  prev && removedSet.has(prev) ? (payload.nextFiles[0]?.path ?? null) : prev,
                );
                setSplitActivePath((prev) => (prev && removedSet.has(prev) ? null : prev));
              }
              if (onProjectFilesRecovered) {
                await onProjectFilesRecovered(payload);
              } else {
                for (const file of payload.nextFiles) {
                  if (touchedSet.has(file.path)) {
                    onChangeFile(file.path, file.content, payload.projectId);
                  }
                }
                for (const rem of payload.removedPaths) {
                  onDeleteFile?.(rem);
                }
                const target = captureSyncTarget(payload.projectId);
                await webcontainerService.mountProject(
                  payload.nextFiles,
                  undefined,
                  payload.updatedRecord?.projectType ?? project.projectType,
                  payload.projectId,
                );
                if (isSyncTargetCurrent(target)) {
                  webcontainerService.requestRestart('Project files recovered');
                }
              }
            }}
          />
        </Suspense>
      )}

      {isSnapshotsOpen && !isGuestSession && (
        <LazyChunkBoundary
          key={`snapshot-boundary-${effectiveProjectId}-${snapshotChunkAttempt}`}
          label="Project Time Machine"
          variant="modal"
          testId="snapshot-chunk-error"
          onRetry={() => setSnapshotChunkAttempt((n) => n + 1)}
          onClose={() => setIsSnapshotsOpen(false)}
        >
          <Suspense
            fallback={
              <div
                role="dialog"
                aria-modal="true"
                aria-label="Loading Project Time Machine"
                data-testid="time-machine-loading"
                className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 backdrop-blur-[1px] p-4"
              >
                <div className="flex items-center gap-3 rounded-md border border-[#3c3c3c] bg-[#252526] px-4 py-3 text-xs text-[#cccccc] shadow-2xl">
                  <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-[#0078d4] border-t-transparent" aria-hidden="true" />
                  <span>Loading Project Time Machine...</span>
                  <button
                    type="button"
                    onClick={() => setIsSnapshotsOpen(false)}
                    className="ml-2 rounded border border-[#3c3c3c] px-2 py-0.5 text-[11px] text-[#cccccc] hover:bg-[#37373d]"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            }
          >
            <LazySnapshotManagerModal
              key={effectiveProjectId}
              isOpen={isSnapshotsOpen}
              onClose={() => setIsSnapshotsOpen(false)}
              onRestore={handleRestoreSnapshot}
              onPreview={() => {
                setIsSnapshotsOpen(true);
              }}
              projectId={effectiveProjectId}
              projectType={project.projectType}
              currentFiles={project.files}
              dirtyPaths={dirtyPaths}
              onApplyRestoredFiles={handleApplyRestoredFiles}
            />
          </Suspense>
        </LazyChunkBoundary>
      )}

      {timelineDiffState && (
        <Suspense fallback={null}>
          <FileTimelineDiffModal
            isOpen={Boolean(timelineDiffState)}
            onClose={() => setTimelineDiffState(null)}
            projectId={effectiveProjectId}
            filePath={timelineDiffState.filePath}
            selectedRevision={timelineDiffState.revision}
            allRevisions={timelineDiffState.allRevisions}
            currentFiles={project.files}
            isDirty={dirtyPaths.has(timelineDiffState.filePath)}
            onApplySingleFile={handleApplySingleFileRestore}
          />
        </Suspense>
      )}

      {isStorageLabOpen && (
        <LazyChunkBoundary
          label="Browser Storage State Lab"
          variant="modal"
          testId="storage-lab-chunk-error"
          onRetry={() => setStorageLabChunkAttempt((n) => n + 1)}
          onClose={() => setIsStorageLabOpen(false)}
        >
          <Suspense fallback={null}>
            <LazyStorageLabModal
              key={effectiveProjectId}
              isOpen={isStorageLabOpen}
              contextId={effectiveProjectId}
              contextName={projectName}
              onClose={() => setIsStorageLabOpen(false)}
              onRestoreFocus={() => {
                editorRef.current?.focus();
              }}
            />
          </Suspense>
        </LazyChunkBoundary>
      )}

      {isVisualRegressionOpen && (
        <LazyChunkBoundary
          label="Visual Regression Board"
          variant="modal"
          testId="vr-chunk-error"
          onRetry={() => setVisualRegressionChunkAttempt((n) => n + 1)}
          onClose={() => setIsVisualRegressionOpen(false)}
        >
          <Suspense fallback={null}>
            <LazyVisualRegressionModal
              key={effectiveProjectId}
              isOpen={isVisualRegressionOpen}
              projectId={effectiveProjectId}
              projectName={projectName}
              previewElementRef={previewIframeRef}
              previewMode={activePreview?.url ? 'webcontainer' : detectedNativeRuntime ? 'native' : 'static'}
              previewRevision={previewRevision}
              onClose={() => setIsVisualRegressionOpen(false)}
              onRestoreFocus={() => {
                editorRef.current?.focus();
              }}
            />
          </Suspense>
        </LazyChunkBoundary>
      )}

      {isDebugLabOpen && (
        <LazyChunkBoundary
          label="Debug & Run Lab"
          variant="modal"
          testId="debug-lab-chunk-error"
          onRetry={() => setDebugLabChunkAttempt((n) => n + 1)}
          onClose={() => setIsDebugLabOpen(false)}
        >
          <Suspense fallback={null}>
            <LazyDebugLabModal
              key={effectiveProjectId}
              isOpen={isDebugLabOpen}
              initialTab={debugLabInitialTab}
              projectId={effectiveProjectId}
              projectName={projectName}
              projectFiles={project.files}
              activeFilePath={activePath}
              onNavigateToLocation={(uri: string, line?: number, col?: number) => {
                navigateToLocation(uri, line ?? 1, col ?? 1);
              }}
              onCreateOrUpdateProjectFile={
                onCreateFile
                  ? (filePath: string, content: string) => {
                      onCreateFile(filePath, content);
                    }
                  : undefined
              }
              onClose={() => setIsDebugLabOpen(false)}
              onRestoreFocus={() => {
                editorRef.current?.focus();
              }}
            />
          </Suspense>
        </LazyChunkBoundary>
      )}

      {isDesignLabOpen && (
        <LazyChunkBoundary
          label="Preview & Design Lab"
          variant="modal"
          testId="design-lab-chunk-error"
          onRetry={() => setDesignLabChunkAttempt((n) => n + 1)}
          onClose={() => setIsDesignLabOpen(false)}
        >
          <Suspense fallback={null}>
            <LazyDesignLabModal
              key={effectiveProjectId}
              isOpen={isDesignLabOpen}
              initialTab={designLabInitialTab}
              projectId={effectiveProjectId}
              projectName={projectName}
              projectFiles={project.files}
              previewIframeRef={previewIframeRef}
              onClose={() => setIsDesignLabOpen(false)}
              onRestoreFocus={() => {
                editorRef.current?.focus();
              }}
            />
          </Suspense>
        </LazyChunkBoundary>
      )}

      {isProjectToolsOpen && (
        <LazyChunkBoundary
          label="Project Tools"
          variant="modal"
          testId="project-tools-chunk-error"
          onRetry={() => setProjectToolsChunkAttempt((n) => n + 1)}
          onClose={() => {
            setIsProjectToolsOpen(false);
            setPendingPastedImageFile(null);
          }}
        >
          <Suspense fallback={null}>
            <LazyProjectToolsModal
              key={effectiveProjectId}
              isOpen={isProjectToolsOpen}
              initialTab={projectToolsInitialTab}
              pendingImageFile={pendingPastedImageFile}
              projectId={effectiveProjectId}
              projectName={projectName}
              projectFiles={project.files}
              activeFilePath={activePath}
              latestBuffers={(() => {
                const buffers: Record<string, string> = {};
                const allModels = monacoRef.current?.editor?.getModels?.() ?? [];
                for (const m of allModels) {
                  const uriStr = m.uri?.toString?.() ?? '';
                  if (!isModelOwnedByProject(uriStr, effectiveProjectId)) continue;
                  const parsed = parseProjectModelUriPath(uriStr);
                  if (parsed?.path) {
                    buffers[parsed.path] = m.getValue();
                  }
                }
                const activeVal = editorRef.current?.getModel?.()?.getValue?.();
                if (activePath && typeof activeVal === 'string') {
                  buffers[activePath] = activeVal;
                }
                return buffers;
              })()}
              onCreateAssetFile={(assetPath: string, content: string) => {
                if (!onCreateFile) return false;
                const result = onCreateFile(assetPath, content);
                if (result !== false) {
                  void defaultIdeRuntimeBridge.syncEditorWrite(effectiveProjectId, assetPath, content);
                  return true;
                }
                return false;
              }}
              onUpdateProjectFile={(filePath: string, content: string) => {
                onChangeFile(filePath, content);
                void defaultIdeRuntimeBridge.syncEditorWrite(effectiveProjectId, filePath, content);
              }}
              onDeleteProjectFile={(filePath: string) => {
                if (!onDeleteFile) return false;
                const res = onDeleteFile(filePath);
                if (res !== false) {
                  setOpenPaths((prev) => prev.filter((p) => p !== filePath));
                  setSplitOpenPaths((prev) => prev.filter((p) => p !== filePath));
                  setActivePath((prev) => (prev === filePath ? null : prev));
                  setSplitActivePath((prev) => (prev === filePath ? null : prev));
                  return true;
                }
                return false;
              }}
              onRenameProjectFile={(oldPath: string, newPath: string) => {
                if (!onRenameFile) return false;
                const res = onRenameFile(oldPath, newPath);
                if (res !== false) {
                  void defaultIdeRuntimeBridge.syncEditorRename(effectiveProjectId, oldPath, newPath);
                  const remapList = (paths: string[]) => paths.map((p) => remapPath(p, oldPath, newPath));
                  setOpenPaths(remapList);
                  setSplitOpenPaths(remapList);
                  setActivePath((cur) => (cur === null ? cur : remapPath(cur, oldPath, newPath)));
                  setSplitActivePath((cur) => (cur === null ? cur : remapPath(cur, oldPath, newPath)));
                  return true;
                }
                return false;
              }}
              onApplyAtomicPatch={async (
                nextFiles: ProjectFile[],
                baseline: Map<string, string>,
                meta: { projectId: string },
              ) => {
                if (meta.projectId !== effectiveProjectId) {
                  return { ok: false, error: 'Project changed while patch was being applied.' };
                }
                if (effectiveProjectId && effectiveProjectId !== 'default-project' && !isGuestSession) {
                  const saveRes = await saveProjectFiles(effectiveProjectId, nextFiles, baseline);
                  if (!saveRes.persisted) {
                    if (saveRes.conflicts && saveRes.conflicts.length > 0) {
                      return {
                        ok: false,
                        conflicts: saveRes.conflicts,
                        error: `Conflict detected: ${saveRes.conflicts.join(', ')} changed in another tab since preview. Refresh the patch before retrying.`,
                      };
                    }
                    if (saveRes.projectMissing) {
                      return {
                        ok: false,
                        projectMissing: true,
                        error: 'Patch blocked: this project was deleted in another tab.',
                      };
                    }
                    return { ok: false, error: 'Failed to persist patched files to IndexedDB.' };
                  }
                  if (lastSavedSnapshotRef.current.projectId === effectiveProjectId) {
                    lastSavedSnapshotRef.current = { projectId: effectiveProjectId, snapshot: saveRes.snapshot };
                  }
                }
                const currentList = projectFilesMirrorRef.current;
                const currentMap = new Map(currentList.map((f) => [f.path, f]));
                const nextPaths = new Set(nextFiles.map((f) => f.path));
                for (const nf of nextFiles) {
                  const existing = currentMap.get(nf.path);
                  if (existing) {
                    if (existing.content !== nf.content) {
                      onChangeFile(nf.path, nf.content);
                      void defaultIdeRuntimeBridge.syncEditorWrite(effectiveProjectId, nf.path, nf.content);
                    }
                  } else {
                    onCreateFile?.(nf.path, nf.content);
                    void defaultIdeRuntimeBridge.syncEditorWrite(effectiveProjectId, nf.path, nf.content);
                  }
                }
                const removedPaths: string[] = [];
                for (const cur of currentList) {
                  if (!nextPaths.has(cur.path)) {
                    removedPaths.push(cur.path);
                    onDeleteFile?.(cur.path);
                  }
                }
                if (removedPaths.length > 0) {
                  const removedSet = new Set(removedPaths);
                  setOpenPaths((prev) => prev.filter((p) => !removedSet.has(p)));
                  setSplitOpenPaths((prev) => prev.filter((p) => !removedSet.has(p)));
                  setActivePath((prev) => (prev && removedSet.has(prev) ? (nextFiles[0]?.path ?? null) : prev));
                  setSplitActivePath((prev) => (prev && removedSet.has(prev) ? null : prev));
                }
                dirtyPathsMirrorRef.current = new Set();
                setDirtyPaths(new Set());
                return { ok: true };
              }}
              onGetEditorSelection={() => {
                const ed = editorRef.current;
                const sel = ed?.getSelection?.();
                const curPath = activePathMirrorRef.current || activePath;
                if (!curPath) return null;
                if (sel) {
                  return {
                    filePath: curPath,
                    startLine: Math.max(1, sel.startLineNumber),
                    endLine: Math.max(sel.startLineNumber, sel.endLineNumber),
                  };
                }
                const pos = ed?.getPosition?.();
                const line = pos?.lineNumber ?? 1;
                return { filePath: curPath, startLine: line, endLine: line };
              }}
              onInsertEditorSnippet={(snippet: string) => {
                const ed = editorRef.current;
                const sel = ed?.getSelection?.();
                if (ed && sel) {
                  ed.executeEdits('asset-paste', [{ range: sel, text: snippet, forceMoveMarkers: true }]);
                  ed.focus();
                } else if (activePath) {
                  const cur = project.files.find((f) => f.path === activePath)?.content ?? '';
                  onChangeFile(activePath, `${cur}\n${snippet}`);
                }
              }}
              onNavigateToLocation={(filePath: string, line = 1, column = 1) => {
                openFile(filePath);
                window.setTimeout(() => {
                  const ed = editorRef.current;
                  if (ed) {
                    ed.setPosition({ lineNumber: Math.max(1, line), column: Math.max(1, column) });
                    ed.revealLineInCenter(Math.max(1, line));
                    ed.focus();
                  }
                }, 60);
              }}
              onExportZipFallback={onExportGuestZip}
              onClose={() => {
                setIsProjectToolsOpen(false);
                setPendingPastedImageFile(null);
              }}
              onRestoreFocus={() => {
                editorRef.current?.focus();
              }}
            />
          </Suspense>
        </LazyChunkBoundary>
      )}

      {isDataToolsOpen && (
        <LazyChunkBoundary
          label="Data and Binary Tools"
          variant="modal"
          testId="data-tools-chunk-error"
          onRetry={() => setDataToolsChunkAttempt((n) => n + 1)}
          onClose={() => setIsDataToolsOpen(false)}
        >
          <Suspense fallback={null}>
            <LazyDataToolsModal
              key={effectiveProjectId}
              isOpen={isDataToolsOpen}
              initialTab={dataToolsInitialTab}
              projectId={effectiveProjectId}
              projectName={projectName}
              projectFiles={project.files}
              onCreateOrUpdateFile={(filePath: string, content: string) => {
                if (project.files.some((f) => f.path === filePath)) {
                  onChangeFile(filePath, content);
                  return true;
                }
                if (!onCreateFile) return false;
                return onCreateFile(filePath, content) !== false;
              }}
              onNavigateToLocation={(filePath: string, line = 1, column = 1) => {
                openFile(filePath);
                window.setTimeout(() => {
                  const ed = editorRef.current;
                  if (ed) {
                    ed.setPosition({ lineNumber: Math.max(1, line), column: Math.max(1, column) });
                    ed.revealLineInCenter(Math.max(1, line));
                    ed.focus();
                  }
                }, 60);
              }}
              onClose={() => setIsDataToolsOpen(false)}
              onRestoreFocus={() => {
                editorRef.current?.focus();
              }}
            />
          </Suspense>
        </LazyChunkBoundary>
      )}

      {isPerfToolsOpen && (
        <LazyChunkBoundary
          label="Performance Tools"
          variant="modal"
          testId="perf-tools-chunk-error"
          onRetry={() => setPerfToolsChunkAttempt((n) => n + 1)}
          onClose={() => setIsPerfToolsOpen(false)}
        >
          <Suspense fallback={null}>
            <LazyPerfToolsModal
              key={effectiveProjectId}
              isOpen={isPerfToolsOpen}
              initialTab={perfToolsInitialTab}
              projectId={effectiveProjectId}
              projectName={projectName}
              projectFiles={project.files}
              onClose={() => setIsPerfToolsOpen(false)}
              onRestoreFocus={() => {
                editorRef.current?.focus();
              }}
            />
          </Suspense>
        </LazyChunkBoundary>
      )}

      {isExportShareOpen && (
        <LazyChunkBoundary
          label="Export & Share"
          variant="modal"
          testId="export-share-chunk-error"
          onRetry={() => setExportShareChunkAttempt((n) => n + 1)}
          onClose={() => setIsExportShareOpen(false)}
        >
          <Suspense fallback={null}>
            <LazyExportShareModal
              key={effectiveProjectId}
              isOpen={isExportShareOpen}
              initialTab={exportShareInitialTab}
              project={project}
              previewRef={previewIframeRef as React.RefObject<HTMLElement>}
              projectName={projectName}
              projectId={effectiveProjectId}
              onClose={() => setIsExportShareOpen(false)}
              onRestoreFocus={() => {
                editorRef.current?.focus();
              }}
            />
          </Suspense>
        </LazyChunkBoundary>
      )}

      {isExternalLibraryManagerOpen && (
        <LazyChunkBoundary
          label="External Library Manager"
          variant="modal"
          testId="external-lib-chunk-error"
          onRetry={() => setExternalLibChunkAttempt((n) => n + 1)}
          onClose={() => setIsExternalLibraryManagerOpen(false)}
        >
          <Suspense fallback={null}>
            <LazyExternalLibraryManager
              key={effectiveProjectId}
              isOpen={isExternalLibraryManagerOpen}
              onClose={() => setIsExternalLibraryManagerOpen(false)}
              libraries={externalLibraries}
              projectName={projectName}
              projectType={project.projectType}
              supportsExternalLibraries={project.projectType === 'plain' && !detectedNativeRuntime}
              unsupportedReason={
                detectedNativeRuntime
                  ? 'External CDN tag injection is unavailable for native runtime projects. Manage packages with the active runtime instead.'
                  : project.projectType !== 'plain'
                    ? `External CDN tag injection is only supported for plain HTML/CSS/JS projects. Add dependencies in package.json for ${project.projectType} projects.`
                    : undefined
              }
              onRestoreFocus={() => {
                editorRef.current?.focus();
              }}
              onLibrariesChange={(nextLibraries) => {
                if (!onExternalLibrariesChange) {
                  return {
                    ok: false,
                    error: 'External library persistence is unavailable in this view.',
                  };
                }
                return onExternalLibrariesChange(effectiveProjectId, nextLibraries);
              }}
            />
          </Suspense>
        </LazyChunkBoundary>
      )}

      {isSnippetManagerOpen && (
        <LazyChunkBoundary
          label="Snippet Manager"
          variant="modal"
          testId="snippet-chunk-error"
          onRetry={() => setSnippetChunkAttempt((n) => n + 1)}
          onClose={() => setIsSnippetManagerOpen(false)}
        >
          <Suspense fallback={null}>
            <LazySnippetManagerModal
              key={effectiveProjectId}
              isOpen={isSnippetManagerOpen}
              projectId={effectiveProjectId}
              activeFilePath={activePath}
              activeModelUri={editorRef.current?.getModel()?.uri?.toString() ?? null}
              onRestoreFocus={() => {
                editorRef.current?.focus();
              }}
              onClose={() => setIsSnippetManagerOpen(false)}
              currentCode={{
                html: project.files.find((f) => f.path.endsWith('.html'))?.content ?? '',
                css: project.files.find((f) => f.path.endsWith('.css'))?.content ?? '',
                javascript:
                  project.files.find((f) => /\.(?:js|mjs|jsx|ts|tsx)$/i.test(f.path))?.content ?? '',
              }}
              onInsertSnippet={(snippet, scope: SnippetMutationScope) => {
                const editor = editorRef.current;
                const model = editor?.getModel() ?? null;
                const currentActivePath = activePathMirrorRef.current ?? '';
                const validation = validateSnippetMutationScope(scope, {
                  activeProjectId: effectiveProjectIdRef.current,
                  activePath: currentActivePath,
                  requireActivePathMatch: Boolean(scope.targetPath),
                  modelUri: model?.uri?.toString() ?? null,
                  isModelDisposed: model ? model.isDisposed() : false,
                });
                if (!validation.allowed) {
                  toast.error(validation.message || 'Snippet insert cancelled.');
                  return;
                }
                const targetPath = currentActivePath || scope.targetPath;
                const activeExt = targetPath.split('.').pop()?.toLowerCase() ?? '';
                let text = '';
                if (activeExt === 'css' && snippet.css.trim()) {
                  text = snippet.css;
                } else if (/^(?:js|mjs|jsx|ts|tsx)$/.test(activeExt) && snippet.javascript.trim()) {
                  text = snippet.javascript;
                } else if (activeExt === 'html' && snippet.html.trim()) {
                  text = snippet.html;
                } else {
                  text = [snippet.html, snippet.css, snippet.javascript].filter((p) => p.trim()).join('\n\n');
                }
                if (!text) return;
                if (editor && model && !model.isDisposed()) {
                  const selection = editor.getSelection();
                  if (selection) {
                    editor.executeEdits('snippet-insert', [
                      { range: selection, text, forceMoveMarkers: true },
                    ]);
                    editor.pushUndoStop();
                    onChangeFile(targetPath, model.getValue());
                    editor.focus();
                    toast.success(`Inserted snippet "${snippet.name}"`);
                    return;
                  }
                }
                const existing = projectFilesMirrorRef.current.find((f) => f.path === targetPath)?.content ?? '';
                onChangeFile(targetPath, existing ? `${existing}\n\n${text}` : text);
                toast.success(`Inserted snippet "${snippet.name}" into ${targetPath}`);
              }}
              onLoadSnippet={(snippet, scope: SnippetMutationScope) => {
                const liveFiles = projectFilesMirrorRef.current;
                const targetPath =
                  snippet.type === 'css'
                    ? liveFiles.find((f) => f.path.endsWith('.css'))?.path ?? 'style.css'
                    : snippet.type === 'javascript'
                      ? liveFiles.find((f) => /\.(?:js|mjs|jsx|ts|tsx)$/i.test(f.path))?.path ?? 'script.js'
                      : liveFiles.find((f) => f.path.endsWith('.html'))?.path ?? 'index.html';
                const validation = validateSnippetMutationScope(
                  { originProjectId: scope.originProjectId, targetPath },
                  { activeProjectId: effectiveProjectIdRef.current },
                );
                if (!validation.allowed) {
                  toast.error(validation.message || 'Snippet replacement cancelled.');
                  return true;
                }
                const targetContent =
                  snippet.type === 'css'
                    ? snippet.css
                    : snippet.type === 'javascript'
                      ? snippet.javascript
                      : snippet.html || [snippet.html, snippet.css, snippet.javascript].filter((p) => p.trim()).join('\n\n');
                const existing = liveFiles.find((f) => f.path === targetPath);
                const isActiveTarget = activePathMirrorRef.current === targetPath;
                const editor = editorRef.current;
                const model = editor?.getModel() ?? null;
                const currentModelUri = isActiveTarget && model && !model.isDisposed()
                  ? model.uri.toString()
                  : null;
                if (existing && existing.content.length > 0 && existing.content !== targetContent) {
                  setPendingSnippetReplace({
                    originProjectId: scope.originProjectId,
                    originProjectName: projectName || scope.originProjectId,
                    targetPath,
                    targetContent,
                    targetModelUri: currentModelUri,
                    snippetName: snippet.name,
                    existingExists: true,
                  });
                  return true;
                }
                if (editor && model && !model.isDisposed() && isActiveTarget) {
                  editor.executeEdits('snippet-replace', [
                    { range: model.getFullModelRange(), text: targetContent, forceMoveMarkers: true },
                  ]);
                  editor.pushUndoStop();
                  onChangeFile(targetPath, model.getValue());
                  editor.focus();
                } else if (existing) {
                  onChangeFile(targetPath, targetContent);
                } else {
                  onCreateFile?.(targetPath, targetContent);
                }
                toast.success(`Replaced "${targetPath}" with snippet "${snippet.name}".`);
                return true;
              }}
            />
          </Suspense>
        </LazyChunkBoundary>
      )}

      {pendingSnippetReplace && (
        <div
          className="fixed inset-0 z-[99995] flex items-center justify-center bg-black/55 p-4"
          onClick={() => {
            setPendingSnippetReplace(null);
            editorRef.current?.focus();
          }}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="snippet-replace-confirm-title"
            aria-describedby="snippet-replace-confirm-desc"
            data-testid="snippet-replace-confirm-dialog"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-lg border border-stroke-dark bg-product p-4 shadow-2xl"
          >
            <h2 id="snippet-replace-confirm-title" className="text-sm font-semibold text-content-primary">
              Replace Current File?
            </h2>
            <p id="snippet-replace-confirm-desc" className="mt-2 text-xs text-content-secondary">
              Replace <code className="rounded bg-product-elevated px-1 py-0.5 text-content-primary">{pendingSnippetReplace.targetPath}</code> in project{' '}
              <strong className="text-content-primary">{pendingSnippetReplace.originProjectName}</strong> with snippet{' '}
              <strong className="text-content-primary">{pendingSnippetReplace.snippetName}</strong>? Unrelated files will not be changed.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                ref={snippetReplaceCancelRef}
                type="button"
                data-testid="snippet-replace-cancel"
                onClick={() => {
                  setPendingSnippetReplace(null);
                  editorRef.current?.focus();
                }}
                className="rounded border border-stroke-dark bg-product-soft px-3 py-1.5 text-xs font-medium text-content-primary hover:bg-product-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="snippet-replace-confirm"
                onClick={confirmPendingSnippetReplace}
                className="rounded bg-accent px-3 py-1.5 text-xs font-medium text-accent-fg hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                Replace File
              </button>
            </div>
          </div>
        </div>
      )}

      {isSyntaxRewriteOpen && (
        <Suspense fallback={null}>
          <SyntaxRewriteModal
            isOpen={isSyntaxRewriteOpen}
            onClose={() => setIsSyntaxRewriteOpen(false)}
            projectId={effectiveProjectId}
            files={project.files}
            activeFilePath={activePath}
            onApplyUpdates={handleApplySyntaxRewriteUpdates}
          />
        </Suspense>
      )}
      {pendingVisualProposal && (
        <Suspense fallback={null}>
          <VisualEditDiffModal
            isOpen={Boolean(pendingVisualProposal)}
            proposal={pendingVisualProposal}
            currentFiles={project.files}
            activeProjectId={effectiveProjectId}
            compareMode={loadVisualEditSettings().diffCompareMode}
            onClose={() => setPendingVisualProposal(null)}
            onApply={handleApplyVisualPatch}
          />
        </Suspense>
      )}
      {isWebsiteAuditOpen && (
        <Suspense fallback={null}>
          <WebsiteQualityAuditorModal
            isOpen={isWebsiteAuditOpen}
            onClose={() => setIsWebsiteAuditOpen(false)}
            projectId={effectiveProjectId}
            projectName={projectName}
            files={project.files}
            previewIframeRef={previewIframeRef}
            isStaticSrcDocPreview={!activePreview?.url && Boolean(staticFallbackDoc)}
            onNavigateToSource={navigateToLocation}
          />
        </Suspense>
      )}
      {copySourcePath && (
        <Suspense fallback={null}>
          <CopyToProjectModal
            isOpen={true}
            sourceProjectId={effectiveProjectId}
            sourceProjectName={projectName}
            sourcePath={copySourcePath}
            workingSourceFile={project.files.find((f) => f.path === copySourcePath) ?? null}
            isSourceDirty={dirtyPaths.has(copySourcePath)}
            destinationOptions={openProjectTabs
              .filter((t) => t.id !== effectiveProjectId)
              .map((t) => ({ id: t.id, name: t.name }))}
            onClose={() => setCopySourcePath(null)}
            onCopied={(result) => {
              onCopiedFileToProject?.(result);
              toast.success(`Copied "${copySourcePath}" to "${result.destinationPath}".`);
            }}
          />
        </Suspense>
      )}

      {isTrustDialogOpen && (() => {
        const cmdInfo = webcontainerService.detectCommands(project.files);
        const hooks = inspectPackageLifecycleHooks(project.files);
        const fw = cmdInfo.frameworkInfo;
        const fwLabel = fw
          ? FRAMEWORK_LABELS[fw.primaryFramework] || fw.displayName
          : 'Web Project';
        return (
          <RepositoryTrustDialog
            isOpen={isTrustDialogOpen}
            onClose={() => setIsTrustDialogOpen(false)}
            repository={{
              fullName: importSource?.repoFullName || projectName,
              url: importSource?.repoUrl || 'https://github.com',
              ref: importSource?.ref || 'snapshot',
              commitSha: importSource?.commitSha,
              subdirectory: importSource?.subdirectory,
              isPrivate: importSource?.isPrivate,
              importKind: importSource?.importKind || 'public-snapshot',
            }}
            frameworkLabel={fwLabel}
            runtimeSupport={fw?.runtimeSupport}
            commandInfo={cmdInfo}
            lifecycleHooks={hooks}
            mode="ide"
            onImportOnly={() => {
              runtimeTrustRegistry.revokeConsent(effectiveProjectId);
              setTrustRevision((n) => n + 1);
              setIsTrustDialogOpen(false);
            }}
            onTrustAndRun={() => {
              runtimeTrustRegistry.grantConsent(effectiveProjectId, {
                source: importSource?.repoFullName || projectName,
                sourceRevision: importSource?.commitSha,
                executionConfigHash: computeExecutionConfigHash(project.files),
              });
              setTrustRevision((n) => n + 1);
              setIsTrustDialogOpen(false);
              const { webcontainer: wcDriver, nativeRuntime: nativeDriver } = buildCoordinatorDrivers();
              void projectStartupCoordinator.start({
                projectId: effectiveProjectId,
                files: project.files,
                dependencies: project.dependencies,
                projectType: project.projectType,
                trustLevel: trustLevelRef.current,
                importSource: importSourceRef.current
                  ? {
                      repoFullName: importSourceRef.current.repoFullName,
                      commitSha: importSourceRef.current.commitSha,
                    }
                  : undefined,
                trigger: 'manual-start',
                ignoreResourceRecommendation: true,
                webcontainer: wcDriver,
                nativeRuntime: nativeDriver,
                evaluateTrust: (pid, files) => evaluateProjectTrust(pid, files),
              });
            }}
          />
        );
      })()}

      {isShareBadgeModalOpen && importSource && !importSource.isPrivate && (
        <OpenInGbCoderModal
          isOpen={isShareBadgeModalOpen}
          onClose={() => setIsShareBadgeModalOpen(false)}
          importSource={importSource}
          projectName={projectName}
        />
      )}

      {/* Command Palette (unified authoritative registry) */}
      <CommandPalette
        isOpen={isCommandPaletteOpen}
        quickInputPosition={workbenchLayout.quickInputPosition ?? 'center'}
        onClose={() => {
          setIsCommandPaletteOpen(false);
          setTimeout(() => restoreActiveEditorFocus(), 20);
        }}
        onRestoreFocus={restoreActiveEditorFocus}
        commands={workbenchCommands}
        onExecuteCommand={executeWorkbenchCommand}
        files={project.files}
        activeFilePath={activePath}
        activeFileContent={
          getActiveMonacoEditor()?.getModel()?.getValue() ??
          (activePath ? project.files.find((f) => f.path === activePath)?.content ?? null : null)
        }
        onSelectFile={(path) => {
          navigateToLocation(path);
        }}
        onGoToLine={(line, column) => {
          const ed = getActiveMonacoEditor();
          if (!ed) return;
          ed.revealPositionInCenter({ lineNumber: line, column }, 0);
          ed.setPosition({ lineNumber: line, column });
          ed.focus();
        }}
        onSelectSymbol={(sym: PaletteSymbolItem) => {
          navigateToLocation(sym.path, sym.line, sym.column ?? 1);
        }}
        initialMode={commandPaletteMode}
        isGuestSession={isGuestSession}
      />

      <WorkbenchActionModal
        request={actionModalRequest}
        onClose={() => setActionModalRequest(null)}
        onRestoreFocus={restoreActiveEditorFocus}
      />
    </>
  );
};

export default VSCodeMode;
