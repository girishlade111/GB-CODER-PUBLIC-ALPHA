import type { ProjectFile } from '../../../types/files';
import {
  buildWorkerSecurityPreamble,
  buildWorkerSha256Helper,
  clampNativeOutput,
  DEFAULT_NATIVE_EXECUTION_MS,
  MAX_NATIVE_HTML_BYTES,
  MAX_NATIVE_OUTPUT_BYTES,
  sanitizeWorkspaceFiles,
  WORDPRESS_BOOT_TIMEOUT_MS,
} from '../security';
import type {
  NativeExecutionRequest,
  NativeExecutionResult,
  NativeLogEntry,
  NativeRuntimeAdapter,
  NativeRuntimeCapabilities,
  WordPressSnapshot,
} from '../types';
import { IsolatedWorkerClient } from '../workerClient';

const PHP_UNIVERSAL_URL = 'https://cdn.jsdelivr.net/npm/@php-wasm/universal@3.1.68/+esm';
const PHP_83_PREFIX = 'https://cdn.jsdelivr.net/npm/@php-wasm/web-8-3@3.1.68/';
const PHP_83_LOADER_URL = `${PHP_83_PREFIX}asyncify/php_8_3.js`;
const PHP_83_WASM_URL = `${PHP_83_PREFIX}asyncify/8_3_37/php_8_3.wasm`;
const WP_PLAYGROUND_URL = 'https://cdn.jsdelivr.net/npm/@wp-playground/wordpress@3.1.68/+esm';
// Pinned to exact gitHead commit of @wp-playground/wordpress@3.1.68 (never floating @trunk).
const WP_PLAYGROUND_BUILDS_COMMIT = '5a816ff19c73305fcb917c56abdb7d048440a825';
const WP_BUILDS_PREFIX =
  `https://cdn.jsdelivr.net/gh/WordPress/wordpress-playground@${WP_PLAYGROUND_BUILDS_COMMIT}/packages/playground/wordpress-builds/src/`;
const WP_CORE_URL = `${WP_BUILDS_PREFIX}wordpress/wp-6.7.tar.zst`;
const WP_CORE_SIZE = 4_301_555;
const WP_CORE_SHA256 = 'eee1e6b00b3886a6b387229323ee311960ff61502aebdb3ef03e06eb78b4fc87';
const WP_SQLITE_URL = `${WP_BUILDS_PREFIX}sqlite-database-integration/sqlite-database-integration-trunk.zip`;
const WP_SQLITE_SIZE = 254_121;
const WP_SQLITE_SHA256 = '746ab8f34c88354cf3d41f30b81d88c5df16560f6831ed3f357e86f665d84605';

export const PHP_CAPABILITIES: NativeRuntimeCapabilities = {
  id: 'php',
  label: 'PHP 8.3 (WASM)',
  runtimeName: '@php-wasm/universal@3.1.68 + @php-wasm/web-8-3@3.1.68 (PHP 8.3.37 WebAssembly)',
  license: 'GPL-2.0-or-later AND PHP-3.01',
  supportsTerminalOutput: true,
  supportsHtmlPreview: true,
  supportsInteractiveForms: true,
  supportsPackages: false,
  supportsCancellation: true,
  supportsMultiFile: true,
  experimental: false,
  maxExecutionMs: DEFAULT_NATIVE_EXECUTION_MS,
  maxOutputBytes: MAX_NATIVE_OUTPUT_BYTES,
  limitations: [
    'Runs PHP 8.3.37 in an isolated Web Worker with in-memory filesystem (/www), HttpCookieStore, and PDO SQLite.',
    'Supports GET/POST routing, multi-file includes, sessions/cookies within the worker, and SQLite databases.',
    'Unsupported: Composer network installs, MySQL/PostgreSQL TCP sockets, cURL outbound internet requests, proc_open, and persistent server processes.',
  ],
};

export const WORDPRESS_CAPABILITIES: NativeRuntimeCapabilities = {
  id: 'wordpress',
  label: 'WordPress 6.7 Playground (WASM)',
  runtimeName: '@wp-playground/wordpress 3.1.68 + PHP 8.3 + SQLite',
  license: 'GPL-2.0-or-later',
  supportsTerminalOutput: true,
  supportsHtmlPreview: true,
  supportsInteractiveForms: true,
  supportsPackages: false,
  supportsCancellation: true,
  supportsMultiFile: true,
  experimental: true,
  maxExecutionMs: DEFAULT_NATIVE_EXECUTION_MS,
  maxOutputBytes: MAX_NATIVE_OUTPUT_BYTES,
  limitations: [
    'Runs WordPress 6.7 Core + SQLite database drop-in inside an isolated PHP 8.3 Web Worker (ephemeral sandbox credentials: admin / password).',
    'Isolated from GB Coder app credentials, cookies, localStorage, and unrelated projects.',
    'Unsupported: downloading remote plugins/themes from wordpress.org inside PHP, external SMTP email, persistent cloud disk state across resets, and real cron daemons.',
  ],
};

