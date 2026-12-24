/**
 * Responsive Multi-Device Preview Store, Viewport Math & Secure Sync Protocol.
 *
 * Pure client-side module (zero backend, zero extra dependencies).
 * Enforces strict panel limits, CSS viewport accuracy under transform scaling,
 * safe preference validation, and token-scoped postMessage scroll synchronization
 * that preserves opaque-origin static preview sandboxing (`sandbox="allow-scripts"`).
 */

export const RESPONSIVE_PREVIEW_SETTINGS_KEY = 'gbcoder_responsive_preview_settings';
export const RESPONSIVE_SYNC_CHANNEL = 'gb-coder-responsive-sync';

export const MIN_VIEWPORT_DIMENSION = 200;
export const MAX_VIEWPORT_DIMENSION = 3840;
export const DEFAULT_MAX_PANELS = 4;
export const HARD_MAX_PANELS = 4;
export const MIN_ZOOM_SCALE = 0.15;

export type ViewportOrientation = 'portrait' | 'landscape';
export type PreviewZoomMode = 'fit' | '50' | '75' | '100' | '125';
export type PreviewLayoutMode = 'side-by-side' | 'stacked';
export type ResponsivePresetId = 'mobile' | 'small-mobile' | 'tablet' | 'laptop' | 'desktop' | 'custom';

export interface ResponsivePreset {
  id: Exclude<ResponsivePresetId, 'custom'>;
  label: string;
  width: number;
  height: number;
  defaultOrientation: ViewportOrientation;
}

export const RESPONSIVE_PRESETS: ReadonlyArray<ResponsivePreset> = [
  { id: 'mobile', label: 'Mobile', width: 390, height: 844, defaultOrientation: 'portrait' },
  { id: 'small-mobile', label: 'Small Mobile', width: 320, height: 568, defaultOrientation: 'portrait' },
  { id: 'tablet', label: 'Tablet', width: 768, height: 1024, defaultOrientation: 'portrait' },
  { id: 'laptop', label: 'Laptop', width: 1280, height: 800, defaultOrientation: 'landscape' },
  { id: 'desktop', label: 'Desktop', width: 1440, height: 900, defaultOrientation: 'landscape' },
];

export interface PreviewPanelConfig {
  id: string;
  presetId: ResponsivePresetId;
  label: string;
  width: number;
  height: number;
  orientation: ViewportOrientation;
  zoom: PreviewZoomMode;
}

export interface ResponsivePreviewSettings {
  defaultMode: 'single' | 'multi';
  maxPanels: number;
  defaultZoom: PreviewZoomMode;
  showDeviceFrame: boolean;
  layout: PreviewLayoutMode;
  scrollSyncEnabled: boolean;
  autoReloadEnabled: boolean;
  panels: PreviewPanelConfig[];
}

export function createPanelFromPreset(
  presetId: Exclude<ResponsivePresetId, 'custom'>,
  idOverride?: string,
  zoom: PreviewZoomMode = 'fit',
): PreviewPanelConfig {
  const preset = RESPONSIVE_PRESETS.find((p) => p.id === presetId) ?? RESPONSIVE_PRESETS[0];
  return {
    id: idOverride ?? `vp-${preset.id}-${Math.random().toString(36).slice(2, 8)}`,
    presetId: preset.id,
    label: preset.label,
    width: preset.width,
    height: preset.height,
    orientation: preset.defaultOrientation,
    zoom,
  };
}

export function getDefaultPanels(zoom: PreviewZoomMode = 'fit'): PreviewPanelConfig[] {
  return [
    createPanelFromPreset('mobile', 'vp-default-mobile', zoom),
    createPanelFromPreset('desktop', 'vp-default-desktop', zoom),
  ];
}

export function createDefaultResponsiveSettings(): ResponsivePreviewSettings {
  return {
    defaultMode: 'single',
    maxPanels: DEFAULT_MAX_PANELS,
    defaultZoom: 'fit',
    showDeviceFrame: false,
    layout: 'side-by-side',
    scrollSyncEnabled: false,
    autoReloadEnabled: true,
    panels: getDefaultPanels('fit'),
  };
}

export function validateViewportDimension(raw: unknown): {
  valid: boolean;
  value?: number;
  error?: string;
} {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num)) {
    return { valid: false, error: 'Dimension must be a finite number.' };
  }
  const rounded = Math.round(num);
  if (rounded < MIN_VIEWPORT_DIMENSION || rounded > MAX_VIEWPORT_DIMENSION) {
    return {
      valid: false,
      error: `Dimension must be between ${MIN_VIEWPORT_DIMENSION} and ${MAX_VIEWPORT_DIMENSION} px.`,
    };
  }
  return { valid: true, value: rounded };
}

