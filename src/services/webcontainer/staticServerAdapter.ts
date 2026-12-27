/**
 * Minimal Static Website Execution Adapter for VS Code IDE (Phase 04).
 *
 * Allows projects without `package.json` (plain HTML/CSS/JS workspaces,
 * migrated legacy static projects, multi-page static sites, and static assets)
 * to execute and preview inside WebContainer using Node's built-in `http`
 * module — requiring zero `npm install` and writing zero temporary files
 * into the user's project tree.
 *
 * Also builds an isolated `srcDoc` fallback ONLY when WebContainer is
 * unavailable in the current browser environment.
 */

import type { ProjectFile, ProjectType } from '../../types/files';
import {
  buildConsoleBridgeScript,
  PREVIEW_STORAGE_SHIM_SCRIPT,
} from '../consoleBridge';
import { PREVIEW_AUDIT_PROBE_SCRIPT } from '../audit/previewAuditBridge';
import { PREVIEW_DESIGN_LAB_PROBE_SCRIPT } from '../designLab/previewDesignBridge';
import { PREVIEW_VISUAL_EDIT_PROBE_SCRIPT } from '../visualEdit/visualEditBridge';
import { instrumentHtmlForVisualEdit } from '../visualEdit/sourceMapper';
import type { VisualEditSourceMap } from '../visualEdit/visualEditTypes';
import {
  type ExternalLibrary,
  generateExternalLibraryTags,
} from '../externalLibraryValidation';

export const STATIC_SERVER_DEFAULT_PORT = 4173;

export const isStaticPreviewable = (
  files: ProjectFile[],
  projectType?: ProjectType,
): boolean => {
  if (!files || files.length === 0) return false;
  if (projectType === 'react' || projectType === 'vue') return false;
  return files.some((f) => /\.(html?|css|m?js)$/i.test(f.path));
};

const NODE_STATIC_SERVER_SOURCE = String.raw`
const http = require('http');
const fs = require('fs');
const path = require('path');

const rootDir = process.cwd();
const port = Number(process.env.PORT || 4173);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm',
};

function resolveSafe(urlPath) {
  let decoded = '/';
  try {
    decoded = decodeURIComponent((urlPath || '/').split('?')[0].split('#')[0]);
  } catch {
    return null;
  }
  const rel = decoded.replace(/^\/+/, '') || 'index.html';
  const candidate = path.resolve(rootDir, rel);
  if (candidate !== rootDir && !candidate.startsWith(rootDir + path.sep)) {
    return null;
  }
  return candidate;
}

const server = http.createServer((req, res) => {
  const target = resolveSafe(req.url);
  if (!target) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  const candidates = [target];
  if (!path.extname(target)) {
    candidates.push(path.join(target, 'index.html'));
    candidates.push(target + '.html');
  }

  let found = null;
  for (const filePath of candidates) {
    try {
      const stat = fs.statSync(filePath);
      if (stat.isFile()) {
        found = filePath;
        break;
      }
    } catch {
      // try next candidate
    }
  }

  if (!found && (req.url === '/' || req.url === '')) {
    try {
      const entries = fs.readdirSync(rootDir);
      const firstHtml = entries.find((name) => /\.html?$/i.test(name));
      if (firstHtml) found = path.join(rootDir, firstHtml);
    } catch {
      // ignore
    }
  }

  if (!found) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const ext = path.extname(found).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(found).pipe(res);
});

server.listen(port, '0.0.0.0', () => {
  console.log('[static-server] Serving static workspace on http://localhost:' + port);
});
`.trim();

/**
 * Returns a single-line jsh-safe command that launches a zero-dependency Node
 * static file server on {@link STATIC_SERVER_DEFAULT_PORT} without creating files.
 */