function getPhpAllowedPrefixes(mode: 'php' | 'wordpress'): string[] {
  return [
    'https://cdn.jsdelivr.net/npm/@php-wasm/',
    'https://cdn.jsdelivr.net/npm/@wp-playground/',
    'https://cdn.jsdelivr.net/npm/ini@4.1.2/',
    'https://cdn.jsdelivr.net/npm/wasm-feature-detect@1.8.0/',
    PHP_83_PREFIX,
    ...(mode === 'wordpress' ? [WP_BUILDS_PREFIX] : []),
  ];
}

function buildPhpOrWordPressWorkerScript(mode: 'php' | 'wordpress'): string {
  const allowedPrefixes = getPhpAllowedPrefixes(mode);
  const security = buildWorkerSecurityPreamble(allowedPrefixes);
  const sha256Helper = buildWorkerSha256Helper();

  return `
${security}
${sha256Helper}
const MODE = ${JSON.stringify(mode)};
const DOC_ROOT = MODE === 'wordpress' ? '/wordpress' : '/www';
const SITE_URL = MODE === 'wordpress' ? 'http://playground.local' : 'http://php.local';

let phpUniversalMod = null;
let wpPlaygroundMod = null;
let handler = null;
let primaryPhp = null;
let knownWorkspacePaths = [];

async function ensurePhpModules() {
  if (!phpUniversalMod) {
    phpUniversalMod = await import('${PHP_UNIVERSAL_URL}');
  }
  if (MODE === 'wordpress' && !wpPlaygroundMod) {
    wpPlaygroundMod = await import('${WP_PLAYGROUND_URL}');
  }
}

async function createPhpRuntimeId() {
  await ensurePhpModules();
  const loader = await import('${PHP_83_LOADER_URL}');
  return phpUniversalMod.loadPHPRuntime(loader, {
    locateFile: (file) =>
      String(file).endsWith('.wasm') ? '${PHP_83_WASM_URL}' : '${PHP_83_PREFIX}asyncify/' + file,
  });
}

function writeWorkspaceFiles(php, files) {
  if (!php) return;
  for (const prevPath of knownWorkspacePaths) {
    const absPrev = DOC_ROOT + '/' + prevPath;
    try {
      if (php.fileExists(absPrev) && !php.isDir(absPrev)) {
        php.unlink(absPrev);
      }
    } catch {}
  }
  const nextPaths = [];
  for (const file of files || []) {
    const clean = String(file.path || '').replace(/^\\/+/, '');
    if (!clean || clean.includes('..')) continue;
    if (MODE === 'wordpress' && clean === 'index.html') continue;
    const absPath = DOC_ROOT + '/' + clean;
    const slash = absPath.lastIndexOf('/');
    if (slash > 0) {
      php.mkdirTree(absPath.slice(0, slash));
    }
    php.writeFile(absPath, String(file.content ?? ''));
    nextPaths.push(clean);
  }
  knownWorkspacePaths = nextPaths;
}

async function activateWordPressWorkspace(files) {
  if (!primaryPhp) return;
  let siteTitle = 'GB Coder WordPress Playground';
  let pluginEntry = null;
  let themeSlug = null;

  const blueprintFile = (files || []).find((f) => String(f.path || '').toLowerCase() === 'blueprint.json');
  if (blueprintFile && blueprintFile.content) {
    try {
      const bp = JSON.parse(blueprintFile.content);
      if (bp && typeof bp.siteTitle === 'string' && bp.siteTitle.trim()) {
        siteTitle = bp.siteTitle.trim();
      }
      if (bp && typeof bp.activatePlugin === 'string' && bp.activatePlugin.trim()) {
        pluginEntry = bp.activatePlugin.trim();
      }
      if (bp && typeof bp.activateTheme === 'string' && bp.activateTheme.trim()) {
        themeSlug = bp.activateTheme.trim();
      }
    } catch {}
  }

  if (!pluginEntry) {
    const pluginMain = (files || []).find((f) => /^wp-content\\/plugins\\/([^/]+)\\/\\1\\.php$/i.test(String(f.path || '')));
    if (pluginMain) {
      pluginEntry = String(pluginMain.path).replace(/^wp-content\\/plugins\\//i, '');
    }
  }
  if (!themeSlug) {
    const themeCss = (files || []).find((f) => /^wp-content\\/themes\\/([^/]+)\\/style\\.css$/i.test(String(f.path || '')));
    if (themeCss) {
      themeSlug = String(themeCss.path).split('/')[2] || null;
    }
  }

  const phpParts = [
    "<?php",
    "if (!defined('WP_USE_THEMES')) define('WP_USE_THEMES', false);",
    "require_once '/wordpress/wp-load.php';",
    "require_once ABSPATH . 'wp-admin/includes/plugin.php';",
    "update_option('blogname', " + JSON.stringify(siteTitle) + ");",
  ];
  if (pluginEntry) {
    const pJson = JSON.stringify(pluginEntry);
    phpParts.push("if (file_exists(WP_PLUGIN_DIR . '/' . " + pJson + ")) { activate_plugin(" + pJson + "); }");
  }
  if (themeSlug) {
    const tJson = JSON.stringify(themeSlug);
    phpParts.push("if (is_dir(get_theme_root() . '/' . " + tJson + ")) { switch_theme(" + tJson + "); }");
  }
  const bootstrapPhp = phpParts.join("\\n");
  try {
    const bootRes = await primaryPhp.run({ code: bootstrapPhp });
    if (bootRes && bootRes.errors) {
      self.postMessage({
        kind: 'log',
        level: 'warn',
        message: 'WordPress workspace bootstrap stderr: ' + String(bootRes.errors),
      });
    }
  } catch (err) {
    self.postMessage({
      kind: 'log',
      level: 'warn',
      message: 'WordPress workspace bootstrap warning: ' + (err && err.message ? err.message : String(err)),
    });
  }
}

function normalizeRoutePath(rawUrl) {
  let clean = String(rawUrl || '/').trim() || '/';
  if (clean.startsWith(SITE_URL)) {
    clean = clean.slice(SITE_URL.length) || '/';
  }
  try {
    const u = new URL(clean, SITE_URL);
    if (u.origin !== SITE_URL) return '/';
    return u.pathname + u.search;
  } catch {
    return clean.startsWith('/') ? clean : '/' + clean;
  }
}

function resolveVfsAssets(html) {
  if (!primaryPhp || !html) return html;
  const readVfsAsset = (rawHref) => {
    let href = String(rawHref || '').split(SITE_URL).join('');
    if (/^https?:\\/\\//i.test(href) || href.startsWith('//') || href.startsWith('data:')) return null;
    const relPath = href.split('?')[0].split('#')[0].replace(/^\\/+/, '');
    if (!relPath || relPath.includes('..')) return null;
    const candidates = [
      DOC_ROOT + '/' + relPath,
      MODE === 'wordpress' ? '/wordpress/' + relPath : '/www/' + relPath,
    ];
    for (const absPath of candidates) {
      try {
        if (primaryPhp.fileExists(absPath) && !primaryPhp.isDir(absPath)) {
          return { relPath, text: primaryPhp.readFileAsText(absPath) };
        }
      } catch {}
    }
    return null;
  };

  let out = html.replace(/<link\\b([^>]*)>/gi, (full, attrs) => {
    if (!/rel=["'](?:stylesheet|icon|shortcut icon|apple-touch-icon|wlwmanifest|EditURI)[^"']*["']/i.test(attrs)) {
      return full;
    }
    if (!/rel=["']stylesheet["']/i.test(attrs)) {
      return '';
    }
    const hrefMatch = attrs.match(/href=["']([^"']+)["']/i);
    if (!hrefMatch) return '';
    const asset = readVfsAsset(hrefMatch[1]);
    if (asset && asset.text && asset.text.length < 180000) {
      const safeCss = asset.text.replace(/<\\/style/gi, '<\\\\/style');
      return '<style data-gb-vfs="' + asset.relPath.replace(/"/g, '') + '">' + safeCss + '</style>';
    }
    return '';
  });

  out = out.replace(/<script\\b([^>]*)src=["']([^"']+)["']([^>]*)>\\s*<\\/script>/gi, (full, pre, src) => {
    if (/^https?:\\/\\//i.test(src) || src.startsWith('//')) return '';
    const asset = readVfsAsset(src);
    if (asset && asset.text && asset.text.length < 300000) {
      const safeJs = asset.text.replace(/<\\/script/gi, '<\\\\/script');
      return '<script data-gb-vfs="' + asset.relPath.replace(/"/g, '') + '">' + safeJs + '</script>';
    }
    return '';
  });

  return out;
}

function decorateHtmlPreview(rawHtml, currentPath) {
  let html = String(rawHtml || '');
  html = html.split(SITE_URL).join('');
  html = resolveVfsAssets(html);

  if (MODE === 'wordpress') {
    const wpShim = '<script>window.wp=window.wp||{i18n:{setLocaleData:function(){},__:function(s){return s;}},hooks:{addFilter:function(){},addAction:function(){},applyFilters:function(t,v){return v;}}};<\\/script>';
    if (/<head[^>]*>/i.test(html)) {
      html = html.replace(/<head[^>]*>/i, (m) => m + wpShim);
    } else {
      html = wpShim + html;
    }
  }

  const bridgeScript = \`<script>
(function(){
  var currentPath = \${JSON.stringify(currentPath || '/')};
  function sendNav(method, path, body) {
    window.parent.postMessage({
      __gbNativeNav: true,
      method: method || 'GET',
      path: path || '/',
      body: body || ''
    }, '*');
  }
  document.addEventListener('click', function(ev) {
    var link = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
    if (!link) return;
    var href = link.getAttribute('href') || '';
    if (!href || href.startsWith('#') || /^(mailto:|tel:|javascript:)/i.test(href)) return;
    if ((href.indexOf('http://') === 0 || href.indexOf('https://') === 0) && href.indexOf(\${JSON.stringify(SITE_URL)}) !== 0) return;
    if (link.target === '_blank') return;
    ev.preventDefault();
    try {
      var u = new URL(href, 'http://local.invalid' + currentPath);
      sendNav('GET', u.pathname + u.search, '');
    } catch {
      sendNav('GET', href, '');
    }
  }, true);
  document.addEventListener('submit', function(ev) {
    var form = ev.target;
    if (!form || form.tagName !== 'FORM') return;
    ev.preventDefault();
    var action = form.getAttribute('action') || currentPath;
    var method = (form.getAttribute('method') || 'GET').toUpperCase();
    var fd = new FormData(form);
    var params = new URLSearchParams();
    fd.forEach(function(val, key) {
      if (typeof val === 'string') params.append(key, val);
    });
    var encoded = params.toString();
    try {
      var u = new URL(action, 'http://local.invalid' + currentPath);
      if (method === 'GET') {
        var qs = u.search ? u.search + '&' + encoded : (encoded ? '?' + encoded : '');
        sendNav('GET', u.pathname + qs, '');
      } else {
        sendNav('POST', u.pathname + u.search, encoded);
      }
    } catch {
      sendNav(method === 'POST' ? 'POST' : 'GET', action, method === 'POST' ? encoded : '');
    }
  }, true);
})();
<\\/script>\`;

  if (/<\\/body>/i.test(html)) {
    html = html.replace(/<\\/body>/i, bridgeScript + '</body>');
  } else {
    html += bridgeScript;
  }
  return html;
}

async function handleRequestWithRedirects(req) {
  let method = req.method === 'POST' ? 'POST' : 'GET';
  let path = normalizeRoutePath(req.requestPath || '/');
  let body = typeof req.body === 'string' ? req.body : '';

  for (let hop = 0; hop < 5; hop++) {
    const requestHeaders = {};
    if (method === 'POST') {
      requestHeaders['content-type'] = req.contentType || 'application/x-www-form-urlencoded';
    }
    let resp = await handler.request({
      url: SITE_URL + path,
      method,
      headers: requestHeaders,
      body: method === 'POST' ? body : undefined,
    });
    if (
      MODE === 'php' &&
      resp.httpStatusCode === 404 &&
      !path.startsWith('/index.php') &&
      primaryPhp.fileExists('/www/index.php')
    ) {
      const qIdx = path.indexOf('?');
      const qs = qIdx >= 0 ? path.slice(qIdx) : '';
      resp = await handler.request({
        url: SITE_URL + '/index.php' + qs,
        method,
        headers: { ...requestHeaders, 'x-gb-original-uri': path },
        body: method === 'POST' ? body : undefined,
      });
    }
    const locHeader = resp.headers && (resp.headers.location || resp.headers.Location);
    const location = Array.isArray(locHeader) ? locHeader[0] : locHeader;
    if (resp.httpStatusCode >= 300 && resp.httpStatusCode < 400 && location) {
      path = normalizeRoutePath(location);
      method = 'GET';
      body = '';
      continue;
    }
    const ctHeader = resp.headers && (resp.headers['content-type'] || resp.headers['Content-Type']);
    const ct = String(Array.isArray(ctHeader) ? ctHeader[0] : ctHeader || 'text/html');
    const isHtml = ct.includes('text/html') || /<html|<body|<div|<!doctype/i.test(resp.text || '');
    const finalHtml = isHtml
      ? decorateHtmlPreview(String(resp.text || '').slice(0, ${MAX_NATIVE_HTML_BYTES}), path)
      : undefined;
    return {
      statusCode: Number(resp.httpStatusCode || 200),
      mimeType: ct,
      currentPath: path,
      html: finalHtml,
      text: String(resp.text || ''),
      errors: String(resp.errors || ''),
    };
  }
  throw new Error('Too many redirects handling ' + path);
}

self.onmessage = async (event) => {
  const { id, method, payload } = event.data || {};
  try {
    if (method === 'init') {
      await ensurePhpModules();
      const files = (payload && payload.files) || [];
      if (MODE === 'wordpress') {
        self.postMessage({ kind: 'progress', label: 'Downloading WordPress 6.7 & SQLite bundles...' });
        const sha256HexFallback = (bytes) => {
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
        const fetchVerifiedBundle = async (url, label, expectedBytes, expectedSha256) => {
          const r = await fetch(url);
          if (!r.ok) throw new Error('Failed to fetch ' + label + ': HTTP ' + r.status);
          const buf = await r.arrayBuffer();
          if (buf.byteLength !== expectedBytes) {
            throw new Error(label + ' byte size mismatch (' + buf.byteLength + ' != ' + expectedBytes + ')');
          }
          let hex;
          if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
            const digest = await crypto.subtle.digest('SHA-256', buf);
            hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
          } else {
            hex = sha256HexFallback(new Uint8Array(buf));
          }
          if (hex !== expectedSha256) {
            throw new Error(label + ' SHA-256 integrity verification failed.');
          }
          return buf;
        };
        const [wpBuf, sqliteBuf] = await Promise.all([
          fetchVerifiedBundle('${WP_CORE_URL}', 'WordPress bundle', ${WP_CORE_SIZE}, '${WP_CORE_SHA256}'),
          fetchVerifiedBundle('${WP_SQLITE_URL}', 'SQLite plugin', ${WP_SQLITE_SIZE}, '${WP_SQLITE_SHA256}'),
        ]);
        self.postMessage({ kind: 'progress', label: 'Booting PHP 8.3 & installing WordPress SQLite...' });
        const wpFile = new File([wpBuf], 'wp-6.7.tar.zst', { type: 'application/octet-stream' });
        const sqliteFile = new File([sqliteBuf], 'sqlite.zip', { type: 'application/zip' });
        handler = await wpPlaygroundMod.bootWordPressAndRequestHandler({
          createPhpRuntime: createPhpRuntimeId,
          phpVersion: '8.3',
          siteUrl: SITE_URL,
          wordPressZip: wpFile,
          sqliteIntegrationPluginZip: sqliteFile,
          wordpressInstallMode: 'install-from-existing-files-if-needed',
          onPHPInstanceCreated: async (php, { isPrimary }) => {
            if (isPrimary) {
              primaryPhp = php;
            }
          },
          onProgress: (caption) => {
            if (caption) self.postMessage({ kind: 'progress', label: String(caption) });
          },
        });
        if (!primaryPhp && typeof handler.getPrimaryPhp === 'function') {
          primaryPhp = await handler.getPrimaryPhp();
        }
        writeWorkspaceFiles(primaryPhp, files);
        await activateWordPressWorkspace(files);
      } else {
        self.postMessage({ kind: 'progress', label: 'Loading PHP 8.3 WebAssembly runtime...' });
        const runtimeId = await createPhpRuntimeId();
        primaryPhp = new phpUniversalMod.PHP(runtimeId);
        primaryPhp.mkdirTree('/www');
        writeWorkspaceFiles(primaryPhp, files);
        handler = new phpUniversalMod.PHPRequestHandler({
          phpFactory: () => primaryPhp,
          documentRoot: '/www',
          absoluteUrl: SITE_URL,
          cookieStore: new phpUniversalMod.HttpCookieStore(),
        });
      }
      self.postMessage({ kind: 'response', id, ok: true, result: { ready: true } });
      return;
    }

    if (method === 'syncFiles') {
      if (primaryPhp) {
        writeWorkspaceFiles(primaryPhp, (payload && payload.files) || []);
        if (MODE === 'wordpress') {
          await activateWordPressWorkspace((payload && payload.files) || []);
        }
      }
      self.postMessage({ kind: 'response', id, ok: true, result: { synced: true } });
      return;
    }

    if (method === 'execute') {
      if (!handler || !primaryPhp) throw new Error('PHP runtime not initialized.');
      const t0 = performance.now();
      const files = (payload && payload.files) || [];
      if (files.length > 0) {
        writeWorkspaceFiles(primaryPhp, files);
      }
      if (MODE === 'php' && payload && payload.mode === 'script') {
        const rawEntry = String(payload.entryFile || 'index.php').trim().replace(/^\\/+/, '').replace(/^(?:\\.\\/)+/, '');
        if (!rawEntry || /^[a-zA-Z]:/.test(rawEntry) || rawEntry.includes('..') || rawEntry.includes('\\0')) {
          throw new Error('Unsafe PHP script path rejected: ' + rawEntry);
        }
        const relCwd = String(payload.cwd || '').trim().replace(/^\\/+/, '');
        if (relCwd.includes('..') || relCwd.includes('\\0')) {
          throw new Error('Unsafe PHP cwd rejected: ' + relCwd);
        }
        const absEntry = DOC_ROOT + '/' + rawEntry;
        const absCwd = relCwd ? DOC_ROOT + '/' + relCwd : DOC_ROOT;
        const cliArgs = Array.isArray(payload.args) ? payload.args.map(String) : [];
        const stdinStr = String(payload.stdin || '');
        const argvArr = [rawEntry, ...cliArgs];
        const wrapper = [
          '<?php',
          '$__gb_cwd = ' + JSON.stringify(absCwd) + ';',
          'if (is_dir($__gb_cwd)) chdir($__gb_cwd);',
          '$argv = json_decode(' + JSON.stringify(JSON.stringify(argvArr)) + ', true);',
          '$argc = count($argv);',
          '$_SERVER["argv"] = $argv;',
          '$_SERVER["argc"] = $argc;',
          '$__gb_stdin = ' + JSON.stringify(stdinStr) + ';',
          'if (!defined("GB_STDIN_DATA")) define("GB_STDIN_DATA", $__gb_stdin);',
          'set_include_path(' + JSON.stringify(DOC_ROOT) + ' . PATH_SEPARATOR . get_include_path());',
          'require ' + JSON.stringify(absEntry) + ';',
        ].join('\\n');
        const cliRes = await primaryPhp.run({ code: wrapper });
        const durationMs = Math.round(performance.now() - t0);
        const exitCode = Number(cliRes.exitCode ?? (cliRes.errors ? 1 : 0));
        self.postMessage({
          kind: 'response',
          id,
          ok: true,
          result: {
            statusCode: exitCode === 0 ? 200 : 500,
            mimeType: 'text/plain; charset=utf-8',
            currentPath: '/' + rawEntry,
            text: String(cliRes.text || ''),
            errors: String(cliRes.errors || ''),
            exitCode,
            durationMs,
          },
        });
        return;
      }
      const res = await handleRequestWithRedirects(payload || {});
      const durationMs = Math.round(performance.now() - t0);
      self.postMessage({
        kind: 'response',
        id,
        ok: true,
        result: { ...res, durationMs },
      });
      return;
    }

    if (method === 'wpExportSnapshot') {
      if (MODE !== 'wordpress' || !primaryPhp) throw new Error('WordPress runtime not initialized.');
      const metaRes = await primaryPhp.run({
        code: "<?php define('WP_USE_THEMES', false); require_once '/wordpress/wp-load.php'; $db = defined('FQDB') ? FQDB : ''; if (!$db || !file_exists($db)) { $cands = array_merge(glob('/wordpress/wp-content/database/*sqlite*') ?: [], glob('/wordpress/wp-content/database/.ht.*') ?: []); $db = $cands[0] ?? ''; } echo json_encode(['dbPath'=>$db,'siteTitle'=>get_option('blogname'),'activeTheme'=>get_stylesheet(),'activePlugins'=>get_option('active_plugins',[])]);",
      });
      let meta = {};
      try { meta = JSON.parse(String(metaRes.text || '{}')); } catch {}
      const dbPath = meta.dbPath && primaryPhp.fileExists(meta.dbPath)
        ? meta.dbPath
        : '/wordpress/wp-content/database/.ht.sqlite';
      if (!primaryPhp.fileExists(dbPath)) {
        throw new Error('WordPress SQLite database not found (resolved: ' + dbPath + ')');
      }
      const bytes = typeof primaryPhp.readFileAsBuffer === 'function'
        ? primaryPhp.readFileAsBuffer(dbPath)
        : primaryPhp.readFileAsBytes(dbPath);
      const maxBytes = 12 * 1024 * 1024;
      if (bytes.byteLength > maxBytes) {
        throw new Error('WordPress SQLite snapshot exceeds 12 MB export limit.');
      }
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.byteLength; i += chunk) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      }
      const sqliteBase64 = btoa(binary);
      const sha256 = await __gbSha256Hex__(bytes);
      self.postMessage({
        kind: 'response',
        id,
        ok: true,
        result: {
          version: '1',
          createdAt: Date.now(),
          siteTitle: meta.siteTitle || undefined,
          activeTheme: meta.activeTheme || undefined,
          activePlugins: Array.isArray(meta.activePlugins) ? meta.activePlugins : [],
          dbPath,
          sqliteBase64,
          byteLength: bytes.byteLength,
          sha256,
        },
      });
      return;
    }

    if (method === 'wpImportSnapshot') {
      if (MODE !== 'wordpress' || !primaryPhp) throw new Error('WordPress runtime not initialized.');
      const snap = payload && payload.snapshot;
      if (!snap || typeof snap.sqliteBase64 !== 'string' || !snap.sqliteBase64.length) {
        throw new Error('Invalid WordPress snapshot payload.');
      }
      const binary = atob(snap.sqliteBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      if (bytes.byteLength > 12 * 1024 * 1024) {
        throw new Error('WordPress snapshot exceeds 12 MB import limit.');
      }
      const actualSha = await __gbSha256Hex__(bytes);
      if (snap.sha256 && actualSha !== snap.sha256) {
        throw new Error('WordPress snapshot SHA-256 mismatch; import aborted.');
      }
      const targetPath =
        typeof snap.dbPath === 'string' &&
        snap.dbPath.startsWith('/wordpress/wp-content/database/') &&
        !snap.dbPath.includes('..')
          ? snap.dbPath
          : '/wordpress/wp-content/database/.ht.sqlite';
      primaryPhp.mkdirTree('/wordpress/wp-content/database');
      primaryPhp.writeFile(targetPath, bytes);
      self.postMessage({ kind: 'response', id, ok: true, result: { restored: true, byteLength: bytes.byteLength, sha256: actualSha } });
      return;
    }

    if (method === 'wpListExtensions') {
      if (MODE !== 'wordpress' || !primaryPhp) throw new Error('WordPress runtime not initialized.');
      const infoRes = await primaryPhp.run({
        code: "<?php define('WP_USE_THEMES', false); require_once '/wordpress/wp-load.php'; require_once ABSPATH . 'wp-admin/includes/plugin.php'; echo json_encode(['plugins'=>array_keys(get_plugins()),'activePlugins'=>get_option('active_plugins',[]),'themes'=>array_keys(wp_get_themes()),'activeTheme'=>get_stylesheet()]);",
      });
      const parsed = JSON.parse(String(infoRes.text || '{}'));
      self.postMessage({ kind: 'response', id, ok: true, result: parsed });
      return;
    }

    throw new Error('Unknown PHP worker method: ' + method);
  } catch (err) {
    self.postMessage({
      kind: 'response',
      id,
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
};
`;
}