export function validateViewportDimensions(
  rawWidth: unknown,
  rawHeight: unknown,
): { valid: boolean; width?: number; height?: number; error?: string } {
  const w = validateViewportDimension(rawWidth);
  if (!w.valid) return { valid: false, error: `Width: ${w.error}` };
  const h = validateViewportDimension(rawHeight);
  if (!h.valid) return { valid: false, error: `Height: ${h.error}` };
  return { valid: true, width: w.value, height: h.value };
}

export function togglePanelOrientation(panel: PreviewPanelConfig): PreviewPanelConfig {
  return {
    ...panel,
    width: panel.height,
    height: panel.width,
    orientation: panel.orientation === 'portrait' ? 'landscape' : 'portrait',
  };
}

export function resetPanelToPreset(panel: PreviewPanelConfig): PreviewPanelConfig {
  if (panel.presetId === 'custom') {
    return { ...panel, width: 1024, height: 768, orientation: 'landscape' };
  }
  const preset = RESPONSIVE_PRESETS.find((p) => p.id === panel.presetId);
  if (!preset) return panel;
  return {
    ...panel,
    label: preset.label,
    width: preset.width,
    height: preset.height,
    orientation: preset.defaultOrientation,
  };
}

/**
 * Computes visual CSS transform scale while preserving the iframe's exact
 * logical CSS viewport dimensions (`viewportWidth x viewportHeight`).
 */
export function computeZoomScale(
  zoomMode: PreviewZoomMode,
  containerWidth: number,
  containerHeight: number,
  viewportWidth: number,
  viewportHeight: number,
): number {
  if (zoomMode !== 'fit') {
    const pct = Number(zoomMode);
    if (Number.isFinite(pct) && pct > 0) {
      return Math.max(MIN_ZOOM_SCALE, Math.min(2, pct / 100));
    }
  }
  if (
    !Number.isFinite(containerWidth) ||
    !Number.isFinite(containerHeight) ||
    containerWidth <= 0 ||
    containerHeight <= 0 ||
    viewportWidth <= 0 ||
    viewportHeight <= 0
  ) {
    return 1;
  }
  const fitScale = Math.min(1, containerWidth / viewportWidth, containerHeight / viewportHeight);
  return Math.max(MIN_ZOOM_SCALE, Number(fitScale.toFixed(4)));
}

export function computeScaledWrapperSize(
  viewportWidth: number,
  viewportHeight: number,
  scale: number,
): { width: number; height: number } {
  return {
    width: Math.max(1, Math.round(viewportWidth * scale)),
    height: Math.max(1, Math.round(viewportHeight * scale)),
  };
}

function sanitizeZoom(raw: unknown): PreviewZoomMode {
  return raw === '50' || raw === '75' || raw === '100' || raw === '125' || raw === 'fit'
    ? raw
    : 'fit';
}

function sanitizePanel(raw: unknown, fallbackZoom: PreviewZoomMode): PreviewPanelConfig | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const dims = validateViewportDimensions(p.width, p.height);
  if (!dims.valid || dims.width === undefined || dims.height === undefined) return null;
  const validPresets = new Set<string>([...RESPONSIVE_PRESETS.map((x) => x.id), 'custom']);
  const presetId: ResponsivePresetId =
    typeof p.presetId === 'string' && validPresets.has(p.presetId)
      ? (p.presetId as ResponsivePresetId)
      : 'custom';
  const id = typeof p.id === 'string' && p.id.trim() ? p.id.trim().slice(0, 64) : `vp-${Math.random().toString(36).slice(2, 8)}`;
  const label = typeof p.label === 'string' && p.label.trim() ? p.label.trim().slice(0, 40) : 'Custom';
  const orientation: ViewportOrientation =
    p.orientation === 'landscape' || p.orientation === 'portrait'
      ? p.orientation
      : dims.width >= dims.height
        ? 'landscape'
        : 'portrait';
  return {
    id,
    presetId,
    label,
    width: dims.width,
    height: dims.height,
    orientation,
    zoom: sanitizeZoom(p.zoom ?? fallbackZoom),
  };
}

