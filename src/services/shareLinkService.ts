/**
 * Client-side share links.
 *
 * Uses the URL hash (never sent to the server) encoded with UTF-8 Base64url
 * (no compression). Supports HTML-only, CSS-only, JS-only, and mixed plain
 * projects, blocks detected secrets, and remains backward compatible with
 * legacy `?code=` UTF-8 Base64 URLs.
 */

import { MultiFileProject, ProjectType, createPlainProject, projectToTriple } from '../types/files';
import {
  type SharePayloadEncoding,
  decodeSharePayloadAsync,
  decodeUtf8Base64,
  detectPotentialSecrets,
  encodeSharePayloadAsync,
  encodeUtf8Base64,
  validateShareableTriple,
} from './shareExportService';

/** Hash key holding an encoded project. */
const HASH_KEY = 'project';

/**
 * Practical ceiling for a shareable URL. Chat apps and mail clients routinely
 * truncate beyond ~8k, which silently corrupts links.
 */
export const MAX_SHARE_URL_LENGTH = 8000;

export interface SharePayload {
  v: 1;
  t: ProjectType;
  /** Plain projects: the three panels. */
  h?: string;
  c?: string;
  j?: string;
}

const toBase64Url = (text: string): string =>
  encodeUtf8Base64(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const fromBase64Url = (encoded: string): string => decodeUtf8Base64(encoded);

export type ShareLinkResult =
  | { ok: true; url: string; length: number; encoding: SharePayloadEncoding }
  | { ok: false; reason: 'empty' | 'multi-file' | 'too-large' | 'secret-detected'; message: string };

export const MULTI_FILE_SHARE_MESSAGE =
  'Share URL requires project storage. Export as ZIP or use Sandbox mode for live sharing.';

function parseSharePayloadJson(jsonText: string): MultiFileProject | null {
  const parsed = JSON.parse(jsonText) as Partial<SharePayload>;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  if (parsed.v !== 1 || parsed.t !== 'plain') return null;

  const h = parsed.h === undefined ? '' : parsed.h;
  const c = parsed.c === undefined ? '' : parsed.c;
  const j = parsed.j === undefined ? '' : parsed.j;
  if (typeof h !== 'string' || typeof c !== 'string' || typeof j !== 'string') return null;
  if (!h.trim() && !c.trim() && !j.trim()) return null;

  return createPlainProject(h, c, j);
}

/**
 * Builds a self-contained share URL using versioned deflate-raw compression when
 * supported and beneficial, falling back to UTF-8 Base64url encoding.
 */
export const buildShareLinkAsync = async (
  project: MultiFileProject,
  baseUrl: string = typeof window !== 'undefined'
    ? `${window.location.origin}${window.location.pathname}`
    : '',
): Promise<ShareLinkResult> => {
  if (project.projectType !== 'plain') {
    return { ok: false, reason: 'multi-file', message: MULTI_FILE_SHARE_MESSAGE };
  }

  const { html, css, javascript } = projectToTriple(project);

  if (!html.trim() && !css.trim() && !javascript.trim()) {
    return {
      ok: false,
      reason: 'empty',
      message: 'Nothing to share yet: write some code first.',
    };
  }

  const secrets = detectPotentialSecrets(`${html}\n${css}\n${javascript}`);
  if (secrets.length > 0) {
    return {
      ok: false,
      reason: 'secret-detected',
      message: `Share link blocked: detected potential secret (${secrets.join(', ')}). Remove credentials before sharing.`,
    };
  }

  const payload: SharePayload = { v: 1, t: 'plain', h: html, c: css, j: javascript };
  const { encoded, encoding } = await encodeSharePayloadAsync(JSON.stringify(payload));
  const url = `${baseUrl}#${HASH_KEY}=${encoded}`;

  if (url.length > MAX_SHARE_URL_LENGTH) {
    return {
      ok: false,
      reason: 'too-large',
      message:
        'This project is too large for a shareable URL even after compression. Use Export as ZIP or Standalone HTML instead.',
    };
  }

  return { ok: true, url, length: url.length, encoding };
};

/**
 * Synchronous uncompressed share-link builder (kept for backward compatibility).
 */
export const buildShareLink = (
  project: MultiFileProject,
  baseUrl: string = typeof window !== 'undefined'
    ? `${window.location.origin}${window.location.pathname}`
    : '',
): ShareLinkResult => {
  if (project.projectType !== 'plain') {
    return { ok: false, reason: 'multi-file', message: MULTI_FILE_SHARE_MESSAGE };
  }

  const { html, css, javascript } = projectToTriple(project);

  if (!html.trim() && !css.trim() && !javascript.trim()) {
    return {
      ok: false,
      reason: 'empty',
      message: 'Nothing to share yet: write some code first.',
    };
  }

  const secrets = detectPotentialSecrets(`${html}\n${css}\n${javascript}`);
  if (secrets.length > 0) {
    return {
      ok: false,
      reason: 'secret-detected',
      message: `Share link blocked: detected potential secret (${secrets.join(', ')}). Remove credentials before sharing.`,
    };
  }

  const payload: SharePayload = { v: 1, t: 'plain', h: html, c: css, j: javascript };
  const url = `${baseUrl}#${HASH_KEY}=${toBase64Url(JSON.stringify(payload))}`;

  if (url.length > MAX_SHARE_URL_LENGTH) {
    return {
      ok: false,
      reason: 'too-large',
      message:
        'This project is too large for an uncompressed Base64 share link. Export as ZIP, or use "Share Live Preview" when hosted storage is configured.',
    };
  }

  return { ok: true, url, length: url.length, encoding: 'base64url-utf8' };
};

/** Reads an uncompressed encoded project synchronously out of a URL hash (`#project=...`). */
export const readShareLink = (
  hash: string = typeof window !== 'undefined' ? window.location.hash : '',
): MultiFileProject | null => {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return null;

  const params = new URLSearchParams(raw);
  const encoded = params.get(HASH_KEY);
  if (!encoded || encoded.startsWith('z1.')) return null;

  try {
    return parseSharePayloadJson(fromBase64Url(encoded));
  } catch {
    return null;
  }
};

/** Reads either a compressed (`z1.`) or legacy uncompressed project out of a URL hash. */
export const readShareLinkAsync = async (
  hash: string = typeof window !== 'undefined' ? window.location.hash : '',
): Promise<MultiFileProject | null> => {
  const raw = hash.startsWith('#') ? hash.slice(1) : hash;
  if (!raw) return null;

  const params = new URLSearchParams(raw);
  const encoded = params.get(HASH_KEY);
  if (!encoded) return null;

  try {
    const jsonText = await decodeSharePayloadAsync(encoded);
    return parseSharePayloadJson(jsonText);
  } catch {
    return null;
  }
};

/** Reads a legacy `?code=` UTF-8 Base64 share payload for backward compatibility. */
export const readLegacyShareCode = (codeParam: string): MultiFileProject | null => {
  try {
    if (!codeParam || codeParam.startsWith('z1.')) return null;
    const parsed = validateShareableTriple(JSON.parse(decodeUtf8Base64(codeParam)));
    if (!parsed) return null;
    return createPlainProject(parsed.html, parsed.css, parsed.javascript);
  } catch {
    return null;
  }
};

/** Reads either a compressed or legacy `?code=` share payload asynchronously. */
export const readLegacyShareCodeAsync = async (
  codeParam: string,
): Promise<MultiFileProject | null> => {
  try {
    if (!codeParam) return null;
    const decoded = await decodeSharePayloadAsync(codeParam);
    const parsed = validateShareableTriple(JSON.parse(decoded));
    if (!parsed) return null;
    return createPlainProject(parsed.html, parsed.css, parsed.javascript);
  } catch {
    return null;
  }
};

/** Removes the share payload from the address bar without reloading. */
export const clearShareHash = (): void => {
  if (typeof window === 'undefined') return;
  const { origin, pathname, search } = window.location;
  window.history.replaceState(null, '', `${origin}${pathname}${search}`);
};

interface ExternalTarget {
  html: string;
  css: string;
  javascript: string;
  title: string;
}

const assertNoSecretsForExternalExport = (target: ExternalTarget): string[] =>
  detectPotentialSecrets(`${target.html}\n${target.css}\n${target.javascript}`);

export const prepareExternalExport = (
  project: MultiFileProject,
  title = 'GB Coder Project',
): { ok: true; payload: ExternalTarget } | { ok: false; message: string } => {
  const { html, css, javascript } = projectToTriple(project);

  if (project.projectType !== 'plain') {
    return {
      ok: false,
      message:
        `CodePen and JSFiddle accept a single HTML/CSS/JS triple, so a ${
          project.projectType === 'react' ? 'React' : 'Vue'
        } project cannot be sent directly. Export as ZIP instead, or switch to a plain project.`,
    };
  }

  if (!html.trim() && !css.trim() && !javascript.trim()) {
    return { ok: false, message: 'Nothing to export yet: write some code first.' };
  }

  const secrets = assertNoSecretsForExternalExport({ html, css, javascript, title });
  if (secrets.length > 0) {
    return {
      ok: false,
      message: `External export blocked: detected potential secret (${secrets.join(', ')}). Remove credentials before exporting.`,
    };
  }

  return { ok: true, payload: { html, css, javascript, title } };
};

const postToNewTab = (action: string, fields: Record<string, string>): void => {
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = action;
  form.target = '_blank';
  form.style.display = 'none';

  for (const [name, value] of Object.entries(fields)) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.appendChild(input);
  }

  document.body.appendChild(form);
  form.submit();
  document.body.removeChild(form);
};

export const openInCodePen = (payload: ExternalTarget): void => {
  const secrets = assertNoSecretsForExternalExport(payload);
  if (secrets.length > 0) {
    throw new Error(
      `External export blocked: detected potential secret (${secrets.join(', ')}). Remove credentials before exporting.`,
    );
  }
  postToNewTab('https://codepen.io/pen/define', {
    data: JSON.stringify({
      title: payload.title,
      html: payload.html,
      css: payload.css,
      js: payload.javascript,
      editors: '111',
    }),
  });
};

export const openInJsFiddle = (payload: ExternalTarget): void => {
  const secrets = assertNoSecretsForExternalExport(payload);
  if (secrets.length > 0) {
    throw new Error(
      `External export blocked: detected potential secret (${secrets.join(', ')}). Remove credentials before exporting.`,
    );
  }
  postToNewTab('https://jsfiddle.net/api/post/library/pure/', {
    title: payload.title,
    html: payload.html,
    css: payload.css,
    js: payload.javascript,
    wrap: 'l',
  });
};
