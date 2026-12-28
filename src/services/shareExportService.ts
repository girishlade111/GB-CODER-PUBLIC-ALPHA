// Code Sharing & Export Service

import { loadJSZip } from '../utils/chunkRecovery';

export interface ShareableCode {
  html: string;
  css: string;
  javascript: string;
  externalLibraries: string[];
  timestamp: number;
  version: string;
}

const SECRET_PATTERNS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'Google API key', pattern: /\bAIza[0-9A-Za-z\-_]{32,}\b/ },
  { label: 'API secret key', pattern: /\bsk-[0-9A-Za-z\-_]{20,}\b/ },
  { label: 'GitHub token', pattern: /\b(?:gh[pousr]_[0-9A-Za-z]{36,}|github_pat_[0-9A-Za-z_]{22,})\b/ },
  { label: 'AWS access key', pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'Slack token', pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { label: 'Private key block', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { label: 'Bearer token', pattern: /\bBearer\s+[A-Za-z0-9\-._~+/=]{24,}\b/ },
  { label: 'Authorization header', pattern: /\bAuthorization\s*[:=]\s*(?:(?:Basic|Bearer|Token)\s+)?['"]?[A-Za-z0-9._~+/=-]{12,}['"]?/i },
  { label: 'Cookie header', pattern: /\b(?:Set-)?Cookie\s*[:=]\s*[^\s;\r\n]{6,}/i },
  { label: 'API key header', pattern: /\b(?:x-goog-api-key|x-api-key|anthropic-api-key)\s*[:=]\s*['"]?[A-Za-z0-9._-]{8,}['"]?/i },
  { label: 'JWT token', pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/ },
  { label: 'Database connection credentials', pattern: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis):\/\/[^:\s/'"]+:[^@\s/'"]{4,}@/i },
  { label: 'Client secret or password', pattern: /\b(?:client_secret|db_password|auth_secret|api_secret|password)\s*[:=]\s*['"]?(?!example|changeme|placeholder|your[_-]?password|xxxx)[A-Za-z0-9!@#$%^&*._\-+/=]{8,}['"]?/i },
];

/**
 * Detects likely hardcoded credentials so share links never accidentally leak secrets.
 */
export function detectPotentialSecrets(text: string): string[] {
  if (!text) return [];
  const found: string[] = [];
  for (const entry of SECRET_PATTERNS) {
    if (entry.pattern.test(text)) {
      found.push(entry.label);
    }
  }
  return found;
}

export const COMPRESSED_SHARE_PREFIX = 'z1.';
export const MAX_ENCODED_SHARE_LENGTH = 32_000;
export const MAX_DECOMPRESSED_SHARE_BYTES = 512 * 1024; // 512 KB decompression bomb cap

/**
 * UTF-8 safe Base64 encoding (no compression).
 * Backward compatible with standard Base64 share URLs.
 */
export function encodeUtf8Base64(data: string): string {
  const bytes = new TextEncoder().encode(data);
  return bytesToBase64(bytes);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64ToBytes(encoded: string): Uint8Array {
  const normalized = encoded.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  if (!normalized || !/^[A-Za-z0-9+/=]+$/.test(normalized)) {
    throw new Error('Malformed Base64 share payload.');
  }
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/**
 * UTF-8 safe Base64 decoding supporting standard Base64 and Base64url inputs.
 */
export function decodeUtf8Base64(encoded: string): string {
  if (!encoded || encoded.length > MAX_ENCODED_SHARE_LENGTH) {
    throw new Error('Share payload is empty or exceeds maximum encoded size.');
  }
  const bytes = base64ToBytes(encoded);
  if (bytes.byteLength > MAX_DECOMPRESSED_SHARE_BYTES) {
    throw new Error('Share payload exceeds maximum decoded size.');
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export function isCompressionStreamSupported(): boolean {
  return (
    typeof globalThis !== 'undefined' &&
    typeof globalThis.CompressionStream === 'function' &&
    typeof globalThis.DecompressionStream === 'function'
  );
}

async function streamTransformWithCap(
  input: Uint8Array,
  stream: TransformStream<Uint8Array, Uint8Array>,
  maxOutputBytes: number,
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  const writePromise = (async () => {
    const ab = input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength) as ArrayBuffer;
    await writer.write(new Uint8Array(ab));
    await writer.close();
  })();

  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxOutputBytes) {
        await reader.cancel('Decompressed share payload exceeds safety limit.').catch(() => {});
        await writePromise.catch(() => {});
        throw new Error(`Share payload exceeds maximum size limit (${maxOutputBytes} bytes).`);
      }
      chunks.push(value);
    }
    await writePromise;
  } catch (err) {
    await reader.cancel().catch(() => {});
    await writePromise.catch(() => {});
    throw err;
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export type SharePayloadEncoding = 'deflate-raw-base64url' | 'base64url-utf8';

/**
 * Encodes a UTF-8 string using versioned browser-native deflate-raw compression
 * (`z1.<base64url>`) when supported and smaller than uncompressed Base64url.
 */
export async function encodeSharePayloadAsync(
  data: string,
): Promise<{ encoded: string; encoding: SharePayloadEncoding }> {
  const rawBytes = new TextEncoder().encode(data);
  const uncompressed = bytesToBase64Url(rawBytes);

  if (!isCompressionStreamSupported()) {
    return { encoded: uncompressed, encoding: 'base64url-utf8' };
  }

  try {
    const compressedBytes = await streamTransformWithCap(
      rawBytes,
      new CompressionStream('deflate-raw') as unknown as TransformStream<Uint8Array, Uint8Array>,
      MAX_DECOMPRESSED_SHARE_BYTES,
    );
    const compressed = `${COMPRESSED_SHARE_PREFIX}${bytesToBase64Url(compressedBytes)}`;
    if (compressed.length < uncompressed.length) {
      return { encoded: compressed, encoding: 'deflate-raw-base64url' };
    }
  } catch {
    // Fall back safely to uncompressed UTF-8 Base64url
  }

  return { encoded: uncompressed, encoding: 'base64url-utf8' };
}

/**
 * Decodes either a versioned compressed (`z1.<base64url>`) share payload or a
 * legacy uncompressed UTF-8 Base64/Base64url share payload with strict size caps.
 */
export async function decodeSharePayloadAsync(encoded: string): Promise<string> {
  if (typeof encoded !== 'string' || !encoded || encoded.length > MAX_ENCODED_SHARE_LENGTH) {
    throw new Error('Share payload is empty or exceeds maximum encoded size.');
  }

  if (encoded.startsWith(COMPRESSED_SHARE_PREFIX)) {
    if (!isCompressionStreamSupported()) {
      throw new Error('This browser cannot open compressed share links (DecompressionStream unavailable).');
    }
    const body = encoded.slice(COMPRESSED_SHARE_PREFIX.length);
    const compressedBytes = base64ToBytes(body);
    const decompressedBytes = await streamTransformWithCap(
      compressedBytes,
      new DecompressionStream('deflate-raw') as unknown as TransformStream<Uint8Array, Uint8Array>,
      MAX_DECOMPRESSED_SHARE_BYTES,
    );
    return new TextDecoder('utf-8', { fatal: true }).decode(decompressedBytes);
  }

  return decodeUtf8Base64(encoded);
}

function escapeHtmlTitle(value: string): string {
  return String(value || 'GB Coder Project')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sanitizeArchiveName(name: string): string {
  const clean = String(name || 'gb-coder-project')
    .replace(/[\\/:*?"<>|\0]+/g, '-')
    .replace(/\.\.+/g, '-')
    .trim();
  return clean || 'gb-coder-project';
}

export function validateShareableTriple(raw: unknown): ShareableCode | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  const html = obj.html === undefined ? '' : obj.html;
  const css = obj.css === undefined ? '' : obj.css;
  const javascript = obj.javascript === undefined ? '' : obj.javascript;

  if (typeof html !== 'string' || typeof css !== 'string' || typeof javascript !== 'string') {
    return null;
  }
  if (!html.trim() && !css.trim() && !javascript.trim()) {
    return null;
  }

  const externalLibraries = Array.isArray(obj.externalLibraries)
    ? obj.externalLibraries.filter((item): item is string => typeof item === 'string')
    : [];

  return {
    html,
    css,
    javascript,
    externalLibraries,
    timestamp: typeof obj.timestamp === 'number' && Number.isFinite(obj.timestamp) ? obj.timestamp : 0,
    version: typeof obj.version === 'string' ? obj.version : '1.0.0',
  };
}

export class ShareExportService {
  private static instance: ShareExportService;
  private readonly VERSION = '1.0.0';

  private constructor() {}

  public static getInstance(): ShareExportService {
    if (!ShareExportService.instance) {
      ShareExportService.instance = new ShareExportService();
    }
    return ShareExportService.instance;
  }

  /**
   * Generate a shareable URL using UTF-8 Base64 encoding (uncompressed).
   * Supports HTML-only, CSS-only, JS-only, and mixed projects.
   * Refuses empty projects and payloads containing detected credentials.
   */
  public generateShareableUrl(code: ShareableCode, explicitBaseUrl?: string): string {
    const validated = validateShareableTriple(code);
    if (!validated) {
      throw new Error('Cannot share an empty or invalid project.');
    }

    const secrets = detectPotentialSecrets(`${validated.html}\n${validated.css}\n${validated.javascript}`);
    if (secrets.length > 0) {
      throw new Error(`Share blocked: detected potential secret (${secrets.join(', ')}). Remove credentials before sharing.`);
    }

    const shareData: ShareableCode = {
      ...validated,
      timestamp: Date.now(),
      version: this.VERSION,
    };

    const jsonString = JSON.stringify(shareData);
    const encoded = encodeUtf8Base64(jsonString);

    const baseUrl =
      explicitBaseUrl ??
      (typeof window !== 'undefined' ? window.location.origin + window.location.pathname : '');
    return `${baseUrl}?code=${encodeURIComponent(encoded)}`;
  }

  /**
   * Load code from a UTF-8 Base64 (or Base64url) `?code=` parameter.
   * Accepts HTML-only, CSS-only, JS-only, and mixed projects; rejects malformed or empty payloads.
   */
  public loadFromUrl(codeParam: string): ShareableCode | null {
    try {
      if (!codeParam || typeof codeParam !== 'string') return null;
      const decoded = decodeUtf8Base64(codeParam);
      const parsed: unknown = JSON.parse(decoded);
      return validateShareableTriple(parsed);
    } catch {
      return null;
    }
  }

  /**
   * Export code as ZIP file
   */
  public async exportAsZip(
    html: string,
    css: string,
    javascript: string,
    projectName: string = 'gb-coder-project'
  ): Promise<Blob> {
    const { default: JSZip } = await loadJSZip();
    const zip = new JSZip();
    const safeName = sanitizeArchiveName(projectName);

    const projectFolder = zip.folder(safeName);
    if (!projectFolder) {
      throw new Error('Failed to create project folder');
    }

    projectFolder.file('index.html', this.generateCompleteHTML(html, css, javascript, safeName));
    projectFolder.file('style.css', css);
    projectFolder.file('script.js', javascript);
    projectFolder.file('README.md', this.generateReadme(safeName));

    return await zip.generateAsync({ type: 'blob' });
  }

  /**
   * Export code as single HTML file
   */
  public exportAsSingleHTML(
    html: string,
    css: string,
    javascript: string,
    title: string = 'GB Coder Project'
  ): string {
    return this.generateCompleteHTML(html, css, javascript, title);
  }

  /**
   * Download file
   */
  public downloadFile(content: Blob | string, filename: string): void {
    const blob = content instanceof Blob ? content : new Blob([content], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  /**
   * Copy code to clipboard
   */
  public async copyToClipboard(text: string): Promise<boolean> {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }

      const textArea = document.createElement('textarea');
      textArea.value = text;
      textArea.style.position = 'fixed';
      textArea.style.left = '-999999px';
      textArea.style.top = '-999999px';
      document.body.appendChild(textArea);
      textArea.focus();
      textArea.select();

      try {
        return document.execCommand('copy');
      } catch (err) {
        console.error('Fallback copy failed:', err);
        return false;
      } finally {
        document.body.removeChild(textArea);
      }
    } catch (error) {
      console.error('Copy to clipboard failed:', error);
      return false;
    }
  }

  /**
   * Export to CodePen
   */
  public exportToCodePen(
    html: string,
    css: string,
    javascript: string,
    title: string = 'GB Coder Project'
  ): void {
    const data = {
      html,
      css,
      js: javascript,
      title,
    };

    const form = document.createElement('form');
    form.action = 'https://codepen.io/pen/define';
    form.method = 'POST';
    form.target = '_blank';

    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = 'data';
    input.value = JSON.stringify(data);

    form.appendChild(input);
    document.body.appendChild(form);
    form.submit();
    document.body.removeChild(form);
  }

  /**
   * Export to JSFiddle
   */
  public exportToJSFiddle(
    html: string,
    css: string,
    javascript: string,
    title: string = 'GB Coder Project'
  ): void {
    const form = document.createElement('form');
    form.action = 'https://jsfiddle.net/api/post/library/pure/';
    form.method = 'POST';
    form.target = '_blank';

    const fields = [
      { name: 'html', value: html },
      { name: 'css', value: css },
      { name: 'js', value: javascript },
      { name: 'title', value: title },
    ];

    fields.forEach((field) => {
      const input = document.createElement('input');
      input.type = 'hidden';
      input.name = field.name;
      input.value = field.value;
      form.appendChild(input);
    });

    document.body.appendChild(form);
    form.submit();
    document.body.removeChild(form);
  }

  private generateCompleteHTML(
    html: string,
    css: string,
    javascript: string,
    title: string = 'GB Coder Project'
  ): string {
    const safeJs = javascript.replace(/<\/script/gi, '<\\/script');
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtmlTitle(title)}</title>
  <style>
${css}
  </style>
</head>
<body>
${html}

  <script>
${safeJs}
  </` + `script>
</body>
</html>`;
  }

  private generateReadme(projectName: string): string {
    return `# ${projectName}

Generated with [GB Coder](https://gb-coder.vercel.app)

## Project Structure

\`\`\`
${projectName}/
|-- index.html    # Main HTML file
|-- style.css     # Stylesheet
|-- script.js     # JavaScript code
\`\`\`

## How to Use

1. Open \`index.html\` in your web browser
2. Edit the files as needed
3. Refresh the browser to see changes

---
Generated on: ${new Date().toLocaleDateString()}
`;
  }

  public getCodeStats(html: string, css: string, javascript: string) {
    return {
      htmlLines: html.split('\n').length,
      cssLines: css.split('\n').length,
      jsLines: javascript.split('\n').length,
      htmlChars: html.length,
      cssChars: css.length,
      jsChars: javascript.length,
      totalLines: html.split('\n').length + css.split('\n').length + javascript.split('\n').length,
      totalChars: html.length + css.length + javascript.length,
    };
  }
}

export const shareExportService = ShareExportService.getInstance();

export const generatePreviewShareURL = async (
  html: string,
  css: string,
  javascript: string
): Promise<{ url: string; id: string }> => {
  const secrets = detectPotentialSecrets(`${html}\n${css}\n${javascript}`);
  if (secrets.length > 0) {
    throw new Error(`SECRET_DETECTED:${secrets.join(', ')}`);
  }

  const response = await fetch('/api/share', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ html, css, javascript }),
  });

  if (response.ok) {
    const data = await response.json();
    return {
      url: data.url,
      id: data.id,
    };
  }

  if (response.status === 429) {
    throw new Error('TOO_MANY_SHARES');
  }

  if (response.status === 400) {
    throw new Error('EMPTY_PROJECT');
  }

  if (response.status === 503) {
    throw new Error('SHARE_NOT_CONFIGURED');
  }

  throw new Error('SHARE_FAILED');
};

export const fetchPreviewByID = async (
  shortId: string
): Promise<{ html: string; css: string; javascript: string; createdAt?: number }> => {
  const response = await fetch(`/api/preview?id=${encodeURIComponent(shortId)}`);

  if (response.ok) {
    const data = await response.json();
    return {
      html: typeof data.html === 'string' ? data.html : '',
      css: typeof data.css === 'string' ? data.css : '',
      javascript: typeof data.javascript === 'string' ? data.javascript : '',
      createdAt: data.createdAt,
    };
  }

  if (response.status === 404) {
    throw new Error('PREVIEW_NOT_FOUND');
  }

  throw new Error('PREVIEW_LOAD_FAILED');
};

export const decodePreviewURL = (
  encodedString: string
): { html: string; css: string; javascript: string } => {
  try {
    const decodedString = decodeUtf8Base64(encodedString);
    const decoded = validateShareableTriple(JSON.parse(decodedString));
    if (!decoded) return { html: '', css: '', javascript: '' };
    return {
      html: decoded.html,
      css: decoded.css,
      javascript: decoded.javascript,
    };
  } catch {
    return { html: '', css: '', javascript: '' };
  }
};