export class PhpWorkerAdapter implements NativeRuntimeAdapter {
  public readonly id: 'php' | 'wordpress';
  public readonly capabilities: NativeRuntimeCapabilities;
  private client: IsolatedWorkerClient;

  constructor(mode: 'php' | 'wordpress') {
    this.id = mode;
    this.capabilities = mode === 'wordpress' ? WORDPRESS_CAPABILITIES : PHP_CAPABILITIES;
    this.client = new IsolatedWorkerClient(
      () => buildPhpOrWordPressWorkerScript(mode),
      false,
      getPhpAllowedPrefixes(mode),
    );
  }

  public async init(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void> {
    const initTimeout =
      this.id === 'wordpress' ? WORDPRESS_BOOT_TIMEOUT_MS : 90_000;
    onLog({
      level: 'info',
      message:
        this.id === 'wordpress'
          ? 'Booting WordPress Playground 6.7 (PHP 8.3 + SQLite WASM)...'
          : 'Initializing PHP 8.3.37 WebAssembly runtime...',
    });
    await this.client.call(
      'init',
      { files: sanitizeWorkspaceFiles(files) },
      initTimeout,
      onLog,
      onProgress,
    );
    onLog({
      level: 'success',
      message:
        this.id === 'wordpress'
          ? 'WordPress Playground SQLite runtime ready (sandbox admin: admin / password).'
          : 'PHP 8.3 WASM request handler ready.',
    });
  }

  public async syncFiles(files: ProjectFile[]): Promise<void> {
    if (!this.client.isAlive()) return;
    await this.client.call('syncFiles', { files: sanitizeWorkspaceFiles(files) }, 15_000);
  }

  public async exportWordPressSnapshot(): Promise<WordPressSnapshot> {
    if (this.id !== 'wordpress') {
      throw new Error('exportWordPressSnapshot is only supported in wordpress mode.');
    }
    return this.client.call<WordPressSnapshot>('wpExportSnapshot', {}, 30_000);
  }

  public async importWordPressSnapshot(
    snapshot: WordPressSnapshot,
  ): Promise<{ restored: boolean; byteLength: number; sha256: string }> {
    if (this.id !== 'wordpress') {
      throw new Error('importWordPressSnapshot is only supported in wordpress mode.');
    }
    return this.client.call('wpImportSnapshot', { snapshot }, 30_000);
  }

  public async listWordPressExtensions(): Promise<{
    plugins: string[];
    activePlugins: string[];
    themes: string[];
    activeTheme: string;
  }> {
    if (this.id !== 'wordpress') {
      throw new Error('listWordPressExtensions is only supported in wordpress mode.');
    }
    return this.client.call('wpListExtensions', {}, 15_000);
  }

  public async execute(
    request: NativeExecutionRequest,
    onLog: (entry: NativeLogEntry) => void,
  ): Promise<NativeExecutionResult> {
    const safeFiles = sanitizeWorkspaceFiles(
      (request as NativeExecutionRequest & { _files?: ProjectFile[] })._files ?? [],
    );
    const requestPath =
      request.requestPath ||
      (this.id === 'php' && request.entryFile && request.entryFile.endsWith('.php')
        ? `/${request.entryFile.replace(/^\/+/, '')}`
        : '/');
    const method = request.method ?? 'GET';
    onLog({ level: 'info', message: `${method} ${requestPath}` });

    try {
      const res = await this.client.call<{
        statusCode: number;
        mimeType: string;
        currentPath: string;
        html?: string;
        text: string;
        errors?: string;
        exitCode?: number;
        durationMs: number;
      }>(
        'execute',
        {
          mode: request.mode,
          entryFile: request.entryFile,
          args: request.args,
          stdin: request.stdin,
          cwd: request.cwd,
          requestPath,
          method,
          body: request.body ?? '',
          contentType: request.contentType,
          files: safeFiles,
        },
        this.capabilities.maxExecutionMs,
        onLog,
      );

      const errClamped = clampNativeOutput(res.errors || '');
      const textClamped = clampNativeOutput(res.text || '');
      const exitCode = res.exitCode !== undefined ? res.exitCode : (res.statusCode < 500 ? 0 : 1);
      const ok = exitCode === 0;
      if (errClamped.text) {
        onLog({ level: 'warn', message: errClamped.text });
      }
      onLog({
        level: ok ? 'success' : 'error',
        message: `${method} ${res.currentPath} -> HTTP ${res.statusCode} (${res.durationMs}ms)`,
      });

      return {
        ok,
        stdout: textClamped.text,
        stderr: errClamped.text,
        exitCode,
        html: res.html,
        statusCode: res.statusCode,
        currentPath: res.currentPath,
        mimeType: res.mimeType,
        durationMs: res.durationMs,
        truncated: textClamped.truncated || errClamped.truncated,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onLog({ level: 'error', message: msg });
      return {
        ok: false,
        stdout: '',
        stderr: msg,
        exitCode: 1,
        durationMs: 0,
        error: msg,
      };
    }
  }

  public cancel(onLog?: (entry: NativeLogEntry) => void): void {
    this.client.cancel(`${this.id.toUpperCase()} execution cancelled; worker terminated.`, onLog);
  }

  public async reset(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void> {
    this.client.terminate();
    this.client = new IsolatedWorkerClient(
      () => buildPhpOrWordPressWorkerScript(this.id),
      false,
      getPhpAllowedPrefixes(this.id),
    );
    await this.init(files, onLog, onProgress);
  }

  public dispose(): void {
    this.client.terminate();
  }
}
