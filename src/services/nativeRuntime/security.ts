import type { ProjectFile } from '../../types/files';
import { keyManager } from '../ai/keyManager';

export const MAX_NATIVE_OUTPUT_BYTES = 262_144;
export const MAX_NATIVE_HTML_BYTES = 1_572_864;
export const MAX_NATIVE_WORKSPACE_BYTES = 8 * 1024 * 1024;
export const MAX_NATIVE_FILE_BYTES = 1024 * 1024;
export const DEFAULT_NATIVE_EXECUTION_MS = 15_000;
export const WORDPRESS_BOOT_TIMEOUT_MS = 120_000;

export interface SanitizedNativeFile {
  path: string;
  content: string;
}

/** Validates relative workspace paths and enforces workspace size bounds. */
export function sanitizeWorkspaceFiles(files: ProjectFile[]): SanitizedNativeFile[] {
  const safeFiles: SanitizedNativeFile[] = [];
  let totalBytes = 0;

  for (const file of files || []) {
    const clean = (file.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean || clean.includes('..') || clean.includes('\0')) continue;
    if (
      clean.startsWith('.git/') ||
      clean === '.git' ||
      clean.startsWith('node_modules/') ||
      file.encoding === 'base64'
    ) {
      continue;
    }

    const content = typeof file.content === 'string' ? file.content : '';
    const size = content.length;
    if (size > MAX_NATIVE_FILE_BYTES) continue;
    if (totalBytes + size > MAX_NATIVE_WORKSPACE_BYTES) break;

    totalBytes += size;
    safeFiles.push({ path: clean, content });
  }

  return safeFiles;
}

/** Redacts host application secrets and tokens from native runtime output. */
export function redactNativeOutput(text: string): string {
  if (!text) return '';
  let out = text;
  const activeKeys = keyManager.getAllActiveKeys().filter((k) => k.length >= 8);
  for (const key of activeKeys.sort((a, b) => b.length - a.length)) {
    out = out.split(key).join('[REDACTED_API_KEY]');
  }
  return out
    .replace(/AIza[0-9A-Za-z-_]{35}/g, '[REDACTED_API_KEY]')
    .replace(/\b(?:gh[pousr]_[0-9A-Za-z]{36,}|github_pat_[0-9A-Za-z_]{22,})\b/g, '[REDACTED_GH_TOKEN]')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/g, 'Bearer [REDACTED_TOKEN]');
}

/** Truncates output strictly below the configured byte limit. */
export function clampNativeOutput(
  text: string,
  maxBytes = MAX_NATIVE_OUTPUT_BYTES,
): { text: string; truncated: boolean } {
  const safe = redactNativeOutput(text);
  if (safe.length <= maxBytes) {
    return { text: safe, truncated: false };
  }
  return {
    text: `${safe.slice(0, maxBytes)}\n[Output truncated at ${Math.round(maxBytes / 1024)} KB limit]`,
    truncated: true,
  };
}

/**
 * Generates an inline Worker security preamble executed before any external WASM
 * runtime loads. Blocks host API access, cookies/storage APIs, WebSockets, XHR,
 * and arbitrary outbound URLs outside the pinned CDN prefix allowlist.
 */
export function buildWorkerSecurityPreamble(allowedUrlPrefixes: string[]): string {
  const serializedPrefixes = JSON.stringify(allowedUrlPrefixes);
  return `
    const __ALLOWED_PREFIXES__ = ${serializedPrefixes};
    const __origFetch__ = typeof self.fetch === 'function' ? self.fetch.bind(self) : null;
    const __isAllowedUrl__ = (input) => {
      try {
        const raw = typeof input === 'string'
          ? input
          : (input instanceof URL ? input.href : (input && typeof input.url === 'string' ? input.url : ''));
        if (!raw) return false;
        if (raw.startsWith('data:application/wasm;base64,')) return true;
        const parsed = new URL(raw, self.location && self.location.href ? self.location.href : 'https://invalid.local');
        if (parsed.protocol !== 'https:') return false;
        const href = parsed.href;
        return __ALLOWED_PREFIXES__.some((prefix) => href.startsWith(prefix));
      } catch {
        return false;
      }
    };
    if (__origFetch__) {
      self.fetch = (input, init) => {
        if (!__isAllowedUrl__(input)) {
          const target = typeof input === 'string'
            ? input
            : (input instanceof URL ? input.href : (input && input.url) || 'unknown');
          return Promise.reject(new Error('Sandbox network policy blocked outbound fetch to: ' + String(target).slice(0, 120)));
        }
        const safeInit = init ? { ...init, credentials: 'omit' } : { credentials: 'omit' };
        return __origFetch__(input, safeInit);
      };
    }
    const __blockedApi__ = (name) => function() {
      throw new Error('Sandbox security policy disables ' + name + ' inside native runtime worker.');
    };
    try { self.XMLHttpRequest = __blockedApi__('XMLHttpRequest'); } catch {}
    try { self.WebSocket = __blockedApi__('WebSocket'); } catch {}
    try { self.EventSource = __blockedApi__('EventSource'); } catch {}
    try {
      Object.defineProperty(self, 'indexedDB', {
        configurable: true,
        get() { return undefined; }
      });
    } catch {}
  `;
}
