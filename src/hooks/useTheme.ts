import { useSyncExternalStore } from 'react';

/**
 * Unified GB Coder VS Code Theme Store
 *
 * Manages authentic VS Code Dark Modern (default) and Light Modern themes
 * consistently across the Dashboard, Workbench, Modals, and Monaco Editor.
 */
export type Theme = 'dark' | 'light';

export const THEME_STORAGE_KEY = 'gbcoder_theme';

type Listener = () => void;
const listeners = new Set<Listener>();
type CloudThemeWriter = (theme: Theme) => Promise<void> | void;
let cloudThemeWriter: CloudThemeWriter | null = null;
let listenersBound = false;

const readStoredTheme = (): Theme | null => {
  if (typeof window === 'undefined') return null;
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore restricted storage environments
  }
  return null;
};

let currentTheme: Theme = readStoredTheme() ?? 'dark';

export const applyThemeToDocument = (theme: Theme): void => {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  root.style.colorScheme = theme;
  if (theme === 'light') {
    root.classList.add('theme-light');
    root.classList.remove('dark');
  } else {
    root.classList.remove('theme-light');
    root.classList.add('dark');
  }
};

// Synchronize initial DOM attribute immediately if executed in browser
if (typeof document !== 'undefined') {
  applyThemeToDocument(currentTheme);
}

const bindWindowListeners = (): void => {
  if (listenersBound || typeof window === 'undefined') return;
  listenersBound = true;
  window.addEventListener('storage', (event) => {
    if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
    const next = readStoredTheme() ?? 'dark';
    if (next !== currentTheme) {
      currentTheme = next;
      applyThemeToDocument(currentTheme);
      listeners.forEach((listener) => listener());
    }
  });
};

const subscribe = (listener: Listener): (() => void) => {
  bindWindowListeners();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const getSnapshot = (): Theme => currentTheme;
const getServerSnapshot = (): Theme => 'dark';

export const getCurrentTheme = (): Theme => currentTheme;

export const registerCloudThemeWriter = (writer: CloudThemeWriter | null): void => {
  cloudThemeWriter = writer;
};

export const setAppTheme = (
  next?: Theme,
  options: { syncCloud?: boolean; persistLocal?: boolean } = {},
): Theme => {
  const { syncCloud = true, persistLocal = true } = options;
  const resolved: Theme = next === 'light' || next === 'dark'
    ? next
    : currentTheme === 'dark'
      ? 'light'
      : 'dark';

  const changed = resolved !== currentTheme;
  currentTheme = resolved;
  applyThemeToDocument(resolved);

  if (persistLocal && typeof window !== 'undefined') {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, resolved);
    } catch {
      // Ignore storage quota / privacy restrictions
    }
  }

  if (changed) {
    listeners.forEach((listener) => listener());
  }

  if (syncCloud && cloudThemeWriter) {
    Promise.resolve(cloudThemeWriter(resolved)).catch(() => {
      // Non-fatal: local preference remains preserved
    });
  }

  return resolved;
};

export const hydrateThemeFromCloud = (cloudTheme: unknown): void => {
  if (cloudTheme !== 'light' && cloudTheme !== 'dark') return;
  setAppTheme(cloudTheme, { syncCloud: false, persistLocal: true });
};

export const useTheme = () => {
  const theme = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const isDark = theme === 'dark';
  const isLight = theme === 'light';

  const setTheme = (next?: Theme) => {
    setAppTheme(next, { syncCloud: true, persistLocal: true });
  };

  const toggleTheme = () => {
    setAppTheme(undefined, { syncCloud: true, persistLocal: true });
  };

  return {
    theme,
    setTheme,
    toggleTheme,
    isDark,
    isLight,
  };
};
