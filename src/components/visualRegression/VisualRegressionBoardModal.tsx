import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronDown,
  Columns2,
  Info,
  Layers,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { isGuestProjectId } from '../../services/guest/guestIdentity';
import {
  RESPONSIVE_PRESETS,
  type ResponsivePresetId,
  type ViewportOrientation,
} from '../../services/preview/responsivePreviewStore';
import {
  captureAuthorizedPreviewOnce,
  decodeAndValidateImportedImage,
  detectVisualCaptureCapabilities,
  startAuthorizedCaptureSession,
  stopAllActiveVisualCaptureStreams,
  type LiveCaptureSession,
} from '../../services/visualRegression/visualCaptureService';
import {
  compareImageDataUrls,
  terminateVisualComparisonWorker,
} from '../../services/visualRegression/visualComparisonService';
import {
  approveResultAsBaseline,
  createVisualScenario,
  deleteVisualScenario,
  getProjectVisualStorageBytes,
  getVisualImage,
  listProjectScenarios,
  listScenarioResults,
  loadVisualSettings,
  rejectComparisonResult,
  renameVisualScenario,
  saveComparisonResult,
  saveScenarioCapture,
  saveVisualSettings,
} from '../../services/visualRegression/visualRegressionStore';
import type {
  VisualComparisonResultRecord,
  VisualImageRecord,
  VisualRegressionSettings,
  VisualResultStatus,
  VisualScenarioRecord,
} from '../../services/visualRegression/visualRegressionTypes';
import { VscBadge, VscButton } from '../ui/vscPrimitives';

export interface VisualRegressionBoardModalProps {
  isOpen: boolean;
  projectId: string;
  projectName: string;
  previewElementRef: React.RefObject<HTMLIFrameElement | HTMLElement | null>;
  previewMode: 'static' | 'webcontainer' | 'native';
  previewRevision?: number;
  onClose: () => void;
  onRestoreFocus?: () => void;
}

type ViewMode = 'side-by-side' | 'baseline' | 'current' | 'difference' | 'overlay';
type StatusFilter = 'all' | 'review' | 'match' | 'no-baseline';

