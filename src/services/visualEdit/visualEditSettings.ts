/**
 * Validated preferences for Settings > Visual Source Editing > Advanced (Phase 10 / #154).
 * Never exposes settings that disable mandatory diff confirmation, project isolation,
 * or pre-edit checkpoint recovery.
 */

export const VISUAL_EDIT_SETTINGS_KEY = 'gb-coder-visual-edit-settings-v1';

export type VisualEditPropertyGroup = 'all' | 'typography' | 'spacing' | 'layout' | 'borders';
export type VisualEditHighlightTheme = '#0078d4' | '#10b981' | '#f59e0b';

export interface VisualEditSettings {
  highlightColor: VisualEditHighlightTheme;
  readOnlyMode: boolean;
  liveStagedPreview: boolean;
  showMappingDiagnostics: boolean;
  diffCompareMode: 'side-by-side' | 'inline';
  defaultPropertyGroup: VisualEditPropertyGroup;
}

export const DEFAULT_VISUAL_EDIT_SETTINGS: Readonly<VisualEditSettings> = {
  highlightColor: '#0078d4',
  readOnlyMode: false,
  liveStagedPreview: true,
  showMappingDiagnostics: true,
  diffCompareMode: 'side-by-side',
  defaultPropertyGroup: 'all',
};

const ALLOWED_COLORS = new Set<string>(['#0078d4', '#10b981', '#f59e0b']);
const ALLOWED_GROUPS = new Set<string>(['all', 'typography', 'spacing', 'layout', 'borders']);

export function sanitizeVisualEditSettings(
  input?: Partial<VisualEditSettings> | null,
): VisualEditSettings {
  const highlightColor =
    input?.highlightColor && ALLOWED_COLORS.has(input.highlightColor)
      ? input.highlightColor
      : DEFAULT_VISUAL_EDIT_SETTINGS.highlightColor;
  const defaultPropertyGroup =
    input?.defaultPropertyGroup && ALLOWED_GROUPS.has(input.defaultPropertyGroup)
      ? input.defaultPropertyGroup
      : DEFAULT_VISUAL_EDIT_SETTINGS.defaultPropertyGroup;
  const diffCompareMode = input?.diffCompareMode === 'inline' ? 'inline' : 'side-by-side';

  return {
    highlightColor,
    readOnlyMode: Boolean(input?.readOnlyMode),
    liveStagedPreview:
      typeof input?.liveStagedPreview === 'boolean'
        ? input.liveStagedPreview
        : DEFAULT_VISUAL_EDIT_SETTINGS.liveStagedPreview,
    showMappingDiagnostics:
      typeof input?.showMappingDiagnostics === 'boolean'
        ? input.showMappingDiagnostics
        : DEFAULT_VISUAL_EDIT_SETTINGS.showMappingDiagnostics,
    diffCompareMode,
    defaultPropertyGroup,
  };
}

export function loadVisualEditSettings(): VisualEditSettings {
  if (typeof localStorage === 'undefined') {
    return sanitizeVisualEditSettings(DEFAULT_VISUAL_EDIT_SETTINGS);
  }
  try {
    const raw = localStorage.getItem(VISUAL_EDIT_SETTINGS_KEY);
    if (!raw) return sanitizeVisualEditSettings(DEFAULT_VISUAL_EDIT_SETTINGS);
    return sanitizeVisualEditSettings(JSON.parse(raw) as Partial<VisualEditSettings>);
  } catch {
    return sanitizeVisualEditSettings(DEFAULT_VISUAL_EDIT_SETTINGS);
  }
}

export function saveVisualEditSettings(patch: Partial<VisualEditSettings>): VisualEditSettings {
  const next = sanitizeVisualEditSettings({ ...loadVisualEditSettings(), ...patch });
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(VISUAL_EDIT_SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // Non-fatal under quota pressure
    }
  }
  return next;
}

export function resetVisualEditSettings(): VisualEditSettings {
  const defaults = sanitizeVisualEditSettings(DEFAULT_VISUAL_EDIT_SETTINGS);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(VISUAL_EDIT_SETTINGS_KEY, JSON.stringify(defaults));
    } catch {
      // Non-fatal
    }
  }
  return defaults;
}