export function sanitizeResponsiveSettings(
  raw: Partial<ResponsivePreviewSettings> | null | undefined,
): ResponsivePreviewSettings {
  const defaults = createDefaultResponsiveSettings();
  const maxPanelsRaw = typeof raw?.maxPanels === 'number' && Number.isFinite(raw.maxPanels)
    ? Math.floor(raw.maxPanels)
    : DEFAULT_MAX_PANELS;
  const maxPanels = Math.min(HARD_MAX_PANELS, Math.max(2, maxPanelsRaw));
  const defaultZoom = sanitizeZoom(raw?.defaultZoom);
  const rawPanels = Array.isArray(raw?.panels) ? raw.panels : [];
  const validPanels: PreviewPanelConfig[] = [];
  const seenIds = new Set<string>();
  for (const item of rawPanels) {
    if (validPanels.length >= maxPanels) break;
    const clean = sanitizePanel(item, defaultZoom);
    if (clean && !seenIds.has(clean.id)) {
      seenIds.add(clean.id);
      validPanels.push(clean);
    }
  }
  return {
    defaultMode: raw?.defaultMode === 'multi' ? 'multi' : defaults.defaultMode,
    maxPanels,
    defaultZoom,
    showDeviceFrame: typeof raw?.showDeviceFrame === 'boolean' ? raw.showDeviceFrame : defaults.showDeviceFrame,
    layout: raw?.layout === 'stacked' ? 'stacked' : 'side-by-side',
    scrollSyncEnabled: typeof raw?.scrollSyncEnabled === 'boolean' ? raw.scrollSyncEnabled : false,
    autoReloadEnabled: typeof raw?.autoReloadEnabled === 'boolean' ? raw.autoReloadEnabled : true,
    panels: validPanels.length > 0 ? validPanels : getDefaultPanels(defaultZoom),
  };
}

export function loadResponsiveSettings(): ResponsivePreviewSettings {
  try {
    if (typeof localStorage === 'undefined') return createDefaultResponsiveSettings();
    const raw = localStorage.getItem(RESPONSIVE_PREVIEW_SETTINGS_KEY);
    if (!raw) return createDefaultResponsiveSettings();
    return sanitizeResponsiveSettings(JSON.parse(raw) as Partial<ResponsivePreviewSettings>);
  } catch {
    return createDefaultResponsiveSettings();
  }
}

export function saveResponsiveSettings(
  partial: Partial<ResponsivePreviewSettings>,
): ResponsivePreviewSettings {
  const next = sanitizeResponsiveSettings({ ...loadResponsiveSettings(), ...partial });
  if (typeof localStorage !== 'undefined') {
    localStorage.setItem(RESPONSIVE_PREVIEW_SETTINGS_KEY, JSON.stringify(next));
  }
  return next;
}

export function resetResponsiveSettings(): ResponsivePreviewSettings {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(RESPONSIVE_PREVIEW_SETTINGS_KEY);
  }
  return createDefaultResponsiveSettings();
}

// ---------------------------------------------------------------------------
// Secure Token-Scoped Scroll Synchronization Bridge (Zero Privileged Commands)
// ---------------------------------------------------------------------------

export interface PreviewScrollSyncMessage {
  channel: typeof RESPONSIVE_SYNC_CHANNEL;
  type: 'scroll';
  projectId: string;
  sessionToken: string;
  panelId: string;
  ratioX: number;
  ratioY: number;
  ts: number;
}

/**
 * Validates incoming scroll-sync postMessage strictly against:
 * - Registered iframe Window source (`event.source`)
 * - Expected origin (never trusts `'null'` without exact source + sessionToken + projectId)
 * - Exact channel, message type (`'scroll'` only), bounded ratios [0, 1], and active project/session
 */