const STATUS_META: Record<
  VisualResultStatus,
  { label: string; tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger' }
> = {
  'no-baseline': { label: 'No Baseline', tone: 'neutral' },
  'awaiting-capture': { label: 'Awaiting Capture', tone: 'neutral' },
  capturing: { label: 'Capturing', tone: 'accent' },
  comparing: { label: 'Comparing', tone: 'accent' },
  match: { label: 'Match', tone: 'success' },
  'difference-detected': { label: 'Difference Detected', tone: 'warning' },
  'exceeds-tolerance': { label: 'Exceeds Tolerance', tone: 'danger' },
  'incompatible-dimensions': { label: 'Incompatible Size', tone: 'danger' },
  'capture-denied': { label: 'Capture Denied', tone: 'warning' },
  'capture-unavailable': { label: 'Capture Unavailable', tone: 'neutral' },
  'comparison-cancelled': { label: 'Cancelled', tone: 'neutral' },
  error: { label: 'Error', tone: 'danger' },
  approved: { label: 'Approved', tone: 'success' },
};

function sourceLabel(src: VisualImageRecord['source'] | undefined): string {
  if (src === 'display-media-element') return 'Live Element Capture';
  if (src === 'display-media-region') return 'Live Region Capture';
  if (src === 'display-media-cropped') return 'Live Tab Crop (Legacy)';
  if (src === 'imported-image') return 'Imported Image';
  if (src === 'diff-engine') return 'Diff Engine';
  return 'Unknown';
}

export const VisualRegressionBoardModal: React.FC<VisualRegressionBoardModalProps> = ({
  isOpen,
  projectId,
  projectName,
  previewElementRef,
  previewMode,
  previewRevision = 0,
  onClose,
  onRestoreFocus,
}) => {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const nestedDialogOpenRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const importTargetRoleRef = useRef<'baseline' | 'current'>('current');
  const compareAbortRef = useRef<AbortController | null>(null);
  const liveSessionRef = useRef<LiveCaptureSession | null>(null);
  const activeProjectRef = useRef(projectId);
  activeProjectRef.current = projectId;
  const activeScenarioIdRef = useRef<string | null>(null);
  const captureEpochRef = useRef(0);
  const autoCaptureInFlightRef = useRef(false);
  const loadSeqRef = useRef(0);

  const isGuest = isGuestProjectId(projectId);
  const capabilities = useMemo(() => detectVisualCaptureCapabilities(), []);

  const [scenarios, setScenarios] = useState<VisualScenarioRecord[]>([]);
  const [resultsByScenario, setResultsByScenario] = useState<Record<string, VisualComparisonResultRecord | null>>({});
  const [historyByScenario, setHistoryByScenario] = useState<Record<string, VisualComparisonResultRecord[]>>({});
  const [storageBytes, setStorageBytes] = useState<number>(0);
  const [selectedScenarioId, setSelectedScenarioId] = useState<string | null>(null);
  activeScenarioIdRef.current = selectedScenarioId;
  const [baselineImg, setBaselineImg] = useState<VisualImageRecord | null>(null);
  const [currentImg, setCurrentImg] = useState<VisualImageRecord | null>(null);
  const [diffImg, setDiffImg] = useState<VisualImageRecord | null>(null);

  const [viewportFilter, setViewportFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [viewMode, setViewMode] = useState<ViewMode>('side-by-side');
  const [diffZoom, setDiffZoom] = useState<'fit' | '100' | '150' | '200'>('fit');
  const [overlayOpacity, setOverlayOpacity] = useState(50);
  const [renamingScenarioId, setRenamingScenarioId] = useState<string | null>(null);
  const [renamingScenarioText, setRenamingScenarioText] = useState('');

  const [settings, setSettings] = useState<VisualRegressionSettings>(() => loadVisualSettings());
  const [autoStreamActive, setAutoStreamActive] = useState(false);

  const [loading, setLoading] = useState(false);
  const [busyState, setBusyState] = useState<'idle' | 'capturing' | 'comparing' | 'approving' | 'deleting'>('idle');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Create scenario UI
  const [creatorOpen, setCreatorOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newPresetId, setNewPresetId] = useState<ResponsivePresetId>('desktop');
  const [presetMenuOpen, setPresetMenuOpen] = useState(false);
  const [customWidth, setCustomWidth] = useState('1024');
  const [customHeight, setCustomHeight] = useState('768');
  const [newOrientation, setNewOrientation] = useState<ViewportOrientation>('landscape');

  // Confirmation dialogs
  const [confirmApproveOpen, setConfirmApproveOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  useEffect(() => {
    nestedDialogOpenRef.current = confirmApproveOpen || confirmDeleteOpen || presetMenuOpen;
  }, [confirmApproveOpen, confirmDeleteOpen, presetMenuOpen]);

  const stopLiveSession = useCallback(() => {
    captureEpochRef.current += 1;
    autoCaptureInFlightRef.current = false;
    if (liveSessionRef.current) {
      liveSessionRef.current.stop();
      liveSessionRef.current = null;
    }
    stopAllActiveVisualCaptureStreams();
    setAutoStreamActive(false);
  }, []);

  // Ensure any active capture stream stops immediately when modal closes
  useEffect(() => {
    if (!isOpen) {
      compareAbortRef.current?.abort();
      stopLiveSession();
      terminateVisualComparisonWorker();
    }
  }, [isOpen, stopLiveSession]);

  // Cleanup on unmount / project change
  useEffect(() => {
    return () => {
      compareAbortRef.current?.abort();
      stopLiveSession();
      terminateVisualComparisonWorker();
    };
  }, [stopLiveSession, projectId]);

  // Initial focus capture & restore (once per open)
  useEffect(() => {
    if (!isOpen) return;
    const prev = document.activeElement;
    if (prev instanceof HTMLElement && prev !== document.body && prev !== document.documentElement) {
      lastFocusedRef.current = prev;
    } else {
      lastFocusedRef.current = null;
    }
    const timer = window.setTimeout(() => closeBtnRef.current?.focus(), 10);
    return () => {
      window.clearTimeout(timer);
      const target = lastFocusedRef.current;
      if (target && target.isConnected) {
        window.requestAnimationFrame(() => target.focus());
      } else if (onRestoreFocus) {
        window.requestAnimationFrame(() => onRestoreFocus());
      }
    };
  }, [isOpen, onRestoreFocus]);

  // Keyboard Escape + Tab focus trap
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (presetMenuOpen) {
          setPresetMenuOpen(false);
        } else if (confirmApproveOpen) {
          setConfirmApproveOpen(false);
        } else if (confirmDeleteOpen) {
          setConfirmDeleteOpen(false);
        } else {
          onClose();
        }
        return;
      }
      if (e.key !== 'Tab') return;
      const container = dialogRef.current;
      if (!container) return;
      const focusable = Array.from(
        container.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [isOpen, onClose, confirmApproveOpen, confirmDeleteOpen, presetMenuOpen]);

  const loadAllScenarios = useCallback(
    async (preferredScenarioId?: string | null) => {
      const targetProject = activeProjectRef.current;
      const seq = ++loadSeqRef.current;
      setLoading(true);
      const res = await listProjectScenarios(targetProject, targetProject);
      if (seq !== loadSeqRef.current || activeProjectRef.current !== targetProject) return;
      if (!res.ok) {
        setLoading(false);
        setErrorMessage(res.error ?? 'Failed to load visual scenarios.');
        return;
      }
      setScenarios(res.scenarios);

      const latestMap: Record<string, VisualComparisonResultRecord | null> = {};
      const histMap: Record<string, VisualComparisonResultRecord[]> = {};
      for (const scen of res.scenarios) {
        const list = await listScenarioResults(targetProject, scen.id, targetProject);
        latestMap[scen.id] = list[0] ?? null;
        histMap[scen.id] = list;
      }
      const bytes = await getProjectVisualStorageBytes(targetProject, targetProject);
      if (seq !== loadSeqRef.current || activeProjectRef.current !== targetProject) return;
      setResultsByScenario(latestMap);
      setHistoryByScenario(histMap);
      setStorageBytes(bytes);
      setLoading(false);

      const candidate =
        preferredScenarioId && res.scenarios.some((s) => s.id === preferredScenarioId)
          ? preferredScenarioId
          : selectedScenarioId && res.scenarios.some((s) => s.id === selectedScenarioId)
            ? selectedScenarioId
            : res.scenarios[0]?.id ?? null;
      setSelectedScenarioId(candidate);
    },
    [selectedScenarioId],
  );

  useEffect(() => {
    if (!isOpen) return;
    void loadAllScenarios();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, projectId]);

  const selectedScenario = useMemo(
    () => scenarios.find((s) => s.id === selectedScenarioId) ?? null,
    [scenarios, selectedScenarioId],
  );
  const selectedScenarioRef = useRef<VisualScenarioRecord | null>(selectedScenario);
  selectedScenarioRef.current = selectedScenario;
  const previewModeRef = useRef(previewMode);
  previewModeRef.current = previewMode;
  const selectedResult = selectedScenario ? resultsByScenario[selectedScenario.id] ?? null : null;

  useEffect(() => {
    let cancelled = false;
    const targetProject = projectId;
    async function loadImages() {
      if (!selectedScenario) {
        setBaselineImg(null);
        setCurrentImg(null);
        setDiffImg(null);
        return;
      }
      const [b, c, d] = await Promise.all([
        getVisualImage(targetProject, selectedScenario.approvedBaselineId, targetProject),
        getVisualImage(targetProject, selectedScenario.currentCaptureId, targetProject),
        getVisualImage(targetProject, selectedResult?.diffImageId, targetProject),
      ]);
      if (cancelled || activeProjectRef.current !== targetProject) return;
      setBaselineImg(b);
      setCurrentImg(c);
      setDiffImg(d);
    }
    void loadImages();
    return () => {
      cancelled = true;
    };
  }, [projectId, selectedScenario, selectedResult]);

  const filteredScenarios = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return scenarios.filter((s) => {
      if (viewportFilter !== 'all' && s.viewportId !== viewportFilter) return false;
      if (q && !s.name.toLowerCase().includes(q) && !s.viewportLabel.toLowerCase().includes(q)) {
        return false;
      }
      const latest = resultsByScenario[s.id];
      const st: VisualResultStatus = !s.approvedBaselineId
        ? 'no-baseline'
        : latest?.status ?? 'awaiting-capture';
      if (statusFilter === 'match') return st === 'match' || st === 'approved';
      if (statusFilter === 'no-baseline') return st === 'no-baseline';
      if (statusFilter === 'review') {
        return (
          st === 'difference-detected' ||
          st === 'exceeds-tolerance' ||
          st === 'incompatible-dimensions'
        );
      }
      return true;
    });
  }, [scenarios, resultsByScenario, viewportFilter, statusFilter, searchQuery]);

  const updateSetting = <K extends keyof VisualRegressionSettings>(
    key: K,
    value: VisualRegressionSettings[K],
  ) => {
    const next = saveVisualSettings({ [key]: value });
    setSettings(next);
  };

  const handleCreateScenario = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);
    const preset = RESPONSIVE_PRESETS.find((p) => p.id === newPresetId);
    let w = preset ? preset.width : Number(customWidth);
    let h = preset ? preset.height : Number(customHeight);
    if (newOrientation === 'landscape' && w < h) [w, h] = [h, w];
    if (newOrientation === 'portrait' && w > h) [w, h] = [h, w];
    const label = preset ? preset.label : `Custom ${w}x${h}`;

    const res = await createVisualScenario({
      projectId,
      name: newName,
      viewportId: newPresetId,
      viewportLabel: label,
      viewportWidth: w,
      viewportHeight: h,
      orientation: newOrientation,
      expectedProjectId: activeProjectRef.current,
    });
    if (!res.ok || !res.scenario) {
      setErrorMessage(res.error ?? 'Failed to create scenario.');
      return;
    }
    setNewName('');
    setCreatorOpen(false);
    setStatusMessage(`Created scenario "${res.scenario.name}" (${res.scenario.viewportLabel}).`);
    await loadAllScenarios(res.scenario.id);
  };

  const runComparisonForScenario = useCallback(
    async (
      scen: VisualScenarioRecord,
      baselineOverride?: VisualImageRecord | null,
      currentOverride?: VisualImageRecord | null,
    ) => {
      const targetProject = activeProjectRef.current;
      const b =
        baselineOverride ??
        (await getVisualImage(targetProject, scen.approvedBaselineId, targetProject));
      const c =
        currentOverride ??
        (await getVisualImage(targetProject, scen.currentCaptureId, targetProject));

      if (!b) {
        setErrorMessage('Create an approved baseline before running comparison.');
        return;
      }
      if (!c) {
        setErrorMessage('Capture or import a current screenshot before comparing.');
        return;
      }

      compareAbortRef.current?.abort();
      const controller = new AbortController();
      compareAbortRef.current = controller;
      setBusyState('comparing');
      setErrorMessage(null);
      setStatusMessage(null);

      const cmp = await compareImageDataUrls({
        baselineDataUrl: b.dataUrl,
        currentDataUrl: c.dataUrl,
        pixelTolerance: settings.pixelTolerance,
        allowedDiffPercent: settings.allowedDiffPercent,
        signal: controller.signal,
      });

      if (controller.signal.aborted || activeProjectRef.current !== targetProject) {
        setBusyState('idle');
        return;
      }

      const saved = await saveComparisonResult({
        projectId: targetProject,
        scenarioId: scen.id,
        expectedProjectId: activeProjectRef.current,
        result: {
          baselineId: b.id,
          baselineRevision: scen.revision,
          currentCaptureId: c.id,
          status: cmp.status,
          approvalState:
            cmp.status === 'difference-detected' || cmp.status === 'exceeds-tolerance'
              ? 'pending'
              : 'none',
          comparedPixels: cmp.comparedPixels,
          differingPixels: cmp.differingPixels,
          diffPercent: cmp.diffPercent,
          pixelTolerance: cmp.pixelTolerance,
          allowedDiffPercent: cmp.allowedDiffPercent,
          maxChannelDelta: cmp.maxChannelDelta,
          baselineWidth: cmp.baselineWidth,
          baselineHeight: cmp.baselineHeight,
          currentWidth: cmp.currentWidth,
          currentHeight: cmp.currentHeight,
          algorithm: cmp.algorithm,
          message: cmp.message,
        },
        diffImage: cmp.diffDataUrl
          ? {
              dataUrl: cmp.diffDataUrl,
              width: cmp.baselineWidth,
              height: cmp.baselineHeight,
              viewportWidth: b.viewportWidth,
              viewportHeight: b.viewportHeight,
              sha256: cmp.diffSha256 ?? '',
              bytes: cmp.diffBytes,
            }
          : null,
      });

      setBusyState('idle');
      if (!saved.ok) {
        setErrorMessage(saved.error ?? 'Failed to save comparison result.');
        return;
      }

      if (cmp.status === 'match') {
        setStatusMessage('Comparison complete: Match (0 differing pixels). Approved baseline unchanged.');
      } else if (cmp.status === 'incompatible-dimensions') {
        setErrorMessage(cmp.message ?? 'Baseline and current image dimensions do not match.');
      } else {
        setStatusMessage(
          `Comparison complete: ${STATUS_META[cmp.status].label} (${cmp.diffPercent}% differing, ${cmp.differingPixels} px). Approved baseline unchanged.`,
        );
      }
      await loadAllScenarios(scen.id);
    },
    [settings.pixelTolerance, settings.allowedDiffPercent, loadAllScenarios],
  );

  const runComparisonRef = useRef(runComparisonForScenario);
  runComparisonRef.current = runComparisonForScenario;

  // Opt-in Automatic Comparison when user keeps an authorized live capture stream open.
  // Never auto-approves baselines; aborts cleanly on disable, close, switch, or track end.
  useEffect(() => {
    if (!isOpen || !settings.autoCompareEnabled || !autoStreamActive) return;
    if (!selectedScenario?.approvedBaselineId || !liveSessionRef.current?.isActive()) return;
    if (!previewElementRef.current || previewRevision <= 0) return;

    const scheduledEpoch = captureEpochRef.current;
    const scheduledProject = activeProjectRef.current;
    const scheduledScenarioId = selectedScenario.id;

    const timer = window.setTimeout(async () => {
      if (autoCaptureInFlightRef.current) return;
      if (
        captureEpochRef.current !== scheduledEpoch ||
        activeProjectRef.current !== scheduledProject ||
        activeScenarioIdRef.current !== scheduledScenarioId ||
        !liveSessionRef.current?.isActive() ||
        !previewElementRef.current
      ) {
        return;
      }
      const liveScenario = selectedScenarioRef.current;
      if (!liveScenario || !liveScenario.approvedBaselineId) return;

      autoCaptureInFlightRef.current = true;
      try {
        const cap = await liveSessionRef.current.captureFrame(
          previewElementRef.current,
          liveScenario.viewportWidth,
          liveScenario.viewportHeight,
          previewModeRef.current,
          undefined,
          liveSessionRef.current.source === 'display-media-region'
            ? {
                onBeforeGrabFrame: () => {
                  if (backdropRef.current) backdropRef.current.style.visibility = 'hidden';
                },
                onAfterGrabFrame: () => {
                  if (backdropRef.current) backdropRef.current.style.visibility = '';
                },
              }
            : undefined,
        );
        if (
          captureEpochRef.current !== scheduledEpoch ||
          activeProjectRef.current !== scheduledProject ||
          activeScenarioIdRef.current !== scheduledScenarioId
        ) {
          return;
        }
        if (!cap.ok || !cap.image) {
          if (cap.status === 'capture-unavailable' || cap.status === 'capture-denied') {
            stopLiveSession();
            updateSetting('autoCompareEnabled', false);
            setStatusMessage(cap.error ?? 'Auto-compare stopped because the authorized capture session ended.');
          }
          return;
        }
        const saved = await saveScenarioCapture({
          projectId: scheduledProject,
          scenarioId: scheduledScenarioId,
          role: 'current',
          image: cap.image,
          expectedProjectId: activeProjectRef.current,
        });
        if (
          captureEpochRef.current !== scheduledEpoch ||
          activeProjectRef.current !== scheduledProject ||
          activeScenarioIdRef.current !== scheduledScenarioId
        ) {
          return;
        }
        if (saved.ok && saved.scenario && saved.imageRecord) {
          await runComparisonRef.current(saved.scenario, undefined, saved.imageRecord);
        }
      } finally {
        autoCaptureInFlightRef.current = false;
      }
    }, settings.debounceMs);

    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewRevision, settings.autoCompareEnabled, autoStreamActive, isOpen, selectedScenario?.id, settings.debounceMs]);

  const handleCapturePreview = async (role: 'baseline' | 'current') => {
    if (!selectedScenario) return;
    setBusyState('capturing');
    setErrorMessage(null);
    setStatusMessage(null);
    const targetProject = activeProjectRef.current;
    const targetScenarioId = selectedScenario.id;
    const targetEpoch = captureEpochRef.current;

    const cap = await captureAuthorizedPreviewOnce({
      previewElement: previewElementRef.current,
      viewportWidth: selectedScenario.viewportWidth,
      viewportHeight: selectedScenario.viewportHeight,
      previewMode,
      onBeforeRegionGrab: () => {
        if (backdropRef.current) backdropRef.current.style.visibility = 'hidden';
      },
      onAfterRegionGrab: () => {
        if (backdropRef.current) backdropRef.current.style.visibility = '';
      },
    });

    if (
      activeProjectRef.current !== targetProject ||
      activeScenarioIdRef.current !== targetScenarioId ||
      captureEpochRef.current !== targetEpoch
    ) {
      setBusyState('idle');
      return;
    }

    if (!cap.ok || !cap.image) {
      setBusyState('idle');
      setErrorMessage(cap.error ?? 'Preview capture failed.');
      return;
    }

    const saved = await saveScenarioCapture({
      projectId: targetProject,
      scenarioId: targetScenarioId,
      role,
      image: cap.image,
      expectedProjectId: activeProjectRef.current,
    });
    setBusyState('idle');
    if (!saved.ok || !saved.scenario) {
      setErrorMessage(saved.error ?? 'Failed to store captured screenshot.');
      return;
    }
    setStatusMessage(
      `${role === 'baseline' ? 'Baseline' : 'Current'} screenshot captured (${cap.image.width}x${cap.image.height} px, ${sourceLabel(cap.image.source)}).`,
    );
    await loadAllScenarios(saved.scenario.id);
  };

  const handleToggleAutoCompare = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    if (autoStreamActive) {
      updateSetting('autoCompareEnabled', false);
      stopLiveSession();
      setStatusMessage('Automatic comparison disabled and capture stream stopped.');
      return;
    }
    if (!capabilities.safeLiveCaptureAvailable) {
      setErrorMessage(capabilities.platformNote);
      return;
    }
    if (!previewElementRef.current) {
      setErrorMessage('Open the Live Preview panel before enabling automatic comparison.');
      return;
    }
    const targetProject = activeProjectRef.current;
    const started = await startAuthorizedCaptureSession({
      previewElement: previewElementRef.current,
      onEnded: (reason) => {
        captureEpochRef.current += 1;
        autoCaptureInFlightRef.current = false;
        liveSessionRef.current = null;
        setAutoStreamActive(false);
        updateSetting('autoCompareEnabled', false);
        setStatusMessage(
          reason
            ? `Capture stopped: ${reason} Existing results preserved.`
            : 'Capture session ended. Automatic comparison stopped; existing results preserved.',
        );
      },
    });
    if (activeProjectRef.current !== targetProject) {
      started.session?.stop();
      return;
    }
    if (!started.ok || !started.session) {
      updateSetting('autoCompareEnabled', false);
      setErrorMessage(started.error ?? 'Could not authorize live capture for auto-compare.');
      return;
    }
    liveSessionRef.current = started.session;
    setAutoStreamActive(true);
    updateSetting('autoCompareEnabled', true);
    setStatusMessage(
      `Opt-in automatic comparison enabled (${sourceLabel(started.session.source)}). Approved baselines are never replaced automatically.`,
    );
  };

  const triggerImport = (role: 'baseline' | 'current') => {
    importTargetRoleRef.current = role;
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedScenario) return;
    setBusyState('capturing');
    setErrorMessage(null);
    setStatusMessage(null);
    const targetProject = activeProjectRef.current;

    const decoded = await decodeAndValidateImportedImage(
      file,
      selectedScenario.viewportWidth,
      selectedScenario.viewportHeight,
    );
    if (activeProjectRef.current !== targetProject) {
      setBusyState('idle');
      return;
    }
    if (!decoded.ok || !decoded.image) {
      setBusyState('idle');
      setErrorMessage(decoded.error ?? 'Failed to import screenshot.');
      return;
    }

    const role = importTargetRoleRef.current;
    const saved = await saveScenarioCapture({
      projectId: targetProject,
      scenarioId: selectedScenario.id,
      role,
      image: decoded.image,
      expectedProjectId: activeProjectRef.current,
    });
    setBusyState('idle');
    if (!saved.ok || !saved.scenario) {
      setErrorMessage(saved.error ?? 'Failed to store imported screenshot.');
      return;
    }
    setStatusMessage(
      `Imported real image as ${role === 'baseline' ? 'Baseline' : 'Current'} (${decoded.image.width}x${decoded.image.height} px, labeled Imported Image).`,
    );
    await loadAllScenarios(saved.scenario.id);
  };

  const handleConfirmApprove = async () => {
    if (!selectedScenario || !selectedResult) return;
    setBusyState('approving');
    setErrorMessage(null);
    setStatusMessage(null);
    const res = await approveResultAsBaseline({
      projectId,
      scenarioId: selectedScenario.id,
      resultId: selectedResult.id,
      expectedBaselineRevision: selectedResult.baselineRevision,
      expectedProjectId: activeProjectRef.current,
    });
    setBusyState('idle');
    setConfirmApproveOpen(false);
    if (!res.ok) {
      setErrorMessage(res.error ?? 'Approval failed.');
      return;
    }
    setStatusMessage(
      `Approved new baseline for "${selectedScenario.name}" (${selectedScenario.viewportLabel}). All other baselines remain untouched.`,
    );
    await loadAllScenarios(selectedScenario.id);
  };

  const handleRejectResult = async () => {
    if (!selectedScenario || !selectedResult) return;
    const res = await rejectComparisonResult({
      projectId,
      scenarioId: selectedScenario.id,
      resultId: selectedResult.id,
      expectedProjectId: activeProjectRef.current,
    });
    if (!res.ok) {
      setErrorMessage(res.error ?? 'Failed to mark result rejected.');
      return;
    }
    setStatusMessage('Existing approved baseline retained; current diff marked rejected.');
    await loadAllScenarios(selectedScenario.id);
  };

  const handleConfirmDelete = async () => {
    if (!selectedScenario) return;
    setBusyState('deleting');
    const deletedName = selectedScenario.name;
    const res = await deleteVisualScenario({
      projectId,
      scenarioId: selectedScenario.id,
      expectedProjectId: activeProjectRef.current,
    });
    setBusyState('idle');
    setConfirmDeleteOpen(false);
    if (!res.ok) {
      setErrorMessage(res.error ?? 'Failed to delete scenario.');
      return;
    }
    setStatusMessage(`Deleted scenario "${deletedName}". Project source files and other scenarios remain untouched.`);
    setSelectedScenarioId(null);
    await loadAllScenarios(null);
  };

  if (!isOpen) return null;

  const activePreset = RESPONSIVE_PRESETS.find((p) => p.id === newPresetId);
  const selectedStatus: VisualResultStatus = !selectedScenario
    ? 'awaiting-capture'
    : !selectedScenario.approvedBaselineId
      ? 'no-baseline'
      : selectedResult?.status ?? 'awaiting-capture';

  return (
    <div
      ref={backdropRef}
      className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/60 p-2 sm:p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !nestedDialogOpenRef.current) onClose();
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        onChange={(e) => void handleImportFile(e)}
        data-testid="vr-import-file-input"
      />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        data-testid="visual-regression-modal"
        className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-lg border border-stroke-strong bg-surface-raised text-content-primary shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-stroke-subtle px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Columns2 className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <h2 id={titleId} className="text-sm font-semibold text-content-primary sm:text-base">
                Visual Regression Board
              </h2>
              <VscBadge tone={isGuest ? 'warning' : 'accent'} testId="vr-context-badge">
                {isGuest ? 'GUEST MEMORY ONLY' : 'LOCAL INDEXEDDB'}
              </VscBadge>
              <VscBadge
                tone={capabilities.safeLiveCaptureAvailable ? 'success' : 'neutral'}
                testId="vr-capability-badge"
              >
                {capabilities.elementCaptureAvailable
                  ? 'ELEMENT CAPTURE'
                  : capabilities.regionCaptureAvailable
                    ? 'REGION CAPTURE'
                    : 'IMPORT ONLY'}
              </VscBadge>
              {autoStreamActive && (
                <VscBadge tone="danger" testId="vr-live-capture-indicator">
                  LIVE CAPTURE ACTIVE
                </VscBadge>
              )}
            </div>
            <p id={descId} className="mt-0.5 text-xs text-content-secondary">
              {isGuest ? 'Guest Session' : 'Project'}: {projectName} | Compare actual preview captures or imported screenshots without modifying source files.
            </p>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close Visual Regression Board dialog"
            data-testid="vr-close-btn"
            className="rounded p-1 text-content-secondary hover:bg-surface-overlay hover:text-content-primary focus:outline-none focus:ring-2 focus:ring-accent"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto p-3 text-xs sm:p-4">
          {/* Privacy & capability disclosure */}
          <div
            data-testid="vr-capability-banner"
            className="mb-3 flex flex-wrap items-start justify-between gap-2 rounded border border-stroke-subtle bg-surface-base p-3 text-content-secondary"
          >
            <div className="flex min-w-0 items-start gap-2">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <div className="min-w-0">
                <p className="font-medium text-content-primary">
                  Actual Capture Privacy & Sandbox Boundary
                </p>
                <p className="mt-0.5">{capabilities.platformNote}</p>
                {isGuest && (
                  <p className="mt-0.5 text-content-primary">
                    Guest sessions store visual baselines in tab memory only; all data clears when the session ends.
                  </p>
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <VscButton
                variant={autoStreamActive ? 'danger' : 'secondary'}
                size="sm"
                disabled={!autoStreamActive && !capabilities.safeLiveCaptureAvailable}
                onClick={() => void handleToggleAutoCompare()}
                data-testid="vr-auto-compare-toggle"
              >
                {autoStreamActive ? 'Auto-Compare: ON (Stop)' : 'Auto-Compare: OFF'}
              </VscButton>
            </div>
          </div>

          {errorMessage && (
            <div
              role="alert"
              data-testid="vr-error-alert"
              className="mb-3 flex items-start gap-2 rounded border border-danger/50 bg-surface-base p-2.5 text-danger"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{errorMessage}</span>
            </div>
          )}
          {statusMessage && (
            <div
              role="status"
              data-testid="vr-status-alert"
              className="mb-3 flex items-start gap-2 rounded border border-stroke-subtle bg-surface-base p-2.5 text-content-primary"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
              <span>{statusMessage}</span>
            </div>
          )}

          {/* Top Toolbar: New Scenario + Tolerance Controls */}
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded border border-stroke-subtle bg-surface-base p-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <VscButton
                variant="primary"
                size="sm"
                onClick={() => setCreatorOpen((o) => !o)}
                data-testid="vr-new-scenario-btn"
                icon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                New Scenario
              </VscButton>
              <VscButton
                variant="secondary"
                size="sm"
                disabled={loading}
                onClick={() => void loadAllScenarios()}
                data-testid="vr-refresh-btn"
                icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />}
              >
                Refresh
              </VscButton>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5" title="How different two pixel colors must be before counting as changed">
                <span className="text-content-secondary">Pixel tol (%)</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  value={Math.round(settings.pixelTolerance * 100)}
                  onChange={(e) => {
                    const pct = Math.min(100, Math.max(0, Number(e.target.value) || 0));
                    updateSetting('pixelTolerance', pct / 100);
                  }}
                  aria-label="Pixel color tolerance percentage"
                  data-testid="vr-pixel-tolerance-input"
                  className="w-16 rounded border border-stroke-strong bg-surface-raised px-2 py-1 text-right font-mono text-xs text-content-primary focus:border-accent focus:outline-none"
                />
              </label>
              <label className="flex items-center gap-1.5" title="Maximum percentage of changed pixels allowed before marking Exceeds Tolerance">
                <span className="text-content-secondary">Allowed diff (%)</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={0.1}
                  value={settings.allowedDiffPercent}
                  onChange={(e) => {
                    const pct = Math.min(100, Math.max(0, Number(e.target.value) || 0));
                    updateSetting('allowedDiffPercent', pct);
                  }}
                  aria-label="Allowed differing pixel percentage"
                  data-testid="vr-allowed-diff-input"
                  className="w-16 rounded border border-stroke-strong bg-surface-raised px-2 py-1 text-right font-mono text-xs text-content-primary focus:border-accent focus:outline-none"
                />
              </label>
            </div>
          </div>

          {/* Inline Scenario Creator (custom ARIA listbox, zero native <select>) */}
          {creatorOpen && (
            <form
              onSubmit={(e) => void handleCreateScenario(e)}
              data-testid="vr-scenario-form"
              className="mb-3 space-y-2 rounded border border-stroke-subtle bg-surface-base p-3"
            >
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <label className="block">
                  <span className="mb-1 block text-[11px] font-medium text-content-secondary">
                    Scenario Name
                  </span>
                  <input
                    type="text"
                    required
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="e.g. Hero Card Header"
                    data-testid="vr-scenario-name-input"
                    className="w-full rounded border border-stroke-strong bg-surface-raised px-2.5 py-1.5 text-xs text-content-primary focus:border-accent focus:outline-none"
                  />
                </label>

                <div className="relative">
                  <span className="mb-1 block text-[11px] font-medium text-content-secondary">
                    Viewport Preset
                  </span>
                  <button
                    type="button"
                    aria-haspopup="listbox"
                    aria-expanded={presetMenuOpen}
                    onClick={() => setPresetMenuOpen((o) => !o)}
                    data-testid="vr-viewport-preset-trigger"
                    className="flex w-full items-center justify-between rounded border border-stroke-strong bg-surface-raised px-2.5 py-1.5 text-xs text-content-primary focus:border-accent focus:outline-none"
                  >
                    <span>
                      {activePreset
                        ? `${activePreset.label} (${activePreset.width}x${activePreset.height})`
                        : `Custom (${customWidth}x${customHeight})`}
                    </span>
                    <ChevronDown className="h-3.5 w-3.5 text-content-muted" aria-hidden="true" />
                  </button>
                  {presetMenuOpen && (
                    <ul
                      role="listbox"
                      aria-label="Viewport presets"
                      className="absolute left-0 right-0 z-30 mt-1 max-h-48 overflow-y-auto rounded border border-stroke-strong bg-surface-raised py-1 shadow-lg"
                    >
                      {RESPONSIVE_PRESETS.map((p) => (
                        <li key={p.id}>
                          <button
                            type="button"
                            role="option"
                            aria-selected={newPresetId === p.id}
                            data-testid={`vr-preset-option-${p.id}`}
                            onClick={() => {
                              setNewPresetId(p.id);
                              setNewOrientation(p.defaultOrientation);
                              setPresetMenuOpen(false);
                            }}
                            className={`w-full px-3 py-1.5 text-left text-xs hover:bg-surface-overlay ${
                              newPresetId === p.id ? 'bg-surface-overlay font-medium text-accent' : 'text-content-primary'
                            }`}
                          >
                            {p.label} ({p.width}x{p.height})
                          </button>
                        </li>
                      ))}
                      <li>
                        <button
                          type="button"
                          role="option"
                          aria-selected={newPresetId === 'custom'}
                          data-testid="vr-preset-option-custom"
                          onClick={() => {
                            setNewPresetId('custom');
                            setPresetMenuOpen(false);
                          }}
                          className={`w-full px-3 py-1.5 text-left text-xs hover:bg-surface-overlay ${
                            newPresetId === 'custom' ? 'bg-surface-overlay font-medium text-accent' : 'text-content-primary'
                          }`}
                        >
                          Custom Size
                        </button>
                      </li>
                    </ul>
                  )}
                </div>

                <div>
                  <span className="mb-1 block text-[11px] font-medium text-content-secondary">
                    Orientation
                  </span>
                  <div className="flex gap-1.5">
                    {(['portrait', 'landscape'] as const).map((ori) => (
                      <button
                        key={ori}
                        type="button"
                        onClick={() => setNewOrientation(ori)}
                        className={`flex-1 rounded border px-2 py-1.5 text-xs capitalize ${
                          newOrientation === ori
                            ? 'border-accent bg-surface-raised font-medium text-content-primary'
                            : 'border-stroke-subtle bg-surface-raised text-content-secondary hover:bg-surface-overlay'
                        }`}
                      >
                        {ori}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {newPresetId === 'custom' && (
                <div className="flex flex-wrap gap-2">
                  <label className="flex items-center gap-1.5">
                    <span className="text-content-secondary">Width</span>
                    <input
                      type="number"
                      min={200}
                      max={3840}
                      value={customWidth}
                      onChange={(e) => setCustomWidth(e.target.value)}
                      className="w-20 rounded border border-stroke-strong bg-surface-raised px-2 py-1 font-mono text-xs text-content-primary"
                    />
                  </label>
                  <label className="flex items-center gap-1.5">
                    <span className="text-content-secondary">Height</span>
                    <input
                      type="number"
                      min={200}
                      max={3840}
                      value={customHeight}
                      onChange={(e) => setCustomHeight(e.target.value)}
                      className="w-20 rounded border border-stroke-strong bg-surface-raised px-2 py-1 font-mono text-xs text-content-primary"
                    />
                  </label>
                </div>
              )}

              <div className="flex justify-end gap-2">
                <VscButton variant="secondary" size="sm" onClick={() => setCreatorOpen(false)}>
                  Cancel
                </VscButton>
                <VscButton type="submit" variant="primary" size="sm" data-testid="vr-scenario-save-btn">
                  Create Scenario
                </VscButton>
              </div>
            </form>
          )}

          {/* Filters */}
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search scenarios..."
              aria-label="Search visual scenarios"
              data-testid="vr-search-input"
              className="h-7 w-44 rounded border border-stroke-strong bg-surface-raised px-2 text-[11px] text-content-primary focus:border-accent focus:outline-none"
            />
            <span className="text-[11px] font-mono text-content-muted" data-testid="vr-storage-usage">
              Storage: {(storageBytes / 1024).toFixed(1)} KiB
            </span>
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter by viewport">
              {[
                { id: 'all', label: 'All Viewports' },
                { id: 'desktop', label: 'Desktop' },
                { id: 'laptop', label: 'Laptop' },
                { id: 'tablet', label: 'Tablet' },
                { id: 'mobile', label: 'Mobile' },
                { id: 'small-mobile', label: 'Small Mobile' },
                { id: 'custom', label: 'Custom' },
              ].map((vf) => (
                <button
                  key={vf.id}
                  type="button"
                  aria-pressed={viewportFilter === vf.id}
                  data-testid={`vr-filter-vp-${vf.id}`}
                  onClick={() => setViewportFilter(vf.id)}
                  className={`rounded border px-2 py-1 text-[11px] transition-colors ${
                    viewportFilter === vf.id
                      ? 'border-accent bg-surface-base font-medium text-content-primary'
                      : 'border-stroke-subtle bg-surface-raised text-content-secondary hover:bg-surface-overlay'
                  }`}
                >
                  {vf.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter by status">
              {[
                { id: 'all' as const, label: 'All Status' },
                { id: 'review' as const, label: 'Needs Review' },
                { id: 'match' as const, label: 'Match' },
                { id: 'no-baseline' as const, label: 'No Baseline' },
              ].map((sf) => (
                <button
                  key={sf.id}
                  type="button"
                  aria-pressed={statusFilter === sf.id}
                  data-testid={`vr-filter-status-${sf.id}`}
                  onClick={() => setStatusFilter(sf.id)}
                  className={`rounded border px-2 py-1 text-[11px] transition-colors ${
                    statusFilter === sf.id
                      ? 'border-accent bg-surface-base font-medium text-content-primary'
                      : 'border-stroke-subtle bg-surface-raised text-content-secondary hover:bg-surface-overlay'
                  }`}
                >
                  {sf.label}
                </button>
              ))}
            </div>
          </div>

          {/* Main Board Grid */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-[260px_minmax(0,1fr)]">
            {/* Scenario List */}
            <div
              className="rounded border border-stroke-subtle bg-surface-base"
              data-testid="vr-scenario-list"
            >
              <div className="border-b border-stroke-subtle px-3 py-2 text-[11px] font-medium text-content-secondary">
                Scenarios ({filteredScenarios.length})
              </div>
              {filteredScenarios.length === 0 ? (
                <div className="p-4 text-center text-content-muted" data-testid="vr-empty-list">
                  {scenarios.length === 0
                    ? 'No visual scenarios yet. Click "New Scenario" to begin.'
                    : 'No scenarios match the active filters.'}
                </div>
              ) : (
                <ul role="list" className="divide-y divide-stroke-subtle">
                  {filteredScenarios.map((scen) => {
                    const latest = resultsByScenario[scen.id];
                    const st: VisualResultStatus = !scen.approvedBaselineId
                      ? 'no-baseline'
                      : latest?.status ?? 'awaiting-capture';
                    const meta = STATUS_META[st];
                    const active = scen.id === selectedScenarioId;
                    return (
                      <li key={scen.id}>
                        <button
                          type="button"
                          onClick={() => setSelectedScenarioId(scen.id)}
                          data-testid={`vr-scenario-item-${scen.id}`}
                          className={`w-full px-3 py-2.5 text-left transition-colors hover:bg-surface-overlay focus:outline-none focus:ring-2 focus:ring-inset focus:ring-accent ${
                            active ? 'bg-surface-raised' : ''
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span className="min-w-0 font-medium text-content-primary [overflow-wrap:anywhere]">
                              {scen.name}
                            </span>
                            <VscBadge tone={meta.tone}>{meta.label}</VscBadge>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-content-muted">
                            <span>
                              {scen.viewportLabel} ({scen.viewportWidth}x{scen.viewportHeight})
                            </span>
                            {latest && latest.comparedPixels > 0 && (
                              <span className="font-mono">{latest.diffPercent}% diff</span>
                            )}
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>

            {/* Selected Scenario Review Pane */}
            <div className="min-w-0 space-y-3 rounded border border-stroke-subtle bg-surface-base p-3">
              {!selectedScenario ? (
                <div className="flex min-h-[220px] flex-col items-center justify-center p-6 text-center text-content-muted">
                  <Layers className="mb-2 h-6 w-6 text-accent" aria-hidden="true" />
                  <p className="font-medium text-content-primary">Select or create a visual scenario</p>
                  <p className="mt-1 max-w-md">
                    Capture your live preview (with permission) or import real PNG/JPEG/WebP screenshots to create an approved baseline and inspect pixel differences.
                  </p>
                </div>
              ) : (
                <>
                  {/* Scenario header + actions */}
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b border-stroke-subtle pb-2.5">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        {renamingScenarioId === selectedScenario.id ? (
                          <input
                            type="text"
                            value={renamingScenarioText}
                            onChange={(e) => setRenamingScenarioText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                void renameVisualScenario({
                                  projectId,
                                  scenarioId: selectedScenario.id,
                                  name: renamingScenarioText,
                                  expectedProjectId: activeProjectRef.current,
                                }).then((r) => {
                                  if (r.ok) void loadAllScenarios(selectedScenario.id);
                                  setRenamingScenarioId(null);
                                });
                              } else if (e.key === 'Escape') {
                                setRenamingScenarioId(null);
                              }
                            }}
                            aria-label="Rename scenario"
                            className="rounded border border-accent bg-surface-raised px-2 py-0.5 text-xs text-content-primary"
                            autoFocus
                          />
                        ) : (
                          <h3 className="text-sm font-semibold text-content-primary [overflow-wrap:anywhere]">
                            {selectedScenario.name}
                          </h3>
                        )}
                        <VscBadge tone={STATUS_META[selectedStatus].tone} testId="vr-selected-status">
                          {STATUS_META[selectedStatus].label}
                        </VscBadge>
                      </div>
                      <p className="mt-0.5 text-[11px] text-content-muted">
                        Target viewport: {selectedScenario.viewportLabel} ({selectedScenario.viewportWidth}x{selectedScenario.viewportHeight}, {selectedScenario.orientation}) | Baseline revision: {selectedScenario.revision}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      <VscButton
                        variant="ghost"
                        size="sm"
                        disabled={busyState !== 'idle'}
                        onClick={() => {
                          setRenamingScenarioId(selectedScenario.id);
                          setRenamingScenarioText(selectedScenario.name);
                        }}
                        data-testid="vr-rename-scenario-btn"
                      >
                        Rename
                      </VscButton>
                      <VscButton
                        variant="ghost"
                        size="sm"
                        disabled={busyState !== 'idle'}
                        onClick={() => setConfirmDeleteOpen(true)}
                        data-testid="vr-delete-scenario-btn"
                        icon={<Trash2 className="h-3.5 w-3.5 text-danger" aria-hidden="true" />}
                      >
                        Delete
                      </VscButton>
                    </div>
                  </div>

                  {/* Capture / Import / Compare / Approve actions */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <VscButton
                      variant="secondary"
                      size="sm"
                      disabled={busyState !== 'idle' || !capabilities.safeLiveCaptureAvailable}
                      onClick={() => void handleCapturePreview(selectedScenario.approvedBaselineId ? 'current' : 'baseline')}
                      data-testid="vr-capture-preview-btn"
                      icon={<Camera className="h-3.5 w-3.5" aria-hidden="true" />}
                    >
                      {selectedScenario.approvedBaselineId ? 'Capture Current' : 'Capture Baseline'}
                    </VscButton>
                    <VscButton
                      variant="secondary"
                      size="sm"
                      disabled={busyState !== 'idle'}
                      onClick={() => triggerImport('baseline')}
                      data-testid="vr-import-baseline-btn"
                      icon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}
                    >
                      Import Baseline
                    </VscButton>
                    <VscButton
                      variant="secondary"
                      size="sm"
                      disabled={busyState !== 'idle'}
                      onClick={() => triggerImport('current')}
                      data-testid="vr-import-current-btn"
                      icon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}
                    >
                      Import Current
                    </VscButton>
                    <VscButton
                      variant="primary"
                      size="sm"
                      disabled={busyState !== 'idle' || !selectedScenario.approvedBaselineId || !selectedScenario.currentCaptureId}
                      onClick={() => void runComparisonForScenario(selectedScenario)}
                      data-testid="vr-compare-btn"
                    >
                      {busyState === 'comparing' ? 'Comparing...' : 'Compare'}
                    </VscButton>
                    {busyState === 'comparing' && (
                      <VscButton
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          compareAbortRef.current?.abort();
                          terminateVisualComparisonWorker();
                        }}
                        data-testid="vr-cancel-compare-btn"
                      >
                        Cancel
                      </VscButton>
                    )}
                    <VscButton
                      variant="secondary"
                      size="sm"
                      disabled={
                        busyState !== 'idle' ||
                        !selectedResult ||
                        !selectedResult.currentCaptureId ||
                        selectedResult.approvalState === 'approved'
                      }
                      onClick={() => setConfirmApproveOpen(true)}
                      data-testid="vr-approve-btn"
                    >
                      Approve Baseline
                    </VscButton>
                    <VscButton
                      variant="ghost"
                      size="sm"
                      disabled={
                        busyState !== 'idle' ||
                        !selectedResult ||
                        selectedResult.approvalState !== 'pending'
                      }
                      onClick={() => void handleRejectResult()}
                      data-testid="vr-reject-btn"
                    >
                      Keep Baseline
                    </VscButton>
                  </div>

                  {/* Confirmation dialogs */}
                  {confirmApproveOpen && selectedResult && (
                    <div
                      role="alertdialog"
                      aria-label={`Confirm approving new baseline for ${selectedScenario.name}`}
                      data-testid="vr-approve-confirm"
                      className="space-y-2 rounded border border-stroke-strong bg-surface-raised p-3"
                    >
                      <p className="font-medium text-content-primary">
                        Approve current screenshot as the new baseline for &quot;{selectedScenario.name}&quot; ({selectedScenario.viewportLabel}) in project &quot;{projectName}&quot;?
                      </p>
                      <p className="text-content-secondary">
                        Current diff: {selectedResult.diffPercent}% ({selectedResult.differingPixels} px). Only this scenario baseline will be replaced; all other viewports, scenarios, projects, and source files remain untouched.
                      </p>
                      <div className="flex justify-end gap-2">
                        <VscButton
                          variant="secondary"
                          size="sm"
                          onClick={() => setConfirmApproveOpen(false)}
                          data-testid="vr-approve-cancel-btn"
                        >
                          Cancel
                        </VscButton>
                        <VscButton
                          variant="primary"
                          size="sm"
                          disabled={busyState !== 'idle'}
                          onClick={() => void handleConfirmApprove()}
                          data-testid="vr-approve-confirm-btn"
                        >
                          Confirm Approval
                        </VscButton>
                      </div>
                    </div>
                  )}

                  {confirmDeleteOpen && (
                    <div
                      role="alertdialog"
                      aria-label={`Confirm deleting scenario ${selectedScenario.name}`}
                      data-testid="vr-delete-confirm"
                      className="space-y-2 rounded border border-danger/50 bg-surface-raised p-3"
                    >
                      <div className="flex items-start gap-2">
                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden="true" />
                        <p className="text-content-primary">
                          Delete scenario &quot;{selectedScenario.name}&quot; and its stored baselines/results? Your project source files and other scenarios remain untouched.
                        </p>
                      </div>
                      <div className="flex justify-end gap-2">
                        <VscButton
                          variant="secondary"
                          size="sm"
                          onClick={() => setConfirmDeleteOpen(false)}
                          data-testid="vr-delete-cancel-btn"
                        >
                          Cancel
                        </VscButton>
                        <VscButton
                          variant="danger"
                          size="sm"
                          disabled={busyState !== 'idle'}
                          onClick={() => void handleConfirmDelete()}
                          data-testid="vr-delete-confirm-btn"
                        >
                          Confirm Delete
                        </VscButton>
                      </div>
                    </div>
                  )}

                  {/* Deterministic comparison metrics */}
                  {selectedResult && (
                    <div
                      data-testid="vr-metrics-bar"
                      className="grid grid-cols-2 gap-2 rounded border border-stroke-subtle bg-surface-raised p-2.5 text-[11px] sm:grid-cols-4"
                    >
                      <div>
                        <span className="block text-content-muted">Difference</span>
                        <span className="font-mono font-semibold text-content-primary">
                          {selectedResult.diffPercent}% ({selectedResult.differingPixels.toLocaleString()} px)
                        </span>
                      </div>
                      <div>
                        <span className="block text-content-muted">Compared Pixels</span>
                        <span className="font-mono text-content-primary">
                          {selectedResult.comparedPixels.toLocaleString()}
                        </span>
                      </div>
                      <div>
                        <span className="block text-content-muted">Thresholds</span>
                        <span className="font-mono text-content-primary">
                          Px {Math.round(selectedResult.pixelTolerance * 100)}% | Allow {selectedResult.allowedDiffPercent}%
                        </span>
                      </div>
                      <div>
                        <span className="block text-content-muted">Dimensions</span>
                        <span className="font-mono text-content-primary">
                          {selectedResult.baselineWidth}x{selectedResult.baselineHeight} vs {selectedResult.currentWidth}x{selectedResult.currentHeight}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* View Mode Tabs */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1" role="tablist" aria-label="Comparison view mode">
                      {(
                        [
                          { id: 'side-by-side', label: 'Side-by-Side' },
                          { id: 'baseline', label: 'Baseline' },
                          { id: 'current', label: 'Current' },
                          { id: 'difference', label: 'Difference' },
                          { id: 'overlay', label: 'Overlay' },
                        ] as const
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          role="tab"
                          aria-selected={viewMode === m.id}
                          data-testid={`vr-view-${m.id}`}
                          onClick={() => setViewMode(m.id)}
                          className={`rounded border px-2 py-1 text-[11px] ${
                            viewMode === m.id
                              ? 'border-accent bg-surface-raised font-medium text-content-primary'
                              : 'border-stroke-subtle bg-surface-raised text-content-secondary hover:bg-surface-overlay'
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="flex items-center gap-1" role="group" aria-label="Diff zoom level">
                        {(['fit', '100', '150', '200'] as const).map((z) => (
                          <button
                            key={z}
                            type="button"
                            aria-pressed={diffZoom === z}
                            data-testid={`vr-zoom-${z}`}
                            onClick={() => setDiffZoom(z)}
                            className={`rounded border px-1.5 py-0.5 text-[10px] ${
                              diffZoom === z
                                ? 'border-accent bg-surface-raised font-medium text-content-primary'
                                : 'border-stroke-subtle bg-surface-raised text-content-secondary hover:bg-surface-overlay'
                            }`}
                          >
                            {z === 'fit' ? 'Fit' : `${z}%`}
                          </button>
                        ))}
                      </div>
                      {viewMode === 'overlay' && (
                        <label className="flex items-center gap-2 text-[11px] text-content-secondary">
                          <span>Current opacity {overlayOpacity}%</span>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={overlayOpacity}
                            onChange={(e) => setOverlayOpacity(Number(e.target.value))}
                          />
                        </label>
                      )}
                    </div>
                  </div>

                  {/* Image Viewer */}
                  <div className="rounded border border-stroke-subtle bg-surface-raised p-2.5 overflow-auto">
                    {viewMode === 'side-by-side' && (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                        <ImageSlot
                          label="Baseline"
                          img={baselineImg}
                          zoom={diffZoom}
                          testId="vr-img-baseline"
                          emptyText="No approved baseline yet."
                        />
                        <ImageSlot
                          label="Current"
                          img={currentImg}
                          zoom={diffZoom}
                          testId="vr-img-current"
                          emptyText="No current capture yet."
                        />
                        <ImageSlot
                          label="Difference"
                          img={diffImg}
                          zoom={diffZoom}
                          testId="vr-img-diff"
                          emptyText="Run Compare to generate diff."
                        />
                      </div>
                    )}
                    {viewMode === 'baseline' && (
                      <ImageSlot label="Baseline" img={baselineImg} zoom={diffZoom} testId="vr-img-baseline" emptyText="No approved baseline yet." />
                    )}
                    {viewMode === 'current' && (
                      <ImageSlot label="Current" img={currentImg} zoom={diffZoom} testId="vr-img-current" emptyText="No current capture yet." />
                    )}
                    {viewMode === 'difference' && (
                      <ImageSlot label="Difference" img={diffImg} zoom={diffZoom} testId="vr-img-diff" emptyText="Run Compare to generate diff." />
                    )}
                    {viewMode === 'overlay' && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-content-secondary">
                          Overlay (Baseline + Current at {overlayOpacity}%)
                        </div>
                        {baselineImg && currentImg ? (
                          <div className="relative overflow-hidden rounded border border-stroke-subtle bg-surface-base">
                            <img
                              src={baselineImg.dataUrl}
                              alt="Approved baseline screenshot"
                              className="block max-h-96 w-full object-contain"
                            />
                            <img
                              src={currentImg.dataUrl}
                              alt="Current screenshot overlay"
                              style={{ opacity: overlayOpacity / 100 }}
                              className="absolute inset-0 m-auto max-h-96 w-full object-contain"
                            />
                          </div>
                        ) : (
                          <div className="rounded border border-stroke-subtle bg-surface-base p-6 text-center text-content-muted">
                            Baseline and current images are both required for overlay view.
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Scenario Comparison History */}
                  {(historyByScenario[selectedScenario.id]?.length ?? 0) > 0 && (
                    <div className="rounded border border-stroke-subtle bg-surface-raised p-2.5" data-testid="vr-history-panel">
                      <div className="mb-1.5 text-[11px] font-medium text-content-secondary">
                        Comparison History ({historyByScenario[selectedScenario.id].length})
                      </div>
                      <ul className="max-h-32 divide-y divide-stroke-subtle overflow-y-auto text-[11px] font-mono">
                        {historyByScenario[selectedScenario.id].map((h) => (
                          <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-1">
                            <span className="text-content-muted">{new Date(h.createdAt).toLocaleString()}</span>
                            <span className="text-content-primary">{h.diffPercent}% ({h.differingPixels.toLocaleString()} px)</span>
                            <VscBadge tone={STATUS_META[h.status].tone}>{STATUS_META[h.status].label}</VscBadge>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

interface ImageSlotProps {
  label: string;
  img: VisualImageRecord | null;
  zoom?: 'fit' | '100' | '150' | '200';
  testId: string;
  emptyText: string;
}

const ImageSlot: React.FC<ImageSlotProps> = ({ label, img, zoom = 'fit', testId, emptyText }) => (
  <div className="flex min-w-0 flex-col gap-1" data-testid={testId}>
    <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-content-secondary">
      <span className="font-medium text-content-primary">{label}</span>
      {img && (
        <span className="font-mono text-[10px] text-content-muted">
          {img.width}x{img.height} | {sourceLabel(img.source)}
        </span>
      )}
    </div>
    {img ? (
      <div className="flex min-h-[120px] items-start justify-center overflow-auto rounded border border-stroke-subtle bg-surface-base p-1">
        <img
          src={img.dataUrl}
          alt={`${label} image (${img.width}x${img.height} px, ${sourceLabel(img.source)})`}
          style={
            zoom === 'fit'
              ? undefined
              : { width: `${Math.round((img.width * Number(zoom)) / 100)}px`, maxWidth: 'none' }
          }
          className={zoom === 'fit' ? 'max-h-64 w-full object-contain' : 'block h-auto'}
        />
      </div>
    ) : (
      <div className="flex min-h-[120px] items-center justify-center rounded border border-stroke-subtle bg-surface-base p-4 text-center text-[11px] text-content-muted">
        {emptyText}
      </div>
    )}
  </div>
);

export default VisualRegressionBoardModal;