export const getStaticServerCommand = (port = STATIC_SERVER_DEFAULT_PORT): string => {
  const script =
    port === STATIC_SERVER_DEFAULT_PORT
      ? NODE_STATIC_SERVER_SOURCE
      : NODE_STATIC_SERVER_SOURCE.replace('Number(process.env.PORT || 4173)', `Number(process.env.PORT || ${Math.trunc(port)})`);

  let encoded = '';
  if (typeof Buffer !== 'undefined') {
    encoded = Buffer.from(script, 'utf8').toString('base64');
  } else if (typeof btoa !== 'undefined') {
    const bytes = new TextEncoder().encode(script);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    encoded = btoa(bin);
  }
  return `node -e "eval(Buffer.from('${encoded}','base64').toString('utf8'))"`;
};

/**
 * Normalizes a relative asset reference (`./style.css`, `/style.css`, `assets/logo.png`)
 * to match stored `ProjectFile.path` entries.
 */
const normalizeAssetPath = (rawRef: string): string =>
  rawRef
    .split('?')[0]
    .split('#')[0]
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');

/**
 * Builds a sandboxed `srcDoc` representation of a static multi-file project
 * (used only when WebContainer is unavailable in the browser).
 */
export const buildInstrumentedStaticFallbackSrcDoc = (
  files: ProjectFile[],
  projectId: string,
  entryHtmlPath = 'index.html',
  externalLibraries: ExternalLibrary[] = [],
  extraHeadScripts = '',
): { srcDoc: string | null; sourceMap: VisualEditSourceMap | null } => {
  if (!files || files.length === 0) return { srcDoc: null, sourceMap: null };

  const byPath = new Map<string, ProjectFile>();
  for (const file of files) {
    byPath.set(normalizeAssetPath(file.path).toLowerCase(), file);
  }

  const entryFile =
    byPath.get(normalizeAssetPath(entryHtmlPath).toLowerCase()) ||
    files.find((f) => /\.html?$/i.test(f.path));

  const cssFiles = files.filter((f) => /\.css$/i.test(f.path));
  const jsFiles = files.filter((f) => /\.(m?js)$/i.test(f.path));

  const consoleBridgeScript = `<script>${buildConsoleBridgeScript(`static-${projectId || 'preview'}`)}</script>`;
  if (!entryFile) {
    const extTags = generateExternalLibraryTags(externalLibraries);
    const inlineCss = cssFiles.map((f) => f.content).join('\n');
    const inlineJs = jsFiles.map((f) => f.content).join('\n');
    const srcDoc = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
${PREVIEW_STORAGE_SHIM_SCRIPT}
${consoleBridgeScript}
${extraHeadScripts}
${PREVIEW_AUDIT_PROBE_SCRIPT}
${PREVIEW_DESIGN_LAB_PROBE_SCRIPT}
${PREVIEW_VISUAL_EDIT_PROBE_SCRIPT}
${extTags.headHtml}<style>${inlineCss}</style>
</head>
<body>
${extTags.bodyHtml}<script>${inlineJs.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>`;
    return { srcDoc, sourceMap: null };
  }

  const instrumented = instrumentHtmlForVisualEdit({
    projectId,
    entryHtmlPath: entryFile.path,
    html: entryFile.content ?? '',
    cssFiles,
  });

  let html = instrumented.instrumentedHtml;
  const trimmed = html.trim();

  // Inline local <link rel="stylesheet" href="..."> references
  html = html.replace(
    /<link\b([^>]*?)href=["']([^"']+)["']([^>]*)>/gi,
    (full, before, href) => {
      if (!/rel=["']?stylesheet["']?/i.test(full) || /^(https?:|data:|\/\/)/i.test(href)) {
        return full;
      }
      const match = byPath.get(normalizeAssetPath(href).toLowerCase());
      if (!match) return full;
      return `<style data-href="${before ? '' : ''}${normalizeAssetPath(href)}">\n${match.content}\n</style>`;
    },
  );

  // Inline local <script src="..."></script> references
  html = html.replace(
    /<script\b([^>]*?)src=["']([^"']+)["']([^>]*)>\s*<\/script>/gi,
    (full, before, src, after) => {
      if (/^(https?:|data:|\/\/)/i.test(src)) return full;
      const match = byPath.get(normalizeAssetPath(src).toLowerCase());
      if (!match) return full;
      const isModule = /\btype=["']module["']/i.test(`${before} ${after}`);
      const safeCode = match.content.replace(/<\/script/gi, '<\\/script');
      return `<script${isModule ? ' type="module"' : ''}>\n${safeCode}\n</script>`;
    },
  );

  // Inline local <img src="..."> references (supports data URLs, base64, and SVG)
  const imageMime = (filePath: string): string => {
    const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
    if (ext === 'png') return 'image/png';
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
    if (ext === 'gif') return 'image/gif';
    if (ext === 'webp') return 'image/webp';
    if (ext === 'svg') return 'image/svg+xml';
    return 'application/octet-stream';
  };
  html = html.replace(
    /<img\b([^>]*?)src=["']([^"']+)["']([^>]*)>/gi,
    (full, before, src, after) => {
      if (/^(https?:|data:|blob:|\/\/)/i.test(src)) return full;
      const match = byPath.get(normalizeAssetPath(src).toLowerCase());
      if (!match || !match.content) return full;
      let dataUri: string;
      if (match.content.startsWith('data:image/')) {
        dataUri = match.content;
      } else if (/\.svg$/i.test(match.path) && match.encoding !== 'base64') {
        dataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(match.content)}`;
      } else {
        dataUri = `data:${imageMime(match.path)};base64,${match.content.replace(/\s+/g, '')}`;
      }
      return `<img${before}src="${dataUri}"${after}>`;
    },
  );

  const hasHtmlShell = /^<!doctype\b/i.test(trimmed) || /<html\b/i.test(trimmed);
  const styleFile = byPath.get('style.css');
  const scriptFile = byPath.get('script.js');
  const extTags = generateExternalLibraryTags(externalLibraries, html);

  if (!hasHtmlShell) {
    const cssTag = styleFile?.content.trim() ? `<style>\n${styleFile.content}\n</style>` : '';
    const jsTag = scriptFile?.content.trim()
      ? `<script>\n${scriptFile.content.replace(/<\/script/gi, '<\\/script')}\n</script>`
      : '';
    return {
      srcDoc: `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
${PREVIEW_STORAGE_SHIM_SCRIPT}
${consoleBridgeScript}
${extraHeadScripts}
${PREVIEW_AUDIT_PROBE_SCRIPT}
${PREVIEW_DESIGN_LAB_PROBE_SCRIPT}
${PREVIEW_VISUAL_EDIT_PROBE_SCRIPT}
${extTags.headHtml}${cssTag}
</head>
<body>
${html}
${extTags.bodyHtml}${jsTag}
</body>
</html>`,
      sourceMap: instrumented.sourceMap,
    };
  }

  const probes = `${PREVIEW_STORAGE_SHIM_SCRIPT}\n${consoleBridgeScript}\n${extraHeadScripts}\n${PREVIEW_AUDIT_PROBE_SCRIPT}\n${PREVIEW_DESIGN_LAB_PROBE_SCRIPT}\n${PREVIEW_VISUAL_EDIT_PROBE_SCRIPT}`;
  let outputHtml = html;
  if (/<head\b[^>]*>/i.test(outputHtml)) {
    outputHtml = outputHtml.replace(/<head\b([^>]*)>/i, `<head$1>\n${probes}\n${extTags.headHtml}`);
  } else {
    outputHtml = `${probes}\n${extTags.headHtml}${outputHtml}`;
  }
  if (extTags.bodyHtml) {
    if (/<\/body\s*>/i.test(outputHtml)) {
      outputHtml = outputHtml.replace(/<\/body\s*>/i, `${extTags.bodyHtml}</body>`);
    } else {
      outputHtml = `${outputHtml}\n${extTags.bodyHtml}`;
    }
  }
  return {
    srcDoc: outputHtml,
    sourceMap: instrumented.sourceMap,
  };
};

export const buildStaticFallbackSrcDoc = (
  files: ProjectFile[],
  entryHtmlPath = 'index.html',
  externalLibraries: ExternalLibrary[] = [],
): string | null => {
  return buildInstrumentedStaticFallbackSrcDoc(files, 'static-preview', entryHtmlPath, externalLibraries).srcDoc;
};
