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

/** Validates relative entrypoint path (rejects traversal, drive prefixes, leading slashes, null bytes). */
export function sanitizeNativeEntryPath(rawPath: string, fallback = 'main.py'): string {
  if (!rawPath || typeof rawPath !== 'string') return fallback;
  const trimmed = rawPath.trim();
  if (!trimmed || /^[a-zA-Z]:|^[/\\]/.test(trimmed) || trimmed.includes('\0')) {
    throw new Error(`Invalid native runtime entry path: "${rawPath}"`);
  }
  const clean = trimmed.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  const segments = clean.split('/').filter(Boolean);
  if (segments.length === 0 || segments.some((seg) => seg === '..' || seg === '.')) {
    throw new Error(`Unsafe path traversal rejected in native entry path: "${rawPath}"`);
  }
  return segments.join('/');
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
 * runtime loads. Locks down network/storage/messaging globals non-configurably
 * as defense-in-depth inside the browser-enforced opaque-origin sandboxed frame.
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
      const __safeFetch__ = (input, init) => {
        if (!__isAllowedUrl__(input)) {
          const target = typeof input === 'string'
            ? input
            : (input instanceof URL ? input.href : (input && input.url) || 'unknown');
          return Promise.reject(new Error('Sandbox network policy blocked outbound fetch to: ' + String(target).slice(0, 120)));
        }
        const safeInit = init
          ? { ...init, credentials: 'omit', redirect: 'manual' }
          : { credentials: 'omit', redirect: 'manual' };
        return __origFetch__(input, safeInit).then((resp) => {
          if (resp && (resp.type === 'opaqueredirect' || (resp.status >= 300 && resp.status < 400))) {
            throw new Error('Sandbox network policy blocked outbound HTTP redirect.');
          }
          return resp;
        });
      };
      try {
        Object.defineProperty(self, 'fetch', {
          configurable: false,
          writable: false,
          value: __safeFetch__,
        });
      } catch {
        self.fetch = __safeFetch__;
      }
    }
    const __origImportScripts__ = typeof self.importScripts === 'function' ? self.importScripts.bind(self) : null;
    const __safeImportScripts__ = (...urls) => {
      for (const u of urls) {
        if (!__isAllowedUrl__(u)) {
          throw new Error('Sandbox security policy blocked importScripts to: ' + String(u).slice(0, 120));
        }
      }
      if (!__origImportScripts__) {
        throw new Error('Sandbox security policy disables importScripts inside native runtime worker.');
      }
      return __origImportScripts__(...urls);
    };
    const __blockedApi__ = (name) => function() {
      throw new Error('Sandbox security policy disables ' + name + ' inside native runtime worker.');
    };
    for (const [apiName, fn] of [
      ['XMLHttpRequest', __blockedApi__('XMLHttpRequest')],
      ['WebSocket', __blockedApi__('WebSocket')],
      ['EventSource', __blockedApi__('EventSource')],
      ['BroadcastChannel', __blockedApi__('BroadcastChannel')],
      ['SharedWorker', __blockedApi__('SharedWorker')],
      ['Worker', __blockedApi__('Worker')],
      ['importScripts', __safeImportScripts__],
    ]) {
      try {
        Object.defineProperty(self, apiName, {
          configurable: false,
          writable: false,
          value: fn,
        });
      } catch {
        try { self[apiName] = fn; } catch {}
      }
    }
    if (typeof self.navigator === 'object' && self.navigator) {
      try {
        Object.defineProperty(self.navigator, 'sendBeacon', {
          configurable: false,
          writable: false,
          value: __blockedApi__('navigator.sendBeacon'),
        });
      } catch {}
    }
    for (const storageProp of ['indexedDB', 'caches']) {
      try {
        Object.defineProperty(self, storageProp, {
          configurable: false,
          get() { return undefined; }
        });
      } catch {}
    }
  `;
}

/**
 * Builds strict Content-Security-Policy for the opaque-origin sandboxed iframe
 * that hosts the native WASM Web Worker. Enforced by the browser itself even if
 * user code mutates or deletes JS globals inside the worker.
 */
export function buildSandboxIframeCsp(allowedUrlPrefixes: string[]): string {
  const safePrefixes = allowedUrlPrefixes
    .filter((prefix) => /^https:\/\/[a-z0-9.-]+/i.test(prefix))
    .map((prefix) => prefix.replace(/['"\s;]/g, ''));
  const scriptSrc = ["'unsafe-inline'", "'unsafe-eval'", "'wasm-unsafe-eval'", 'blob:', ...safePrefixes].join(' ');
  const connectSrc = [...safePrefixes, 'data:'].join(' ');
  return `default-src 'none'; script-src ${scriptSrc}; connect-src ${connectSrc}; worker-src blob:;`;
}
