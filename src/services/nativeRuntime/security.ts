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
    .replace(/\bsk-[0-9A-Za-z_-]{20,}\b/g, '[REDACTED_API_KEY]')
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
export function buildWorkerSecurityPreamble(
  allowedUrlPrefixes: string[],
  options?: { allowBlobWorkers?: boolean; allowAllowedXhr?: boolean },
): string {
  const serializedPrefixes = JSON.stringify(allowedUrlPrefixes);
  const allowBlobWorkers = Boolean(options?.allowBlobWorkers);
  const allowAllowedXhr = Boolean(options?.allowAllowedXhr);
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
    const __origWorker__ = typeof self.Worker === 'function' ? self.Worker : null;
    const __safeWorker__ = ${allowBlobWorkers ? `function(url, opts) {
      const s = String(url || '');
      if (!s.startsWith('blob:') && !__isAllowedUrl__(s)) {
        throw new Error('Sandbox security policy blocked nested Worker to: ' + s.slice(0, 120));
      }
      if (!__origWorker__) throw new Error('Nested Worker unavailable.');
      return new __origWorker__(url, opts);
    }` : `__blockedApi__('Worker')`};
    const __origXhr__ = typeof self.XMLHttpRequest === 'function' ? self.XMLHttpRequest : null;
    const __safeXhr__ = ${allowAllowedXhr ? `function() {
      if (!__origXhr__) throw new Error('XMLHttpRequest unavailable.');
      const xhr = new __origXhr__();
      const origOpen = xhr.open.bind(xhr);
      xhr.open = function(method, url, ...rest) {
        const m = String(method || 'GET').toUpperCase();
        if (m !== 'GET' && m !== 'HEAD') {
          throw new Error('Sandbox security policy blocks non-GET XMLHttpRequest method: ' + m);
        }
        if (!__isAllowedUrl__(url)) {
          throw new Error('Sandbox network policy blocked XMLHttpRequest to: ' + String(url).slice(0, 120));
        }
        xhr.withCredentials = false;
        return origOpen(method, url, ...rest);
      };
      return xhr;
    }` : `__blockedApi__('XMLHttpRequest')`};
    for (const [apiName, fn] of [
      ['XMLHttpRequest', __safeXhr__],
      ['WebSocket', __blockedApi__('WebSocket')],
      ['EventSource', __blockedApi__('EventSource')],
      ['BroadcastChannel', __blockedApi__('BroadcastChannel')],
      ['SharedWorker', __blockedApi__('SharedWorker')],
      ['Worker', __safeWorker__],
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
  const connectSrc = [...safePrefixes, 'blob:', 'data:'].join(' ');
  return `default-src 'none'; script-src ${scriptSrc}; connect-src ${connectSrc}; worker-src blob:;`;
}

/**
 * Pure-JS SHA-256 helper emitted inside opaque-origin sandboxed Web Workers,
 * where `crypto.subtle` is undefined because `null` origins are not secure contexts.
 */
export function buildWorkerSha256Helper(): string {
  return `
    const __gbSha256Hex__ = async (input) => {
      const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
      if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
        const digest = await crypto.subtle.digest('SHA-256', bytes);
        return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
      }
      const K = new Uint32Array([
        0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
        0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
        0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
        0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
        0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
        0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
        0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
        0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
      ]);
      const rotr = (x, n) => (x >>> n) | (x << (32 - n));
      const len = bytes.length;
      const bitLen = len * 8;
      const paddedLen = Math.ceil((len + 9) / 64) * 64;
      const msg = new Uint8Array(paddedLen);
      msg.set(bytes);
      msg[len] = 0x80;
      const dv = new DataView(msg.buffer);
      dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
      dv.setUint32(paddedLen - 4, bitLen >>> 0, false);
      let h0=0x6a09e667,h1=0xbb67ae85,h2=0x3c6ef372,h3=0xa54ff53a,h4=0x510e527f,h5=0x9b05688c,h6=0x1f83d9ab,h7=0x5be0cd19;
      const w = new Uint32Array(64);
      for (let off = 0; off < paddedLen; off += 64) {
        for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
        for (let i = 16; i < 64; i++) {
          const s0 = rotr(w[i-15],7) ^ rotr(w[i-15],18) ^ (w[i-15] >>> 3);
          const s1 = rotr(w[i-2],17) ^ rotr(w[i-2],19) ^ (w[i-2] >>> 10);
          w[i] = (w[i-16] + s0 + w[i-7] + s1) >>> 0;
        }
        let a=h0,b=h1,c=h2,d=h3,e=h4,f=h5,g=h6,h=h7;
        for (let i = 0; i < 64; i++) {
          const S1 = rotr(e,6) ^ rotr(e,11) ^ rotr(e,25);
          const ch = (e & f) ^ ((~e) & g);
          const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
          const S0 = rotr(a,2) ^ rotr(a,13) ^ rotr(a,22);
          const maj = (a & b) ^ (a & c) ^ (b & c);
          const t2 = (S0 + maj) >>> 0;
          h=g; g=f; f=e; e=(d + t1) >>> 0; d=c; c=b; b=a; a=(t1 + t2) >>> 0;
        }
        h0=(h0+a)>>>0; h1=(h1+b)>>>0; h2=(h2+c)>>>0; h3=(h3+d)>>>0;
        h4=(h4+e)>>>0; h5=(h5+f)>>>0; h6=(h6+g)>>>0; h7=(h7+h)>>>0;
      }
      return [h0,h1,h2,h3,h4,h5,h6,h7].map((v) => v.toString(16).padStart(8, '0')).join('');
    };
  `;
}