export function parsePreviewSyncMessage(
  event: { source: unknown; origin: string; data: unknown },
  ctx: {
    expectedSources: Map<string, Window>;
    expectedOrigin: string;
    expectedProjectId: string;
    expectedSessionToken: string;
  },
): PreviewScrollSyncMessage | null {
  if (!event || !event.data || typeof event.data !== 'object' || Array.isArray(event.data)) {
    return null;
  }
  if (event.origin !== ctx.expectedOrigin) {
    return null;
  }
  const msg = event.data as Record<string, unknown>;
  if (msg.channel !== RESPONSIVE_SYNC_CHANNEL || msg.type !== 'scroll') {
    return null;
  }
  if (
    typeof msg.projectId !== 'string' ||
    msg.projectId !== ctx.expectedProjectId ||
    typeof msg.sessionToken !== 'string' ||
    msg.sessionToken !== ctx.expectedSessionToken ||
    typeof msg.panelId !== 'string' ||
    msg.panelId.length === 0 ||
    msg.panelId.length > 64
  ) {
    return null;
  }
  const expectedSource = ctx.expectedSources.get(msg.panelId);
  if (!expectedSource || event.source !== expectedSource) {
    return null;
  }
  const ratioX = msg.ratioX;
  const ratioY = msg.ratioY;
  const ts = msg.ts;
  if (
    typeof ratioX !== 'number' ||
    !Number.isFinite(ratioX) ||
    ratioX < 0 ||
    ratioX > 1 ||
    typeof ratioY !== 'number' ||
    !Number.isFinite(ratioY) ||
    ratioY < 0 ||
    ratioY > 1 ||
    typeof ts !== 'number' ||
    !Number.isFinite(ts) ||
    ts < 0
  ) {
    return null;
  }
  return {
    channel: RESPONSIVE_SYNC_CHANNEL,
    type: 'scroll',
    projectId: msg.projectId,
    sessionToken: msg.sessionToken,
    panelId: msg.panelId,
    ratioX,
    ratioY,
    ts,
  };
}

/** Prevents echo / feedback loops when mirroring scroll progress across frames. */
export function createSyncLoopGuard(cooldownMs = 120) {
  let activeSenderId: string | null = null;
  let expiresAt = 0;

  return {
    shouldAccept(senderPanelId: string, now = Date.now()): boolean {
      if (activeSenderId && now < expiresAt && activeSenderId !== senderPanelId) {
        return false;
      }
      activeSenderId = senderPanelId;
      expiresAt = now + cooldownMs;
      return true;
    },
    reset(): void {
      activeSenderId = null;
      expiresAt = 0;
    },
  };
}

/**
 * Generates an inline, zero-privilege scroll-sync helper script injected ONLY
 * into sandboxed static `srcDoc` preview panels (`sandbox="allow-scripts"`).
 * Shares normalized scroll ratios only; never mirrors clicks, keys, forms,
 * passwords, or storage contents.
 */
export function buildStaticScrollSyncScript(
  projectId: string,
  sessionToken: string,
  panelId: string,
): string {
  const cfg = JSON.stringify({
    channel: RESPONSIVE_SYNC_CHANNEL,
    projectId,
    sessionToken,
    panelId,
  });
  return `<script>(function(){try{var c=${cfg};var busy=false;var timer=0;var last=0;function send(){timer=0;if(busy)return;var now=Date.now();if(now-last<60)return;last=now;var de=document.documentElement;var mx=Math.max(1,de.scrollWidth-window.innerWidth);var my=Math.max(1,de.scrollHeight-window.innerHeight);var rx=Math.min(1,Math.max(0,(window.scrollX||de.scrollLeft||0)/mx));var ry=Math.min(1,Math.max(0,(window.scrollY||de.scrollTop||0)/my));window.parent.postMessage({channel:c.channel,type:'scroll',projectId:c.projectId,sessionToken:c.sessionToken,panelId:c.panelId,ratioX:rx,ratioY:ry,ts:now},'*');}window.addEventListener('scroll',function(){if(!busy&&!timer){timer=setTimeout(send,16);}},{passive:true});window.addEventListener('message',function(e){if(e.source!==window.parent)return;var d=e.data;if(!d||d.channel!==c.channel||d.type!=='scroll-apply')return;if(d.projectId!==c.projectId||d.sessionToken!==c.sessionToken)return;if(typeof d.ratioX!=='number'||typeof d.ratioY!=='number')return;busy=true;var de=document.documentElement;var mx=Math.max(0,de.scrollWidth-window.innerWidth);var my=Math.max(0,de.scrollHeight-window.innerHeight);window.scrollTo({left:Math.max(0,Math.min(1,d.ratioX))*mx,top:Math.max(0,Math.min(1,d.ratioY))*my,behavior:'instant'});setTimeout(function(){busy=false;},120);});}catch(_){}})();</script>`;
}

/** Injects the static scroll-sync script safely into an HTML `srcDoc` string. */
export function injectStaticScrollSync(
  html: string,
  projectId: string,
  sessionToken: string,
  panelId: string,
): string {
  const tag = buildStaticScrollSyncScript(projectId, sessionToken, panelId);
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, `${tag}</body>`);
  }
  return `${html}${tag}`;
}
