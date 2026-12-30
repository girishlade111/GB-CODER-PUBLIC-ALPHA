/**
 * WebContainer service — in-browser Node.js runtime powered by WebAssembly.
 *
 * Provides StackBlitz-level execution inside the browser without requiring
 * external cloud servers or paid sandbox quotas. Spawns real interactive PTY
 * shells ('jsh'), executes npm/node/vite, and automatically bridges dev servers
 * to the preview pane via the 'server-ready' event.
 */

import { WebContainer, FileSystemTree, WebContainerProcess, SpawnOptions } from '@webcontainer/api';
import { ProjectFile, ProjectType } from '../../types/files';
import { webcontainerPerf } from './webcontainerPerf';
import { StartupDiagnostics } from './startupDiagnostics';
import { StartupOutputParser } from './startupOutput';
import { FileSyncCoordinator, type FlushResult } from './fileSyncCoordinator';
import { webcontainerWatcher } from './webcontainerWatcher';
import { devServerManager } from './devServerManager';
import { terminalSessionManager, type TerminalSessionSummary, type TerminalSession } from './terminalSessionManager';
import {
  detectProjectCommands,
  getPackageManagerInstallArgs,
  type ProjectCommandInfo,
} from './projectCommandDetection';
import { normalizeOrigin } from './previewProvenance';
import { runtimeTrustRegistry } from './runtimeTrust';
import { redactRuntimeSecrets, sanitizeRuntimeEnv } from '../runtime/executionPolicy';
import { verifyInstalledDependencyScope } from '../runtime/installedDependencyVerification';
import { dependencySyncCoordinator } from '../runtime/dependencySyncCoordinator';
export { detectProjectCommands, type ProjectCommandInfo };
export { FileSyncCoordinator, type FlushResult };

export function sanitizeRuntimeErrorMessage(text: string): string {
  if (!text) return '';
  return redactRuntimeSecrets(text)
    .replace(/(?:password|token|secret)\s*[:=]\s*['"][^'"]+['"]/gi, 'secret: "[REDACTED]"');
}

export type WebContainerWriteErrorCode =
  | 'RUNTIME_UNAVAILABLE'
  | 'WRONG_PROJECT'
  | 'INVALID_PATH'
  | 'FILESYSTEM_WRITE_FAILED'
  | 'PERSISTENCE_FAILED'
  | 'STALE_REVISION'
  | 'RECOVERY_REQUIRED';

export class WebContainerWriteError extends Error {
  public readonly code: WebContainerWriteErrorCode;
  public readonly path: string;
  public readonly projectId?: string;

  constructor(
    code: WebContainerWriteErrorCode,
    message: string,
    path: string,
    projectId?: string,
    cause?: unknown,
  ) {
    super(message);
    this.name = 'WebContainerWriteError';
    this.code = code;
    this.path = path;
    this.projectId = projectId;
    if (cause !== undefined) {
      Object.defineProperty(this, 'cause', {
        value: cause,
        enumerable: false,
        configurable: true,
        writable: true,
      });
    }
  }
}

/**
 * Optimized npm configuration for WebContainer:
 * - legacy-peer-deps: avoids ERESOLVE halts on modern packages
 * - audit=false: prevents slow remote security audit HTTP POST after install (saves 4-8s)
 * - fund=false: skips funding calculations
 * - prefer-offline=true: reuses cached packages without slow remote metadata queries
 * - progress=false: disables terminal ASCII progress bars, reducing browser PTY rendering load
 * - update-notifier=false: skips checking for npm updates
 */
export const OPTIMIZED_NPMRC = [
  'legacy-peer-deps=true',
  'audit=false',
  'fund=false',
  'prefer-offline=true',
  'progress=false',
  'update-notifier=false',
  'cache=/tmp/.npm-cache',
  '',
].join('\n');

export interface PackageProcessEvent {
  phase: 'start' | 'complete';
  operationId: string;
  projectId: string;
  cwd: string;
  command: string;
  exitCode?: number;
}
const packageProcessListeners = new Set<(event: PackageProcessEvent) => void>();
let packageOperationSequence = 0;

/**
 * Computes a deterministic dependency fingerprint from project manifest and lockfiles.
 * Used to avoid redundant `npm install` cycles when opening or restarting the same project.
 */
function canonicalizeJson(content: string): string {
  try {
    const parsed = JSON.parse(content);
    const sortKeys = (val: unknown): unknown => {
      if (val === null || typeof val !== 'object') return val;
      if (Array.isArray(val)) return val.map(sortKeys);
      const sortedObj: Record<string, unknown> = {};
      for (const k of Object.keys(val as Record<string, unknown>).sort()) {
        sortedObj[k] = sortKeys((val as Record<string, unknown>)[k]);
      }
      return sortedObj;
    };
    return JSON.stringify(sortKeys(parsed));
  } catch {
    return content;
  }
}

export function computeDependencyFingerprint(
  files: ProjectFile[],
  extraDependencies?: Record<string, string>,
  projectType?: ProjectType,
): string {
  // Full, order-stable inputs with canonicalized JSON keys for package manifests.
  const relevant = files
    .filter(f => ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', '.npmrc'].includes(f.path.replace(/^\/+/, '')))
    .map(f => {
      const clean = f.path.replace(/^\/+/, '');
      const content = f.content || '';
      return [clean, clean.endsWith('.json') ? canonicalizeJson(content) : content];
    })
    .sort((a, b) => a[0].localeCompare(b[0]));
  const extra = Object.entries(extraDependencies || {}).sort(([a], [b]) => a.localeCompare(b));
  const input = JSON.stringify([relevant, extra, projectType || '']);
  let first = 5381;
  let second = 2166136261;
  for (let i = 0; i < input.length; i++) {
    first = ((first << 5) + first) ^ input.charCodeAt(i);
    second = Math.imul(second ^ input.charCodeAt(i), 16777619);
  }
  return (first >>> 0).toString(16) + '-' + (second >>> 0).toString(16) + '-' + input.length;
}

export type AuthoritativeLifecycleState =
  | 'idle'
  | 'initializing'
  | 'mounting'
  | 'installing'
  | 'starting'
  | 'ready'
  | 'stopping'
  | 'stopped'
  | 'failed'
  | 'unsupported';

export type WebContainerStatus =
  | 'unsupported'
  | 'idle'
  | 'booting'
  | 'ready'
  | 'running'
  | 'switching-project'
  | 'stopping'
  | 'stopped'
  | 'error'
  | 'recovering';

export type RuntimeErrorCategory =
  | 'process_failure'
  | 'project_init_failure'
  | 'runtime_instance_failure'
  | 'environment_incompatibility'
  | 'unrecoverable_session_failure';

export type ProjectStartupStage =
  | 'idle'
  | 'booting'
  | 'mounting_files'
  | 'runtime_ready'
  | 'installing'
  | 'starting_server'
  | 'ready'
  | 'error';

export type PreviewStatus = 'idle' | 'loading' | 'ready' | 'error';

export type RuntimeErrorCode =
  | 'boot_timeout'
  | 'unsupported_browser'
  | 'missing_isolation'
  | 'network_error'
  | 'single_instance_conflict'
  | 'boot_failed';

export interface WebContainerRuntimeError {
  phase: 'boot' | 'mount' | 'install' | 'server' | 'preview' | 'general';
  message: string;
  code?: RuntimeErrorCode;
  category?: RuntimeErrorCategory;
  details?: string;
  requiresReloadHint?: boolean;
  timestamp: number;
  recoverable: boolean;
  retryAction?: 'retry_install' | 'restart_server' | 'reload_preview' | 'reboot_container';
}

export interface WebContainerBootDiagnostics {
  status: WebContainerStatus;
  lifecycleState: AuthoritativeLifecycleState;
  startupStage: ProjectStartupStage;
  crossOriginIsolated: boolean;
  hasSharedArrayBuffer: boolean;
  isSecureContext: boolean;
  serviceWorkerControlled: boolean;
  bootCallCount: number;
  hasActiveInstance: boolean;
  hasPendingRawBoot: boolean;
  bootTimedOutPending: boolean;
  lastBootDurationMs: number | null;
  sessionEpoch: number;
  runtimeGeneration: number;
  errorCode: RuntimeErrorCode | null;
  errorPhase: WebContainerRuntimeError['phase'] | null;
  sanitizedError: string | null;
}

function classifyBootError(err: unknown): {
  code: RuntimeErrorCode;
  category: RuntimeErrorCategory;
  recoverable: boolean;
  requiresReloadHint: boolean;
  hint: string;
  details: string;
} {
  const raw = err instanceof Error ? err.message : String(err);
  const sanitized = sanitizeRuntimeErrorMessage(raw);
  const lower = sanitized.toLowerCase();

  if (typeof window !== 'undefined' && !window.crossOriginIsolated) {
    return {
      code: 'missing_isolation',
      category: 'environment_incompatibility',
      recoverable: false,
      requiresReloadHint: false,
      hint: 'Cross-Origin Isolation (COOP/COEP) is missing. Reload over a properly isolated server.',
      details: sanitized,
    };
  }
  if (typeof SharedArrayBuffer === 'undefined') {
    return {
      code: 'unsupported_browser',
      category: 'environment_incompatibility',
      recoverable: false,
      requiresReloadHint: false,
      hint: 'This browser does not expose SharedArrayBuffer required for WebContainer.',
      details: sanitized,
    };
  }
  if (lower.includes('timed out after')) {
    return {
      code: 'boot_timeout',
      category: 'runtime_instance_failure',
      recoverable: true,
      requiresReloadHint: true,
      hint: 'WebContainer did not finish booting within 90 seconds. Its internal SDK boot cannot be force-cancelled. Retry to keep waiting on the active boot, or reload the page after saving work.',
      details: sanitized,
    };
  }
  if (lower.includes('only a single webcontainer instance can be booted')) {
    return {
      code: 'single_instance_conflict',
      category: 'runtime_instance_failure',
      recoverable: true,
      requiresReloadHint: true,
      hint: 'Another WebContainer instance or prior hung boot still holds the browser singleton lock. Reload the page to reset cleanly.',
      details: sanitized,
    };
  }
  if (
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('offline') ||
    lower.includes('err_internet') ||
    lower.includes('err_name_not_resolved') ||
    lower.includes('stackblitz') ||
    lower.includes('webcontainer-api')
  ) {
    return {
      code: 'network_error',
      category: 'environment_incompatibility',
      recoverable: true,
      requiresReloadHint: false,
      hint: 'A network or resource error interrupted WebContainer initialization. Check connectivity or extensions blocking stackblitz/webcontainer-api requests, then retry.',
      details: sanitized,
    };
  }
  return {
    code: 'boot_failed',
    category: 'runtime_instance_failure',
    recoverable: true,
    requiresReloadHint: false,
    hint: 'WebContainer failed to initialize. Inspect diagnostics and retry.',
    details: sanitized,
  };
}

export interface StartupOwner {
  projectId: string | null;
  epoch: number;
  generation: number;
  instance: WebContainer | null;
}

export interface WebContainerServerInfo {
  port: number;
  url: string;
  projectId?: string | null;
  sessionEpoch?: number;
}

export interface WebContainerState {
  status: WebContainerStatus;
  lifecycleState: AuthoritativeLifecycleState;
  isSupported: boolean;
  serverUrl: string | null;
  serverPort: number | null;
  activeServers: WebContainerServerInfo[];
  error: string | null;
  startupStage: ProjectStartupStage;
  previewStatus: PreviewStatus;
  runtimeError: WebContainerRuntimeError | null;
  sessionEpoch: number;
  activeProjectId: string | null;
}

export const BINARY_FILE_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'tiff', 'avif',
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  'pdf', 'zip', 'tar', 'gz', '7z', 'rar',
  'wasm', 'bin', 'exe', 'dll', 'so', 'dylib',
  'mp3', 'wav', 'ogg', 'mp4', 'webm', 'mov', 'avi',
]);

export function isBinaryFilePath(path: string): boolean {
  if (!path) return false;
  const clean = path.replace(/\\/g, '/').split('/').pop() || '';
  const dot = clean.lastIndexOf('.');
  if (dot === -1) return false;
  const ext = clean.slice(dot + 1).toLowerCase();
  return BINARY_FILE_EXTENSIONS.has(ext);
}

export function decodeBinaryContent(
  content: string | Uint8Array,
  path?: string,
  encoding?: string,
): string | Uint8Array {
  if (content instanceof Uint8Array) return content;
  if (typeof content !== 'string') return '';

  if (encoding === 'utf-8') {
    return content;
  }

  if (encoding === 'base64' || (content.startsWith('data:') && content.includes(';base64,'))) {
    try {
      const b64 = content.startsWith('data:') ? content.split(';base64,')[1] : content.replace(/[\r\n\s]/g, '');
      const normalized = b64.replace(/-/g, '+').replace(/_/g, '/');
      const padLen = (4 - (normalized.length % 4)) % 4;
      const padded = normalized + '='.repeat(padLen);
      const binaryString = atob(padded);
      const len = binaryString.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      return bytes;
    } catch {
      return content;
    }
  }

  if (path && isBinaryFilePath(path)) {
    try {
      if (/^[A-Za-z0-9+/= \r\n_-]+$/.test(content) && content.length >= 4) {
        const cleaned = content.replace(/[\r\n\s]/g, '');
        const normalized = cleaned.replace(/-/g, '+').replace(/_/g, '/');
        const padLen = (4 - (normalized.length % 4)) % 4;
        const padded = normalized + '='.repeat(padLen);
        const binaryString = atob(padded);
        const len = binaryString.length;
        const bytes = new Uint8Array(len);
        for (let i = 0; i < len; i++) {
          bytes[i] = binaryString.charCodeAt(i);
        }
        return bytes;
      }
    } catch {
      // Fall through to raw content
    }
  }

  return content;
}

/** Converts a flat array of ProjectFile objects into a nested WebContainer FileSystemTree */
export function filesToFileSystemTree(
  files: ProjectFile[],
  extraDependencies?: Record<string, string>,
  projectType?: ProjectType,
): FileSystemTree {
  const root: FileSystemTree = {};
  let hasRootPackageJson = false;
  let hasNestedPackageJson = false;

  for (const file of files) {
    if (!file.path) continue;
    const cleanPath = file.path.replace(/\\/g, '/').replace(/^\/+/, '');
    const lower = cleanPath.toLowerCase();
    if (lower === 'package.json') {
      hasRootPackageJson = true;
    } else if (lower.endsWith('/package.json')) {
      hasNestedPackageJson = true;
    }
    const segments = cleanPath.split('/').filter(Boolean);
    if (segments.length === 0) continue;

    let current = root;

    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      const isFile = i === segments.length - 1;

      if (isFile) {
        const rawContent = file.content ?? '';
        const isBin = file.encoding === 'base64' || (isBinaryFilePath(cleanPath) && file.encoding !== 'utf-8');
        const fileContents = isBin ? decodeBinaryContent(rawContent, cleanPath, file.encoding) : rawContent;

        current[segment] = {
          file: {
            contents: fileContents,
          },
        };
      } else {
        if (!current[segment] || !('directory' in current[segment])) {
          current[segment] = {
            directory: {},
          };
        }
        current = (current[segment] as { directory: FileSystemTree }).directory;
      }
    }
  }

  // Root package.json handling:
  // 1. Explicit root manifest present: preserve it and merge extraDependencies if any.
  // 2. Nested manifest only: DO NOT synthesize root package.json (stays idle at root, no synthesis).
  // 3. Truly empty project (files.length === 0): DO NOT synthesize root package.json (stays idle).
  // 4. Non-empty plain project: provide fallback package.json for manual Node/npm commands in terminal.
  if (hasRootPackageJson) {
    if (extraDependencies && Object.keys(extraDependencies).length > 0) {
      const pkgNode = root['package.json'] as { file?: { contents: string } } | undefined;
      if (pkgNode?.file) {
        try {
          const parsed = JSON.parse(pkgNode.file.contents);
          parsed.dependencies = { ...(parsed.dependencies || {}), ...extraDependencies };
          pkgNode.file.contents = JSON.stringify(parsed, null, 2);
        } catch {
          // ignore
        }
      }
    }
  } else if (!hasNestedPackageJson && files.length > 0) {
    const isReact =
      projectType === 'react' ||
      files.some((f) => /\.(jsx|tsx)$/i.test(f.path) || f.content.includes('react'));
    const isVue =
      projectType === 'vue' ||
      files.some((f) => /\.vue$/i.test(f.path) || f.content.includes('vue'));

    const baseDeps: Record<string, string> = {};
    const baseDevDeps: Record<string, string> = {
      vite: '^5.4.11',
    };

    if (isReact) {
      baseDeps['react'] = '^18.3.1';
      baseDeps['react-dom'] = '^18.3.1';
      baseDevDeps['@vitejs/plugin-react'] = '^4.3.4';
    } else if (isVue) {
      baseDeps['vue'] = '^3.5.13';
      baseDevDeps['@vitejs/plugin-vue'] = '^5.2.1';
    }

    if (extraDependencies) {
      Object.assign(baseDeps, extraDependencies);
    }

    root['package.json'] = {
      file: {
        contents: JSON.stringify(
          {
            name: 'gb-coder-app',
            private: true,
            version: '0.0.0',
            type: 'module',
            scripts: {
              dev: 'vite',
              build: 'vite build',
              preview: 'vite preview',
              help: 'node .help.js',
            },
            dependencies: baseDeps,
            devDependencies: baseDevDeps,
          },
          null,
          2,
        ),
      },
    };
  }

  // Built-in help command script for WebContainer
  const helpScriptContent = `#!/usr/bin/env node
console.log(\`
\\x1b[1m\\x1b[32mWebContainer & Node.js Commands Guide (GB Coder IDE)\\x1b[0m

\\x1b[1mPackage Management:\\x1b[0m
  \\x1b[36mnpm install\\x1b[0m (or \\x1b[36mnpm i\\x1b[0m)            Install all dependencies from package.json
  \\x1b[36mnpm i <pkg>\\x1b[0m                   Install a package (e.g. npm i axios)
  \\x1b[36mnpm i -D <pkg>\\x1b[0m                Install as devDependency
  \\x1b[36mnpm uninstall <pkg>\\x1b[0m           Remove a package from project
  \\x1b[36mnpm ls --depth=0\\x1b[0m              List installed top-level packages

\\x1b[1mDevelopment & Live Preview:\\x1b[0m
  \\x1b[36mnpm run dev\\x1b[0m                   Start Vite / Next dev server (Live Preview)
  \\x1b[36mnpm run build\\x1b[0m                 Build production bundle
  \\x1b[36mnpm run preview\\x1b[0m               Preview production build

\\x1b[1mFilesystem & Navigation:\\x1b[0m
  \\x1b[36mls\\x1b[0m (or \\x1b[36mls -la\\x1b[0m)                List files and directories
  \\x1b[36mpwd\\x1b[0m                          Print current working directory
  \\x1b[36mcd <dir>\\x1b[0m                     Change directory (e.g. cd src)
  \\x1b[36mcat <file>\\x1b[0m                   View file contents (e.g. cat package.json)
  \\x1b[36mmkdir <dir>\\x1b[0m                  Create a directory
  \\x1b[36mrm -rf <path>\\x1b[0m               Delete file or directory (e.g. rm -rf node_modules)

\\x1b[1mNode.js Execution:\\x1b[0m
  \\x1b[36mnode <file.js>\\x1b[0m               Execute a JavaScript file with Node.js
  \\x1b[36mnpx <cmd>\\x1b[0m                     Run a package executable directly

\\x1b[1mIDE Shortcuts:\\x1b[0m
  \\x1b[33mCtrl + C\\x1b[0m                     Stop currently running server / process
  \\x1b[33mCtrl + L\\x1b[0m (or \\x1b[36mclear\\x1b[0m)           Clear terminal screen
  \\x1b[33mCtrl + \\\`\\x1b[0m                     Toggle / hide terminal panel
  \\x1b[33mCtrl + \\\\\\x1b[0m                     Split Editor (Side-by-side)
\`);
`;

  if (!root['node_modules']) {
    root['node_modules'] = { directory: {} };
  }
  const nmDir = root['node_modules'] as { directory: Record<string, unknown> };
  if (!nmDir.directory['.bin']) {
    nmDir.directory['.bin'] = { directory: {} };
  }
  const binDir = nmDir.directory['.bin'] as { directory: Record<string, unknown> };
  binDir.directory['help'] = {
    file: {
      contents: helpScriptContent,
    },
  };

  root['.help.js'] = {
    file: {
      contents: helpScriptContent,
    },
  };

  // Always ensure .npmrc exists with performance and isolation settings
  if (!root['.npmrc']) {
    root['.npmrc'] = {
      file: {
        contents: OPTIMIZED_NPMRC,
      },
    };
  }

  // Parse package.json dependencies to check for framework plugins
  const pkgNode = root['package.json'] as { file?: { contents: string } } | undefined;
  const pkgFile = files.find((f) => (f.path || '').replace(/^\/+/, '').toLowerCase() === 'package.json');
  const pkgContent = pkgNode?.file?.contents || pkgFile?.content;
  let pkgDeps: Record<string, string> = {};
  if (pkgContent) {
    try {
      const parsed = JSON.parse(pkgContent);
      pkgDeps = { ...(parsed.dependencies || {}), ...(parsed.devDependencies || {}) };
    } catch {}
  }

  const isNativeScriptProject = Boolean(
    pkgDeps['@nativescript/core'] ||
      pkgDeps['@nativescript/visionos'] ||
      pkgDeps['@nativescript/angular'] ||
      pkgDeps['nativescript-vue'] ||
      pkgDeps['@nativescript-community/svelte-native'] ||
      pkgDeps['react-nativescript'] ||
      pkgDeps['@nativescript-community/solid-js'] ||
      root['nativescript.config.ts'] ||
      root['nativescript.config.js'],
  );

  // Frameworks that manage their own Vite/dev config and HTML entry (Slidev, Astro,
  // Next, Nuxt, VitePress, Docusaurus, Ladle, Quasar, SvelteKit, Angular, Remix, Remotion)
  // must never receive a synthetic root index.html or vite.config.js (which would override
  // their CLI port/plugins, e.g. forcing Slidev onto port 5174 strictPort instead of 3030).
  const hasDedicatedMetaFramework = Boolean(
    pkgDeps['@slidev/cli'] ||
      pkgDeps['astro'] ||
      pkgDeps['next'] ||
      pkgDeps['nuxt'] ||
      pkgDeps['vitepress'] ||
      pkgDeps['@docusaurus/core'] ||
      pkgDeps['@ladle/react'] ||
      pkgDeps['@quasar/app-vite'] ||
      pkgDeps['quasar'] ||
      pkgDeps['@sveltejs/kit'] ||
      pkgDeps['@angular/core'] ||
      pkgDeps['@remix-run/dev'] ||
      pkgDeps['remotion'],
  );
  const skipSyntheticViteScaffold = isNativeScriptProject || hasDedicatedMetaFramework;

  // Ensure framework Vite projects have index.html and vite.config.js entry points for Vite dev server
  const isReactProject =
    !skipSyntheticViteScaffold &&
    (projectType === 'react' ||
      files.some((f) => /\.(jsx|tsx)$/i.test(f.path) || f.content?.includes('react')));
  const isVueProject =
    !skipSyntheticViteScaffold &&
    (projectType === 'vue' ||
      files.some((f) => /\.vue$/i.test(f.path) || f.content?.includes('vue')));

  if (!skipSyntheticViteScaffold && !root['index.html'] && files.length > 0) {
    if (isReactProject) {
      const match = files.find((f) => /^(src\/)?(main|index)\.(jsx|tsx|js|ts)$/i.test(f.path.replace(/\\/g, '/').replace(/^\/+/, '')));
      let entryFile: string | null = null;
      if (match) {
        entryFile = match.path.replace(/\\/g, '/').replace(/^\/+/, '');
      } else {
        // Look for App component to bootstrap entry
        const appMatch = files.find((f) => /^(src\/)?App\.(jsx|tsx|js|ts)$/i.test(f.path.replace(/\\/g, '/').replace(/^\/+/, '')));
        if (appMatch) {
          const cleanAppPath = appMatch.path.replace(/\\/g, '/').replace(/^\/+/, '');
          const importAppPath = './' + cleanAppPath.replace(/\.(jsx|tsx|js|ts)$/i, '');
          const bootstrapEntry = 'main.jsx';
          if (!root[bootstrapEntry]) {
            root[bootstrapEntry] = {
              file: {
                contents: `import React from 'react';\nimport ReactDOM from 'react-dom/client';\nimport App from '${importAppPath}';\n\nconst rootEl = document.getElementById('root');\nif (rootEl) {\n  ReactDOM.createRoot(rootEl).render(\n    <React.StrictMode>\n      <App />\n    </React.StrictMode>\n  );\n}\n`,
              },
            };
          }
          entryFile = bootstrapEntry;
        }
      }

      if (entryFile) {
        root['index.html'] = {
          file: {
            contents: `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>React App</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/${entryFile}"></script>
  </body>
</html>
`,
          },
        };
      }
    } else if (isVueProject) {
      const match = files.find((f) => /^(src\/)?(main|index)\.(js|ts)$/i.test(f.path.replace(/\\/g, '/').replace(/^\/+/, '')));
      let entryFile: string | null = null;
      if (match) {
        entryFile = match.path.replace(/\\/g, '/').replace(/^\/+/, '');
      } else {
        const appMatch = files.find((f) => /^(src\/)?App\.vue$/i.test(f.path.replace(/\\/g, '/').replace(/^\/+/, '')));
        if (appMatch) {
          const cleanAppPath = appMatch.path.replace(/\\/g, '/').replace(/^\/+/, '');
          const importAppPath = './' + cleanAppPath;
          const bootstrapEntry = 'main.js';
          if (!root[bootstrapEntry]) {
            root[bootstrapEntry] = {
              file: {
                contents: `import { createApp } from 'vue';\nimport App from '${importAppPath}';\n\nconst appEl = document.getElementById('app');\nif (appEl) {\n  createApp(App).mount('#app');\n}\n`,
              },
            };
          }
          entryFile = bootstrapEntry;
        }
      }

      if (entryFile) {
        root['index.html'] = {
          file: {
            contents: `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Vue App</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/${entryFile}"></script>
  </body>
</html>
`,
          },
        };
      }
    }
  }

  if (!skipSyntheticViteScaffold && !root['vite.config.js'] && !root['vite.config.ts'] && files.length > 0) {
    if (isReactProject) {
      const hasReactPlugin = Boolean(pkgDeps['@vitejs/plugin-react'] || pkgDeps['@vitejs/plugin-react-swc']);
      if (hasReactPlugin) {
        const pluginPkg = pkgDeps['@vitejs/plugin-react-swc'] ? '@vitejs/plugin-react-swc' : '@vitejs/plugin-react';
        root['vite.config.js'] = {
          file: {
            contents: `import { defineConfig } from 'vite';
import react from '${pluginPkg}';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
  },
});
`,
          },
        };
      } else {
        root['vite.config.js'] = {
          file: {
            contents: `import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
  },
});
`,
          },
        };
      }
    } else if (isVueProject) {
      const hasVuePlugin = Boolean(pkgDeps['@vitejs/plugin-vue']);
      if (hasVuePlugin) {
        root['vite.config.js'] = {
          file: {
            contents: `import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  plugins: [vue()],
  server: {
    host: '0.0.0.0',
    port: 5174,
    strictPort: true,
  },
});
`,
          },
        };
      } else {
        root['vite.config.js'] = {
          file: {
            contents: `import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    host: '0.0.0.0',
    port: 5174,
    strictPort: true,
  },
});
`,
          },
        };
      }
    }
  }

  return root;
}

function hasWebContainerCapabilities(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.crossOriginIsolated) &&
    typeof SharedArrayBuffer !== 'undefined'
  );
}

class WebContainerManager {
  private instance: WebContainer | null = null;
  private bootPromise: Promise<WebContainer> | null = null;
  private rawSdkBootPromise: Promise<WebContainer> | null = null;
  private bootCallCount = 0;
  private bootTimedOutPending = false;
  private lastBootDurationMs: number | null = null;
  private runtimeGeneration = 0;
  private runtimeRetirement: Promise<void> = Promise.resolve();
  private shellProcess: Awaited<ReturnType<WebContainer['spawn']>> | null = null;
  private shellWriter: WritableStreamDefaultWriter<string> | null = null;
  private serverListenersAttached = new WeakSet<WebContainer>();
  private eventUnsubscribers: Array<() => void> = [];
  private tornDownInstances = new WeakSet<WebContainer>();
  private isExplicitlyTornDown = false;
  private currentInstallProcess: WebContainerProcess | null = null;
  private currentInstallPromise: Promise<{ ok: boolean; exitCode: number; error?: string }> | null = null;
  private currentInstallOwner: StartupOwner | null = null;
  private currentInstallSignature: string | null = null;
  private lastMountedProjectId: string | null = null;
  private mountedGeneration: number | null = null;
  private verifiedPreviewOrigins = new Set<string>();

  public isTornDown(): boolean {
    return this.isExplicitlyTornDown;
  }
  private shellSpawnPromise: Promise<{
    write: (data: string) => void;
    resize: (cols: number, rows: number) => void;
    kill: () => void;
    disconnect: () => void;
  }> | null = null;
  private shellDataListeners = new Set<(chunk: string) => void>();
  private shellOutputBuffer: string[] = [];
  private isDevServerActive = false;
  private isDevServerStartingState = false;
  private isShellPromptReady = false;
  private sessionEpoch = 0;
  private spawnAttempts = 0;
  private installedManifestFingerprint: string | null = null;
  private installedOwner: StartupOwner | null = null;
  private diagnostics = new StartupDiagnostics();
  private diagnosticAttempt: string | null = null;
  private automaticStartup: {
    owner: StartupOwner;
    fingerprint: string;
    needsInstall: boolean;
    completionObserved: boolean;
    dispatched: boolean;
    startedAt: number;
    parser: StartupOutputParser;
    diagnosticId: string | null;
  } | null = null;
  private startupWatchdog: ReturnType<typeof setTimeout> | null = null;

  public getStartupDiagnostics() {
    return this.diagnostics.snapshot();
  }
  public captureStartupOwner(): StartupOwner {
    return {
      projectId: this.activeProjectId,
      epoch: this.sessionEpoch,
      generation: this.runtimeGeneration,
      instance: this.instance,
    };
  }
  public isStartupScope(owner: StartupOwner): boolean {
    return (
      owner.projectId === this.activeProjectId &&
      owner.epoch === this.sessionEpoch &&
      owner.generation === this.runtimeGeneration
    );
  }
  public isRuntimeOwner(owner: StartupOwner): boolean {
    return (
      owner.projectId === this.activeProjectId &&
      owner.generation === this.runtimeGeneration &&
      owner.instance === this.instance
    );
  }
  public isAutomaticStartupBusy(): boolean {
    return this.automaticStartup !== null;
  }
  public isStartupOwner(owner: StartupOwner): boolean {
    return (
      owner.projectId === this.activeProjectId &&
      owner.epoch === this.sessionEpoch &&
      owner.generation === this.runtimeGeneration &&
      owner.instance === this.instance
    );
  }
  public beginAutomaticStartup(
    fingerprint: string,
    needsInstall: boolean,
    owner = this.captureStartupOwner(),
  ): StartupOwner | null {
    if (!this.isStartupOwner(owner) || !owner.instance || this.automaticStartup)
      return null;
    this.automaticStartup = {
      owner,
      fingerprint,
      needsInstall,
      completionObserved: false,
      dispatched: false,
      startedAt: Date.now(),
      parser: new StartupOutputParser(),
      diagnosticId: this.diagnosticAttempt,
    };
    this.setStartupStage(needsInstall ? 'installing' : 'starting_server');
    return owner;
  }
  public automaticCommandDispatched(owner: StartupOwner): boolean {
    const op = this.automaticStartup;
    if (!op || op.owner !== owner || !this.isStartupOwner(owner)) return false;
    if (op.dispatched) return false;
    op.dispatched = true;
    op.startedAt = Date.now();
    this.diagnostics.record(
      op.diagnosticId,
      op.needsInstall ? 'install' : 'server',
      'started',
    );
    this.startupWatchdog = setTimeout(
      () => this.markStartupUnknown(owner),
      240000,
    );
    (this.startupWatchdog as unknown as { unref?: () => void }).unref?.();
    return true;
  }
  public markStartupUnknown(owner: StartupOwner, timedOut = true): void {
    const op = this.automaticStartup;
    if (!op || !this.isStartupOwner(owner)) return;
    this.diagnostics.record(
      op.diagnosticId,
      op.needsInstall && !op.completionObserved ? 'install' : 'server',
      timedOut ? 'timed_out' : 'unknown',
      { code: timedOut ? 'TIMEOUT' : 'UNKNOWN' },
    );
    this.diagnostics.finish(
      op.diagnosticId,
      timedOut ? 'timed_out' : 'unknown',
    );
    this.updateState({
      startupStage: 'error',
      runtimeError: {
        phase: op.completionObserved ? 'server' : 'install',
        message:
          (timedOut
            ? 'Startup timed out'
            : 'The shell ended before startup completed') +
          '; command status is unknown. Inspect the terminal, or return to Projects and reopen before retrying.',
        timestamp: Date.now(),
        recoverable: true,
        retryAction: 'reboot_container',
      },
      error: 'Startup status unknown',
    });
    // Keep the operation owned/busy: a timeout is not evidence that npm exited.
  }
  private clearAutomaticStartup(): void {
    if (this.startupWatchdog) clearTimeout(this.startupWatchdog);
    this.startupWatchdog = null;
    this.automaticStartup = null;
  }
  private observeStartupOutput(chunk: string): void {
    const op = this.automaticStartup;
    if (!op || !op.dispatched || !this.isStartupOwner(op.owner)) return;
    const result = op.parser.push(chunk);
    if (result.installError) {
      op.completionObserved = false;
      this.isDevServerStartingState = false;
      if (this.startupWatchdog) clearTimeout(this.startupWatchdog);
      this.startupWatchdog = null;
      this.diagnostics.record(op.diagnosticId, 'install', 'inferred', {
        code: result.installError,
      });
      this.diagnostics.finish(op.diagnosticId, 'failed');
      this.updateState({
        startupStage: 'error',
        runtimeError: {
          phase: 'install',
          message:
            'Installation reported an error. Inspect the terminal, or return to Projects and reopen before retrying.',
          timestamp: Date.now(),
          recoverable: true,
          retryAction: 'reboot_container',
        },
        error: 'Dependency installation reported an error',
      });
      // Do not unlock automatic retries: the child process may still be active.
    } else if (result.installComplete && op.needsInstall) {
      op.completionObserved = true;
      this.diagnostics.record(op.diagnosticId, 'install', 'inferred', {
        durationMs: Date.now() - op.startedAt,
      });
      this.updateState({ startupStage: 'starting_server' });
    }
  }
  private activeProjectId: string | null = null;
  private lastStartedFingerprint: string | null = null;
  private lastStartedEpoch = -1;
  private drainingPorts = new Map<number, { projectId: string | null; sessionEpoch: number; drainedAt: number }>();
  private pendingDrainingCloses = new Map<number, number>();
  private mountQueue: Promise<void> = Promise.resolve();
  private devServerStartEpoch: number | null = null;
  private devServerStartProjectId: string | null = null;

  private fileSyncCoordinator = new FileSyncCoordinator({
    debounceMs: 200,
    rawWrite: async (cleanPath, content) => {
      const container = this.getInstance();
      const generation = this.runtimeGeneration;
      if (!container) throw new Error('WebContainer is not mounted');
      const dirIndex = cleanPath.lastIndexOf('/');
      if (dirIndex !== -1) {
        const dir = cleanPath.slice(0, dirIndex);
        await container.fs.mkdir(dir, { recursive: true });
      }
      if (generation !== this.runtimeGeneration) throw new Error('Project changed during write');
      const payload = isBinaryFilePath(cleanPath) ? decodeBinaryContent(content, cleanPath) : content;
      await container.fs.writeFile(cleanPath, payload);
      if (generation !== this.runtimeGeneration) throw new Error('Project changed during write');
    },
    rawDelete: async (cleanPath) => {
      if (!this.instance) return;
      await this.instance.fs.rm(cleanPath, { recursive: true });
    },
    onDependencyInvalidation: () => {
      this.invalidateDependencyCache();
    },
  });

  private state: WebContainerState = {
    status: hasWebContainerCapabilities() ? 'idle' : 'unsupported',
    lifecycleState: hasWebContainerCapabilities() ? 'idle' : 'unsupported',
    isSupported: hasWebContainerCapabilities(),
    serverUrl: null,
    serverPort: null,
    activeServers: [],
    error: null,
    startupStage: 'idle',
    previewStatus: 'idle',
    runtimeError: null,
    sessionEpoch: 0,
    activeProjectId: null,
  };

  private listeners = new Set<() => void>();
  private restartListeners = new Set<(reason?: string) => void>();

  constructor() {
    // Re-verify support in browser runtime
    if (typeof window !== 'undefined') {
      const supported = hasWebContainerCapabilities();
      this.state.isSupported = supported;
      if (!supported) {
        this.state.status = 'unsupported';
        this.state.lifecycleState = 'unsupported';
      }
    }
  }

  private deriveLifecycleState(next: WebContainerState): AuthoritativeLifecycleState {
    if (!next.isSupported || next.status === 'unsupported') return 'unsupported';
    if (next.status === 'stopping') return 'stopping';
    if (next.status === 'stopped') return 'stopped';
    if (next.status === 'error' || next.startupStage === 'error') return 'failed';
    if (next.status === 'booting' || next.startupStage === 'booting') return 'initializing';
    if (next.startupStage === 'mounting_files') return 'mounting';
    if (next.startupStage === 'installing') return 'installing';
    if (next.startupStage === 'starting_server') return 'starting';
    if (
      next.startupStage === 'ready' ||
      next.startupStage === 'runtime_ready' ||
      next.status === 'ready' ||
      next.status === 'running'
    ) {
      return 'ready';
    }
    return 'idle';
  }

  public getLifecycleState(): AuthoritativeLifecycleState {
    return this.state.lifecycleState;
  }

  public getVerifiedPreviewOrigins(): string[] {
    return Array.from(this.verifiedPreviewOrigins);
  }

  public isProjectMounted(projectId?: string | null): boolean {
    const target = projectId ?? this.activeProjectId;
    if (!target || !this.instance || this.isExplicitlyTornDown) return false;
    return (
      this.mountedGeneration === this.runtimeGeneration &&
      this.lastMountedProjectId === target
    );
  }

  public getState(): WebContainerState {
    return this.state;
  }

  public getBootDiagnostics(): WebContainerBootDiagnostics {
    const win = typeof window !== 'undefined' ? window : undefined;
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    const shared = globalThis as unknown as {
      __GBCODER_WEBCONTAINER_RAW_BOOT_PROMISE__?: Promise<WebContainer> | null;
    };
    return {
      status: this.state.status,
      lifecycleState: this.state.lifecycleState,
      startupStage: this.state.startupStage,
      crossOriginIsolated: Boolean(win?.crossOriginIsolated),
      hasSharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
      isSecureContext: Boolean(win?.isSecureContext),
      serviceWorkerControlled: Boolean(nav?.serviceWorker?.controller),
      bootCallCount: this.bootCallCount,
      hasActiveInstance: Boolean(this.instance && !this.tornDownInstances.has(this.instance)),
      hasPendingRawBoot: Boolean(this.rawSdkBootPromise || shared.__GBCODER_WEBCONTAINER_RAW_BOOT_PROMISE__),
      bootTimedOutPending: this.bootTimedOutPending,
      lastBootDurationMs: this.lastBootDurationMs,
      sessionEpoch: this.sessionEpoch,
      runtimeGeneration: this.runtimeGeneration,
      errorCode: this.state.runtimeError?.code ?? null,
      errorPhase: this.state.runtimeError?.phase ?? null,
      sanitizedError: this.state.runtimeError?.message ?? this.state.error ?? null,
    };
  }

  public async retryBoot(): Promise<WebContainer> {
    if (this.state.startupStage === 'error' && this.state.runtimeError?.phase === 'boot') {
      this.updateState({
        error: null,
        runtimeError: null,
      });
    }
    return this.boot();
  }

  public setStartupStage(
    stage: ProjectStartupStage,
    runtimeError?: WebContainerRuntimeError | null,
  ): void {
    if (stage === 'error') {
      this.diagnostics.record(
        this.diagnosticAttempt,
        runtimeError?.phase === 'install' ? 'install' : 'attempt',
        'failed',
        { code: 'UNKNOWN' },
      );
      this.diagnostics.finish(this.diagnosticAttempt, 'failed');
    }
    const patch: Partial<WebContainerState> = { startupStage: stage };
    if (stage === 'error') {
      patch.status = 'error';
      if (runtimeError) {
        const sanitizedError: WebContainerRuntimeError = {
          ...runtimeError,
          message: sanitizeRuntimeErrorMessage(runtimeError.message),
          details: runtimeError.details ? sanitizeRuntimeErrorMessage(runtimeError.details) : undefined,
        };
        patch.runtimeError = sanitizedError;
        patch.error = sanitizedError.message;
      }
    } else if (runtimeError === undefined) {
      // Transitioning away from error automatically clears error flags
      patch.runtimeError = null;
      patch.error = null;
    }
    this.updateState(patch);
  }

  public setPreviewStatus(
    status: PreviewStatus,
    errorMsg?: string | null,
  ): void {
    if (status === 'ready') {
      this.diagnostics.record(this.diagnosticAttempt, 'preview', 'observed');
      this.diagnostics.finish(this.diagnosticAttempt, 'succeeded');
    }
    const patch: Partial<WebContainerState> = { previewStatus: status };
    if (status === 'error') {
      patch.runtimeError = {
        phase: 'preview',
        message: errorMsg || 'Live preview failed to render.',
        timestamp: Date.now(),
        recoverable: true,
        retryAction: 'reload_preview',
      };
      patch.error = patch.runtimeError.message;
    } else if (status === 'ready' && this.state.runtimeError?.phase === 'preview') {
      patch.runtimeError = null;
      patch.error = null;
    }
    this.updateState(patch);
  }

  public setRuntimeError(error: WebContainerRuntimeError | null): void {
    if (error) {
      this.updateState({
        runtimeError: error,
        error: error.message,
        startupStage: 'error',
      });
    } else {
      this.updateState({
        runtimeError: null,
        error: null,
      });
    }
  }

  public clearRuntimeError(): void {
    this.updateState({
      runtimeError: null,
      error: null,
    });
  }

  public markProjectStarted(fingerprint: string): void {
    this.lastStartedFingerprint = fingerprint;
    this.lastStartedEpoch = this.sessionEpoch;
  }

  public hasStartedProject(fingerprint: string): boolean {
    return (
      this.lastStartedFingerprint === fingerprint &&
      this.lastStartedEpoch === this.sessionEpoch
    );
  }

  public resetProjectStartState(): void {
    this.lastStartedFingerprint = null;
    this.lastStartedEpoch = -1;
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public onRestartRequest(listener: (reason?: string) => void): () => void {
    this.restartListeners.add(listener);
    return () => this.restartListeners.delete(listener);
  }

  /**
   * Resets server URLs and transitions the preview back to the StackBlitz Startup Loader,
   * notifying all terminal listeners to execute dev server restart.
   */
  public requestRestart(reason = 'Restart request'): void {
    if (this.automaticStartup) {
      this.diagnostics.record(this.diagnosticAttempt, 'decision', 'observed', {
        reason: 'active_operation',
      });
      return; // Explicit restart cannot duplicate an owned or unknown shell command.
    }
    this.diagnostics.finish(this.diagnosticAttempt, 'cancelled');
    this.sessionEpoch++;
    if (this.activeProjectId)
      this.diagnosticAttempt = this.diagnostics.begin(
        this.activeProjectId,
        this.sessionEpoch,
        this.runtimeGeneration,
      );
    this.isDevServerActive = false;
    this.isDevServerStartingState = false;
    this.resetProjectStartState();
    this.updateState({
      serverUrl: null,
      serverPort: null,
      activeServers: [],
      startupStage: 'installing',
      previewStatus: 'idle',
      error: null,
      runtimeError: null,
      sessionEpoch: this.sessionEpoch,
    });
    this.restartListeners.forEach((listener) => {
      try {
        listener(reason);
      } catch (err) {
        console.error('[WebContainer] Restart listener error:', err);
      }
    });
  }

  public getActiveProjectId(): string | null {
    return this.activeProjectId;
  }

  private retireProjectRuntime(): void {
    if (this.currentInstallProcess) {
      try {
        this.currentInstallProcess.kill();
      } catch {}
      this.currentInstallProcess = null;
    }
    this.currentInstallPromise = null;
    this.currentInstallOwner = null;
    this.currentInstallSignature = null;
    this.mountedGeneration = null;
    this.verifiedPreviewOrigins.clear();
    this.clearAutomaticStartup();
    this.invalidateDependencyCache();
    this.diagnostics.finish(this.diagnosticAttempt, 'cancelled');
    this.runtimeGeneration++;
    this.sessionEpoch++;
    this.cleanupServerListeners();
    this.terminateShell();
    if (this.activeProjectId) {
      terminalSessionManager.teardownForProject(this.activeProjectId);
    } else {
      terminalSessionManager.teardownAll();
    }
    webcontainerWatcher.stop();
    this.shellSpawnPromise = null;
    this.resetProjectStartState();
    this.isDevServerActive = false;
    this.isDevServerStartingState = false;
    this.isShellPromptReady = false;
    this.devServerStartEpoch = null;
    this.devServerStartProjectId = null;
    this.drainingPorts.clear();
    this.pendingDrainingCloses.clear();
    devServerManager.reset();

    // Server listeners rebind with the new runtimeGeneration
    if (this.instance && !this.tornDownInstances.has(this.instance)) {
      this.setupServerListeners(this.instance);
    }

    this.updateState({
      status: this.instance ? 'ready' : (this.isSupported() ? 'idle' : 'unsupported'),
      serverUrl: null,
      serverPort: null,
      activeServers: [],
      startupStage: 'idle',
      previewStatus: 'idle',
      error: null,
      runtimeError: null,
      sessionEpoch: this.sessionEpoch,
    });
  }

  /**
   * Performs an explicit, complete teardown of the WebContainer runtime.
   * Stops all owned processes, unmounts sessions, and shuts down the WebAssembly instance.
   */
  public async teardown(): Promise<void> {
    if (this.state.status === 'stopped') return;
    this.updateState({ status: 'stopping' });
    this.clearAutomaticStartup();
    this.invalidateDependencyCache();
    this.diagnostics.finish(this.diagnosticAttempt, 'cancelled');
    this.runtimeGeneration++;
    this.sessionEpoch++;

    const shared = globalThis as unknown as {
      __GBCODER_WEBCONTAINER_INSTANCE__?: WebContainer | null;
      __GBCODER_WEBCONTAINER_BOOT_PROMISE__?: Promise<WebContainer> | null;
      __GBCODER_WEBCONTAINER_RAW_BOOT_PROMISE__?: Promise<WebContainer> | null;
    };
    const container = this.instance ?? shared.__GBCODER_WEBCONTAINER_INSTANCE__;
    const pendingBoot =
      this.rawSdkBootPromise ??
      shared.__GBCODER_WEBCONTAINER_RAW_BOOT_PROMISE__ ??
      this.bootPromise ??
      shared.__GBCODER_WEBCONTAINER_BOOT_PROMISE__;

    this.cleanupServerListeners();
    this.terminateShell();
    terminalSessionManager.teardownAll();
    webcontainerWatcher.stop();
    devServerManager.reset();
    this.shellSpawnPromise = null;
    this.instance = null;
    this.bootPromise = null;
    this.bootTimedOutPending = false;
    this.lastMountedProjectId = null;
    this.mountedGeneration = null;
    this.currentInstallPromise = null;
    this.currentInstallOwner = null;
    this.currentInstallSignature = null;
    this.verifiedPreviewOrigins.clear();
    this.isExplicitlyTornDown = true;
    shared.__GBCODER_WEBCONTAINER_INSTANCE__ = null;
    shared.__GBCODER_WEBCONTAINER_BOOT_PROMISE__ = null;

    if (container) {
      this.tornDownInstances.add(container);
      try {
        container.teardown();
      } catch (e) {
        console.warn('[WebContainer] Error during container teardown:', e);
      }
    }

    this.runtimeRetirement = Promise.all([
      this.runtimeRetirement,
      pendingBoot?.then(
        () => {},
        () => {},
      ),
    ]).then(() => {});

    this.updateState({
      status: 'stopped',
      serverUrl: null,
      serverPort: null,
      activeServers: [],
      startupStage: 'idle',
      previewStatus: 'idle',
      error: null,
      runtimeError: null,
      sessionEpoch: this.sessionEpoch,
    });
  }

  /**
   * Safely switches project scope by first flushing pending filesystem writes.
   * If the flush fails, the transition is aborted to prevent data loss.
   */
  public async transitionProject(nextProjectId: string): Promise<FlushResult> {
    if (this.activeProjectId === nextProjectId) {
      return { ok: true, persisted: [], failed: [], canceled: [] };
    }
    this.updateState({ status: 'switching-project' });
    const flushResult = await this.fileSyncCoordinator.flush();
    if (!flushResult.ok && flushResult.failed.length > 0) {
      console.error(
        '[WebContainer] Project transition aborted: pending writes failed to flush',
        flushResult.failed,
      );
      this.updateState({
        status: 'error',
        error: `Project transition aborted: failed to flush ${flushResult.failed.length} file(s).`,
        runtimeError: {
          phase: 'mount',
          message: 'Could not flush pending changes before switching projects.',
          category: 'project_init_failure',
          timestamp: Date.now(),
          recoverable: true,
          retryAction: 'reboot_container',
        },
      });
      return flushResult;
    }
    this.attachProject(nextProjectId);
    return flushResult;
  }

  /**
   * Recovers runtime state according to failure classification without destructive data loss.
   */
  public async recoverRuntime(
    action: 'restart_process' | 'remount_project' | 'reset_runtime' | 'persist_and_reload' = 'restart_process',
  ): Promise<boolean> {
    this.updateState({ status: 'recovering' });
    try {
      if (action === 'restart_process') {
        return await devServerManager.restart();
      } else if (action === 'remount_project') {
        this.resetServerState();
        this.setStartupStage('idle');
        this.updateState({
          status: this.instance ? 'ready' : (this.isSupported() ? 'idle' : 'unsupported'),
          error: null,
          runtimeError: null,
        });
        return true;
      } else if (action === 'reset_runtime') {
        this.terminateShell();
        this.stopDevServer();
        this.resetServerState();
        this.invalidateDependencyCache();
        this.updateState({
          status: this.instance ? 'ready' : (this.isSupported() ? 'idle' : 'unsupported'),
          error: null,
          runtimeError: null,
        });
        return true;
      } else if (action === 'persist_and_reload') {
        await this.fileSyncCoordinator.flush();
        if (typeof window !== 'undefined') {
          window.location.reload();
        }
        return true;
      }
      return false;
    } catch (err) {
      console.error('[WebContainer] Recovery failed:', err);
      this.updateState({ status: 'error' });
      return false;
    }
  }

  public attachProject(projectId: string): void {
    if (this.activeProjectId === projectId) return;

    if (this.activeProjectId !== null) {
      this.updateState({ status: 'switching-project' });
      this.fileSyncCoordinator.cancelAll();
      this.retireProjectRuntime();
    }

    this.activeProjectId = projectId;
    this.diagnosticAttempt = this.diagnostics.begin(
      projectId,
      this.sessionEpoch,
      this.runtimeGeneration,
    );
    this.devServerStartEpoch = null;
    this.devServerStartProjectId = null;
    this.fileSyncCoordinator.setScope(projectId);
    this.updateState({
      activeProjectId: projectId,
      status: this.instance ? 'ready' : (this.isSupported() ? 'idle' : 'unsupported'),
      serverUrl: null,
      serverPort: null,
      activeServers: [],
      startupStage: 'idle',
      previewStatus: 'idle',
      error: null,
      runtimeError: null,
      sessionEpoch: this.sessionEpoch,
    });
  }

  public detachProject(projectId?: string): void {
    if (projectId && this.activeProjectId !== projectId) {
      return;
    }
    this.retireProjectRuntime();

    if (this.activeProjectId !== null) {
      this.sessionEpoch++;
      this.resetProjectStartState();
      this.fileSyncCoordinator.cancelAll();
    }
    this.activeProjectId = null;
    this.devServerStartEpoch = null;
    this.devServerStartProjectId = null;
    this.fileSyncCoordinator.setScope(null);
    this.updateState({
      activeProjectId: null,
      serverUrl: null,
      serverPort: null,
      activeServers: [],
      startupStage: 'idle',
      previewStatus: 'idle',
      error: null,
      runtimeError: null,
      sessionEpoch: this.sessionEpoch,
    });
  }

  public resetServerState(): void {
    this.isDevServerActive = false;
    this.isDevServerStartingState = false;
    this.resetProjectStartState();
    this.updateState({
      serverUrl: null,
      serverPort: null,
      activeServers: [],
      startupStage: 'idle',
      previewStatus: 'idle',
      error: null,
      runtimeError: null,
    });
  }

  public isShellRunning(): boolean {
    return Boolean(this.shellProcess);
  }

  public isShellReady(): boolean {
    return Boolean(this.shellProcess && this.isShellPromptReady);
  }

  public isDevServerRunning(projectId?: string): boolean {
    if (projectId) {
      return (
        this.activeProjectId === projectId &&
        Boolean(this.state.serverUrl || this.isDevServerActive)
      );
    }
    return Boolean(
      this.activeProjectId && (this.state.serverUrl || this.isDevServerActive),
    );
  }

  public isDevServerStarting(): boolean {
    return Boolean(
      this.state.startupStage === 'starting_server' || this.isDevServerStartingState,
    );
  }

  public setDevServerStarting(
    starting: boolean,
    epoch?: number,
    projectId?: string,
  ): void {
    this.isDevServerStartingState = starting;
    if (starting) {
      this.devServerStartEpoch = epoch ?? this.sessionEpoch;
      this.devServerStartProjectId = projectId ?? this.activeProjectId;
      this.updateState({
        status: this.instance ? 'ready' : this.state.status,
        startupStage:
          this.automaticStartup?.needsInstall &&
          !this.automaticStartup.completionObserved
            ? 'installing'
            : 'starting_server',
        error: null,
        runtimeError: null,
      });
    } else {
      this.devServerStartEpoch = null;
      this.devServerStartProjectId = null;
      if (this.state.startupStage === 'starting_server') {
        this.updateState({
          startupStage: this.state.serverUrl ? 'ready' : 'idle',
        });
      }
    }
  }

  /**
   * Transitions the runtime out of `starting_server` / `ready` into an explicit
   * error state when a dev-server process crashes, exits non-zero, or times out.
   * Rejects stale callbacks from previous projects or session epochs.
   */
  public reportDevServerFailure(
    message: string,
    details?: {
      exitCode?: number | null;
      projectId?: string | null;
      epoch?: number;
    },
  ): boolean {
    if (
      details?.projectId &&
      this.activeProjectId &&
      details.projectId !== this.activeProjectId
    ) {
      return false;
    }
    if (
      details?.epoch !== undefined &&
      details.epoch !== this.sessionEpoch
    ) {
      return false;
    }
    this.isDevServerStartingState = false;
    this.devServerStartEpoch = null;
    this.devServerStartProjectId = null;
    this.isDevServerActive = false;
    this.verifiedPreviewOrigins.clear();
    const sanitizedMsg = sanitizeRuntimeErrorMessage(message);
    this.updateState({
      status: 'error',
      startupStage: 'error',
      previewStatus: 'idle',
      serverUrl: null,
      serverPort: null,
      activeServers: [],
      error: sanitizedMsg,
      runtimeError: {
        phase: 'server',
        message: sanitizedMsg,
        details:
          typeof details?.exitCode === 'number'
            ? `Exit code: ${details.exitCode}`
            : undefined,
        timestamp: Date.now(),
        recoverable: true,
        retryAction: 'restart_server',
      },
    });
    this.diagnostics.finish(this.diagnosticAttempt, 'failed');
    return true;
  }

  public getSessionEpoch(): number {
    return this.sessionEpoch;
  }

  public getSpawnAttempts(): number {
    return this.spawnAttempts;
  }

  public stopDevServer(): void {
    const now = Date.now();
    for (const server of this.state.activeServers) {
      this.drainingPorts.set(server.port, {
        projectId: this.activeProjectId,
        sessionEpoch: this.sessionEpoch,
        drainedAt: now,
      });
      // Cap at 1 pending close per port to prevent unbounded counter drift
      this.pendingDrainingCloses.set(server.port, 1);
    }
    this.isDevServerActive = false;
    this.isDevServerStartingState = false;
    this.isShellPromptReady = false;
    this.devServerStartEpoch = null;
    this.devServerStartProjectId = null;
    this.verifiedPreviewOrigins.clear();
    this.updateState({
      serverUrl: null,
      serverPort: null,
      activeServers: [],
      startupStage: 'idle',
    });
  }

  /**
   * Releases a single server port owned by a stopped target without disrupting
   * unrelated sibling servers sharing this WebContainer instance.
   */
  public releaseServerPort(
    port: number,
    projectId?: string | null,
    sessionEpoch?: number,
  ): void {
    const targetProject = projectId !== undefined ? projectId : this.activeProjectId;
    const targetEpoch = sessionEpoch !== undefined ? sessionEpoch : this.sessionEpoch;
    this.drainingPorts.set(port, {
      projectId: targetProject,
      sessionEpoch: targetEpoch,
      drainedAt: Date.now(),
    });
    this.pendingDrainingCloses.set(port, 1);

    const remaining = this.state.activeServers.filter((s) => s.port !== port);
    const removed = this.state.activeServers.find((s) => s.port === port);
    if (removed) {
      const removedOrigin = normalizeOrigin(removed.url);
      if (
        removedOrigin &&
        !remaining.some((s) => normalizeOrigin(s.url) === removedOrigin)
      ) {
        this.verifiedPreviewOrigins.delete(removedOrigin);
      }
    }

    if (remaining.length === 0) {
      this.isDevServerActive = false;
      this.isDevServerStartingState = false;
      this.verifiedPreviewOrigins.clear();
      this.updateState({
        serverUrl: null,
        serverPort: null,
        activeServers: [],
        startupStage: 'idle',
      });
      return;
    }

    const wasActive = this.state.serverPort === port;
    if (wasActive) {
      const next = remaining[remaining.length - 1];
      this.updateState({
        serverUrl: next.url,
        serverPort: next.port,
        activeServers: remaining,
        startupStage: 'ready',
      });
    } else {
      this.updateState({ activeServers: remaining });
    }
  }

  public getActiveServerCount(): number {
    return this.state.activeServers.length;
  }

  public terminateShell(): void {
    if (this.shellProcess) {
      try {
        this.shellWriter?.releaseLock();
        this.shellProcess.kill();
      } catch {
        // Ignored
      }
      this.shellProcess = null;
      this.shellWriter = null;
    }
    this.shellDataListeners.clear();
    this.shellOutputBuffer = [];
    this.isDevServerActive = false;
    this.isDevServerStartingState = false;
    this.isShellPromptReady = false;
    this.drainingPorts.clear();
    this.pendingDrainingCloses.clear();
  }

  /**
   * Manually marks a draining port as confirmed quiescent.
   */
  public markPortQuiescent(port: number): void {
    this.drainingPorts.delete(port);
  }

  /**
   * Sets shell prompt readiness state directly (useful in testing or shell coordination).
   */
  public setShellPromptReady(ready: boolean): void {
    this.isShellPromptReady = ready;
  }

  public checkTerminalPromptReady(): boolean {
    const activeId = terminalSessionManager.getActiveSessionId();
    if (activeId) {
      const sess = terminalSessionManager.getSession(activeId);
      if (sess?.isPromptReady) return true;
    }
    const projectSessions = this.activeProjectId
      ? terminalSessionManager.getSessionsForProject(this.activeProjectId)
      : [];
    return projectSessions.some((s) => s.isPromptReady);
  }

  public writeToShell(data: string): boolean {
    if (this.shellWriter) {
      try {
        this.shellWriter.write(data);
        return true;
      } catch (err) {
        console.warn('[WebContainer] Direct shell write failed:', err);
      }
    }
    return false;
  }

  private notify() {
    this.listeners.forEach((listener) => {
      try {
        listener();
      } catch (err) {
        console.error('[WebContainer] Listener error:', err);
      }
    });
  }

  public updateState(patch: Partial<WebContainerState>) {
    const merged = { ...this.state, ...patch };
    merged.lifecycleState = patch.lifecycleState ?? this.deriveLifecycleState(merged);
    this.state = merged;
    this.notify();
  }

  public isSupported(): boolean {
    return hasWebContainerCapabilities();
  }

  public cleanupServerListeners(targetContainer?: WebContainer): void {
    for (const unsub of this.eventUnsubscribers) {
      try {
        unsub();
      } catch (err) {
        console.warn('[WebContainer] Error removing listener:', err);
      }
    }
    this.eventUnsubscribers = [];
    const cont = targetContainer ?? this.instance;
    if (cont) {
      this.serverListenersAttached.delete(cont);
    }
  }

  private setupServerListeners(container: WebContainer) {
    if (this.serverListenersAttached.has(container) && this.eventUnsubscribers.length > 0) return;
    this.cleanupServerListeners(container);
    this.serverListenersAttached.add(container);

    const generation = this.runtimeGeneration;
    const ownsRuntime = () => generation === this.runtimeGeneration && container === this.instance;

    // 1. server-ready: internal web server is listening and ready to answer requests
    const unsubServerReady = container.on('server-ready', (port, url) => {
      if (!ownsRuntime()) return;
      if (!this.activeProjectId) {
        console.warn(
          `[WebContainer] Discarded late server-ready at port ${port} (no active project attached)`,
        );
        return;
      }

      // If epoch was explicitly tracked for a planned launch, enforce it
      if (
        this.devServerStartEpoch !== null &&
        this.devServerStartEpoch !== this.sessionEpoch
      ) {
        console.warn(
          `[WebContainer] Discarded server-ready at port ${port} for mismatched epoch (started in ${this.devServerStartEpoch}, current is ${this.sessionEpoch})`,
        );
        return;
      }

      if (
        this.devServerStartProjectId !== null &&
        this.devServerStartProjectId !== this.activeProjectId
      ) {
        console.warn(
          `[WebContainer] Discarded server-ready at port ${port} for mismatched project (started for ${this.devServerStartProjectId}, current is ${this.activeProjectId})`,
        );
        return;
      }

      // Check if this port is a draining port from a prior session/project.
      // Note: @webcontainer/api events ('server-ready' and 'port') do NOT expose PIDs, process handles,
      // or project tokens. Provenance is tracked via session epochs, dev server starting state, and draining ports.
      // If a port is draining from a prior project and the shell is still busy (!isShellPromptReady),
      // late server-ready events from the prior process are safely discarded.
      // Once shell quiescence is established (isShellPromptReady = true), the port is eligible for
      // reclamation by the current project's dev server to handle environments where port-close was not emitted.
      const draining = this.drainingPorts.get(port);
      if (draining) {
        const isFromPriorSession =
          draining.sessionEpoch !== this.sessionEpoch || draining.projectId !== this.activeProjectId;

        if (isFromPriorSession) {
          const isCurrentProjectStarting =
            this.devServerStartProjectId === this.activeProjectId &&
            (this.devServerStartEpoch === null || this.devServerStartEpoch === this.sessionEpoch);
          const isQuiescent = this.isShellPromptReady || this.checkTerminalPromptReady();
          const isDrainedLongEnough = Date.now() - draining.drainedAt > 1500;

          if (!isQuiescent && !isCurrentProjectStarting && !isDrainedLongEnough) {
            console.warn(
              `[WebContainer] Discarded late server-ready at port ${port} (draining server from project "${draining.projectId}", epoch ${draining.sessionEpoch})`,
            );
            return;
          }

          console.log(
            `[WebContainer] Draining port ${port} reclaimed for project "${this.activeProjectId}" (dev server active or quiescence confirmed)`,
          );
          this.drainingPorts.delete(port);
          this.pendingDrainingCloses.delete(port);
        }
      }

      console.log(
        `[WebContainer] Server ready for project "${this.activeProjectId}" at port ${port}: ${url}`,
      );
      const operation = this.automaticStartup;
      if (operation && this.isStartupOwner(operation.owner)) {
        if (operation.completionObserved)
          this.recordInstallComplete(operation.fingerprint, operation.owner);
        this.clearAutomaticStartup();
      }
      this.isDevServerActive = true;
      this.isDevServerStartingState = false;
      this.drainingPorts.delete(port);

      const newServer: WebContainerServerInfo = {
          port,
          url,
          projectId: this.activeProjectId,
          sessionEpoch: this.sessionEpoch,
        };
      const verifiedOrigin = normalizeOrigin(url);
      if (verifiedOrigin) {
        this.verifiedPreviewOrigins.add(verifiedOrigin);
      }
      const updatedServers = [
        ...this.state.activeServers.filter((s) => s.port !== port),
        newServer,
      ];
      // Preserve healthy primary Preview when a sibling server starts on a different port.
      const existingPrimaryStillActive =
        Boolean(this.state.serverUrl) &&
        this.state.serverPort !== null &&
        this.state.serverPort !== port &&
        this.state.activeServers.some(
          (s) =>
            s.port === this.state.serverPort &&
            (!s.projectId || s.projectId === this.activeProjectId) &&
            (!s.sessionEpoch || s.sessionEpoch === this.sessionEpoch),
        );
      const keepExistingPreview =
        existingPrimaryStillActive ||
        devServerManager.shouldPreserveActivePreview(port, this.activeProjectId);
      this.updateState({
        serverUrl: keepExistingPreview ? this.state.serverUrl : url,
        serverPort: keepExistingPreview ? this.state.serverPort : port,
        activeServers: updatedServers,
        startupStage: 'ready',
        previewStatus: keepExistingPreview ? this.state.previewStatus : 'loading',
        error: null,
        runtimeError: null,
      });
      devServerManager.handleServerReady(port, url, this.activeProjectId, this.sessionEpoch);
      webcontainerPerf.recordTiming('server_ready', 0, {
        port,
        url,
        projectId: this.activeProjectId,
      });
      this.diagnostics.record(this.diagnosticAttempt, 'server', 'observed');
    });

    // 2. port: emitted when a port opens or closes
    const unsubPort = container.on('port', (port, type, url) => {
      if (!ownsRuntime()) return;
      console.log(`[WebContainer] Port ${port} ${type}: ${url}`);
      if (type === 'open') {
        if (!this.activeProjectId) return;

        // If this port is currently draining from a previous session, a new 'open' event
        // indicates that the next project has successfully rebound the port.
        // But if the shell is not ready (still busy running prior project's shutdown or command),
        // a late 'open' from the previous process must be discarded.
        if (this.drainingPorts.has(port)) {
          const draining = this.drainingPorts.get(port)!;
          if (draining.sessionEpoch !== this.sessionEpoch || draining.projectId !== this.activeProjectId) {
            const isCurrentProjectStarting =
              this.devServerStartProjectId === this.activeProjectId &&
              (this.devServerStartEpoch === null || this.devServerStartEpoch === this.sessionEpoch);
            const isQuiescent = this.isShellPromptReady || this.checkTerminalPromptReady();
            const isDrainedLongEnough = Date.now() - draining.drainedAt > 1500;

            if (!isQuiescent && !isCurrentProjectStarting && !isDrainedLongEnough) {
              return;
            }
            this.drainingPorts.delete(port);
            this.pendingDrainingCloses.delete(port);
          } else {
            this.drainingPorts.delete(port);
            this.pendingDrainingCloses.delete(port);
          }
        }

        if (
          this.devServerStartEpoch !== null &&
          this.devServerStartEpoch !== this.sessionEpoch
        ) {
          return;
        }
        if (
          this.devServerStartProjectId !== null &&
          this.devServerStartProjectId !== this.activeProjectId
        ) {
          return;
        }

        const newServer: WebContainerServerInfo = {
          port,
          url,
          projectId: this.activeProjectId,
          sessionEpoch: this.sessionEpoch,
        };
        const verifiedOrigin = normalizeOrigin(url);
        if (verifiedOrigin) {
          this.verifiedPreviewOrigins.add(verifiedOrigin);
        }
        const updated = [
          ...this.state.activeServers.filter((s) => s.port !== port),
          newServer,
        ];
        this.updateState({
          activeServers: updated,
          ...(this.state.serverUrl
            ? {}
            : {
                serverUrl: url,
                serverPort: port,
                startupStage: 'ready',
                previewStatus: 'loading',
              }),
        });
      } else if (type === 'close') {
        // If this port has pending draining closes from a prior session, consume it
        const pendingCount = this.pendingDrainingCloses.get(port) ?? 0;
        if (pendingCount > 0) {
          const draining = this.drainingPorts.get(port);
          if (pendingCount === 1) {
            this.pendingDrainingCloses.delete(port);
          } else {
            this.pendingDrainingCloses.set(port, pendingCount - 1);
          }
          this.drainingPorts.delete(port);
          console.log(
            `[WebContainer] Draining port ${port} closed cleanly (consumed pending close)`,
          );
          // A close from the currently stopping server still confirms its stop.
          // Old-project closes must not acknowledge a new project's lifecycle.
          if (draining?.projectId === this.activeProjectId &&
              draining?.sessionEpoch === this.sessionEpoch &&
              devServerManager.getState().status === 'stopping') {
            devServerManager.handlePortClose(port, draining.projectId, draining.sessionEpoch);
          }
          return;
        }

        if (this.drainingPorts.has(port)) {
          this.drainingPorts.delete(port);
          console.log(`[WebContainer] Draining port ${port} closed cleanly`);
          const updated = this.state.activeServers.filter(
            (s) => s.port !== port,
          );
          if (updated.length !== this.state.activeServers.length) {
            this.updateState({ activeServers: updated });
          }
          return;
        }

        const closingServer = this.state.activeServers.find(
          (s) => s.port === port,
        );
        if (
          closingServer &&
          ((closingServer.projectId && closingServer.projectId !== this.activeProjectId) ||
            (closingServer.sessionEpoch && closingServer.sessionEpoch !== this.sessionEpoch))
        ) {
          return;
        }
        if (!closingServer) {
          return;
        }

        const updated = this.state.activeServers.filter((s) => s.port !== port);
        if (updated.length === 0) {
          this.verifiedPreviewOrigins.clear();
        }
        const wasActive = this.state.serverPort === port;
        const nextServer = updated[updated.length - 1] ?? null;
        if (wasActive) {
          this.isDevServerActive = Boolean(nextServer);
          this.updateState({
            serverPort: nextServer ? nextServer.port : null,
            serverUrl: nextServer ? nextServer.url : null,
            activeServers: updated,
            startupStage: nextServer ? 'ready' : 'idle',
            previewStatus: nextServer ? 'loading' : 'idle',
          });
          devServerManager.handlePortClose(port, this.activeProjectId, this.sessionEpoch);
        } else {
          this.updateState({ activeServers: updated });
        }
      }
    });

    // 3. error: runtime error
    const unsubError = container.on('error', (err) => {
      if (!ownsRuntime()) return;
      console.error('[WebContainer] Runtime error:', err);
      this.setStartupStage('error', {
        phase: 'server',
        message: err.message,
        timestamp: Date.now(),
        recoverable: true,
        retryAction: 'restart_server',
      });
    });

    this.eventUnsubscribers.push(unsubServerReady, unsubPort, unsubError);
  }

  /**
   * Boots or recovers the singleton WebContainer instance.
   * Safe to call multiple times concurrently or across Vite HMR cycles.
   */
  public async boot(): Promise<WebContainer> {
    const generation = this.runtimeGeneration;
    await this.runtimeRetirement;
    if (generation !== this.runtimeGeneration) throw new Error('Project changed before boot');
    // 1. Check local instance
    if (
      this.instance &&
      !this.tornDownInstances.has(this.instance) &&
      !(this.instance as unknown as { _tornDown?: boolean })._tornDown
    ) {
      return this.instance;
    }
    if (this.instance) {
      this.instance = null;
    }

    // 2. Check globally shared or static WebContainer._instance (e.g. across HMR)
    const existing = (
      globalThis as unknown as {
        __GBCODER_WEBCONTAINER_INSTANCE__?: WebContainer;
      }
    ).__GBCODER_WEBCONTAINER_INSTANCE__;

    if (
      existing &&
      !this.tornDownInstances.has(existing) &&
      !(existing as unknown as { _tornDown?: boolean })._tornDown
    ) {
      this.instance = existing;
      (
        globalThis as unknown as {
          __GBCODER_WEBCONTAINER_INSTANCE__?: WebContainer;
        }
      ).__GBCODER_WEBCONTAINER_INSTANCE__ = existing;
      this.setupServerListeners(existing);
      this.updateState({ status: 'ready', error: null, runtimeError: null });
      return existing;
    }
    if (existing) {
      (globalThis as unknown as { __GBCODER_WEBCONTAINER_INSTANCE__?: WebContainer | null }).__GBCODER_WEBCONTAINER_INSTANCE__ = null;
    }

    // 3. Check ongoing boot promise locally or on globalThis
    if (this.bootPromise) return this.bootPromise;
    const globalPromise = (globalThis as unknown as {
      __GBCODER_WEBCONTAINER_BOOT_PROMISE__?: Promise<WebContainer> | null;
    }).__GBCODER_WEBCONTAINER_BOOT_PROMISE__;
    if (globalPromise) {
      this.bootPromise = globalPromise;
      return globalPromise;
    }

    if (!this.isSupported()) {
      const code: RuntimeErrorCode =
        typeof SharedArrayBuffer === 'undefined' ? 'unsupported_browser' : 'missing_isolation';
      const msg =
        code === 'unsupported_browser'
          ? 'SharedArrayBuffer is unavailable in this browser. WebContainer cannot boot.'
          : 'Cross-Origin Isolation is not active. WebContainer requires COOP/COEP headers.';
      this.setStartupStage('error', {
        phase: 'boot',
        code,
        category: 'environment_incompatibility',
        message: msg,
        timestamp: Date.now(),
        recoverable: false,
      });
      this.updateState({ status: 'unsupported' });
      throw new Error(msg);
    }

    this.updateState({
      status: 'booting',
      startupStage: 'booting',
      error: null,
      runtimeError: null,
    });
    const diagnosticAttempt = this.diagnosticAttempt;
    const bootStarted = Date.now();
    this.diagnostics.record(diagnosticAttempt, 'boot', 'started');

    const sharedBoot = globalThis as unknown as {
      __GBCODER_WEBCONTAINER_INSTANCE__?: WebContainer | null;
      __GBCODER_WEBCONTAINER_BOOT_PROMISE__?: Promise<WebContainer> | null;
      __GBCODER_WEBCONTAINER_RAW_BOOT_PROMISE__?: Promise<WebContainer> | null;
    };

    // Acquire or reuse the SINGLE underlying SDK boot promise.
    // Never invoke WebContainer.boot() a second time while a prior raw SDK boot is still pending.
    const getOrStartRawSdkBoot = (): Promise<WebContainer> => {
      const existingRaw = this.rawSdkBootPromise ?? sharedBoot.__GBCODER_WEBCONTAINER_RAW_BOOT_PROMISE__;
      if (existingRaw) {
        this.rawSdkBootPromise = existingRaw;
        return existingRaw;
      }

      this.bootCallCount++;
      const originGeneration = generation;
      const rawPromise = WebContainer.boot({ coep: 'require-corp' });
      this.rawSdkBootPromise = rawPromise;
      sharedBoot.__GBCODER_WEBCONTAINER_RAW_BOOT_PROMISE__ = rawPromise;

      // Always observe settlement to prevent unhandled rejections and safely adopt/retire late boots.
      rawPromise.then(
        (resolvedContainer) => {
          const wasTimedOut = this.bootTimedOutPending;
          if (this.rawSdkBootPromise === rawPromise) {
            this.rawSdkBootPromise = null;
          }
          if (sharedBoot.__GBCODER_WEBCONTAINER_RAW_BOOT_PROMISE__ === rawPromise) {
            sharedBoot.__GBCODER_WEBCONTAINER_RAW_BOOT_PROMISE__ = null;
          }
          this.bootTimedOutPending = false;

          // If generation changed (project switched/torn down) or a different healthy instance exists, retire cleanly.
          if (originGeneration !== this.runtimeGeneration) {
            this.tornDownInstances.add(resolvedContainer);
            try {
              resolvedContainer.teardown();
            } catch {
              // ignore late teardown error
            }
            return;
          }
          if (
            this.instance &&
            this.instance !== resolvedContainer &&
            !this.tornDownInstances.has(this.instance)
          ) {
            this.tornDownInstances.add(resolvedContainer);
            try {
              resolvedContainer.teardown();
            } catch {
              // ignore duplicate late instance teardown error
            }
            return;
          }

          // Adopt late resolution after timeout without creating a second instance.
          if (wasTimedOut && !this.instance) {
            this.instance = resolvedContainer;
            this.isExplicitlyTornDown = false;
            this.lastBootDurationMs = Date.now() - bootStarted;
            sharedBoot.__GBCODER_WEBCONTAINER_INSTANCE__ = resolvedContainer;
            this.setupServerListeners(resolvedContainer);
            this.diagnostics.record(diagnosticAttempt, 'boot', 'succeeded', {
              durationMs: this.lastBootDurationMs,
            });
            this.updateState({
              status: 'ready',
              startupStage: 'runtime_ready',
              error: null,
              runtimeError: null,
            });
          }
        },
        () => {
          // Real SDK rejection clears the raw boot slot so the next retry starts fresh.
          if (this.rawSdkBootPromise === rawPromise) {
            this.rawSdkBootPromise = null;
          }
          if (sharedBoot.__GBCODER_WEBCONTAINER_RAW_BOOT_PROMISE__ === rawPromise) {
            sharedBoot.__GBCODER_WEBCONTAINER_RAW_BOOT_PROMISE__ = null;
          }
          this.bootTimedOutPending = false;
        }
      );

      return rawPromise;
    };

    const doBoot = async () => {
      const BOOT_TIMEOUT_MS = 90000;
      let bootTimer: ReturnType<typeof setTimeout> | null = null;
      const rawPromise = getOrStartRawSdkBoot();
      try {
        const container = await Promise.race([
          rawPromise,
          new Promise<never>((_, reject) => {
            bootTimer = setTimeout(() => {
              reject(new Error(`WebContainer.boot timed out after ${BOOT_TIMEOUT_MS}ms`));
            }, BOOT_TIMEOUT_MS);
          }),
        ]);
        if (bootTimer) clearTimeout(bootTimer);
        if (generation !== this.runtimeGeneration) {
          this.tornDownInstances.add(container);
          try {
            container.teardown();
          } catch {
            // ignore teardown error on stale generation
          }
          throw new Error('Project changed during boot; runtime retired');
        }
        this.instance = container;
        this.isExplicitlyTornDown = false;
        this.bootTimedOutPending = false;
        this.lastBootDurationMs = Date.now() - bootStarted;
        this.diagnostics.record(diagnosticAttempt, 'boot', 'succeeded', {
          durationMs: this.lastBootDurationMs,
        });
        sharedBoot.__GBCODER_WEBCONTAINER_INSTANCE__ = container;
        this.setupServerListeners(container);
        this.updateState({ status: 'ready', error: null, runtimeError: null });
        return container;
      } catch (err) {
        if (bootTimer) clearTimeout(bootTimer);
        if (generation !== this.runtimeGeneration) throw err;
        const message = err instanceof Error ? err.message : String(err);
        // Seamlessly recover if another caller or hot-reload already booted WebContainer
        if (
          message.includes('Only a single WebContainer instance can be booted')
        ) {
          const recovered =
            (WebContainer as unknown as { _instance?: WebContainer })._instance ??
            sharedBoot.__GBCODER_WEBCONTAINER_INSTANCE__;
          if (recovered && !this.tornDownInstances.has(recovered) && !(recovered as unknown as { _tornDown?: boolean })._tornDown) {
            this.instance = recovered;
            this.bootTimedOutPending = false;
            sharedBoot.__GBCODER_WEBCONTAINER_INSTANCE__ = recovered;
            this.setupServerListeners(recovered);
            this.updateState({
              status: 'ready',
              error: null,
              runtimeError: null,
            });
            return recovered;
          }
        }

        const classified = classifyBootError(err);
        if (classified.code === 'boot_timeout') {
          this.bootTimedOutPending = true;
        }
        this.lastBootDurationMs = Date.now() - bootStarted;
        console.error('[WebContainer] Failed to boot:', err);
        this.setStartupStage('error', {
          phase: 'boot',
          code: classified.code,
          category: classified.category,
          message: `Failed to boot WebContainer: ${message}`,
          details: classified.hint,
          requiresReloadHint: classified.requiresReloadHint,
          timestamp: Date.now(),
          recoverable: classified.recoverable,
          retryAction: 'reboot_container',
        });
        // Clear the outer waiter promise so Retry can coalesce onto rawSdkBootPromise (if still pending)
        // or launch a fresh SDK boot (if rawSdkBootPromise rejected).
        this.bootPromise = null;
        sharedBoot.__GBCODER_WEBCONTAINER_BOOT_PROMISE__ = null;
        throw err;
      }
    };

    this.bootPromise = doBoot();
    sharedBoot.__GBCODER_WEBCONTAINER_BOOT_PROMISE__ = this.bootPromise;

    return this.bootPromise;
  }

  /**
   * Safely clears all files and directories in the WebContainer root virtual filesystem
   * to ensure strict workspace isolation between projects.
   */
  public async clearWorkspace(): Promise<void> {
    const container = this.getInstance();
    if (!container) return;
    try {
      const entries = await container.fs.readdir('.');
      for (const entry of entries) {
        try {
          await container.fs.rm(entry, { recursive: true });
        } catch {
          // ignore individual entry rm errors
        }
      }
    } catch (err) {
      console.warn('[WebContainer] clearWorkspace error:', err);
    }
  }

  /**
   * Mounts all project files into the WebContainer virtual file system.
   */
  public async mountProject(
    files: ProjectFile[],
    dependencies?: Record<string, string>,
    projectType?: ProjectType,
    targetProjectId?: string,
    targetEpoch?: number,
  ): Promise<boolean> {
    if (!files || files.length === 0) return false;

    const targetProject = targetProjectId ?? this.activeProjectId;
    const targetGen = targetEpoch ?? this.sessionEpoch;

    // Chain onto current mount operation so concurrent mount calls are strictly serialized
    const previousMount = this.mountQueue;
    let releaseMountLock: () => void = () => {};
    this.mountQueue = new Promise<void>((resolve) => {
      releaseMountLock = resolve;
    });

    const isStale = () => {
      if (targetProject && this.activeProjectId && this.activeProjectId !== targetProject) {
        return true;
      }
      if (targetEpoch !== undefined && this.sessionEpoch !== targetGen) {
        return true;
      }
      return false;
    };

    try {
      await previousMount.catch(() => {});

      // Stale mount guard 1: verify project identity before progressing
      if (isStale()) {
        console.warn(
          `[WebContainer] Discarded stale mount for project "${targetProject}" - active project is now "${this.activeProjectId}"`,
        );
        if (this.state.startupStage === 'mounting_files') {
          this.updateState({ startupStage: 'runtime_ready' });
        }
        return false;
      }

      this.updateState({ startupStage: 'mounting_files' });
      if (targetProject) {
        this.activeProjectId = targetProject;
        this.state.activeProjectId = targetProject;
      }

      // Barrier: ensure any in-flight writes have settled before mounting files
      const settled = await this.fileSyncCoordinator.barrier();
      if (!settled) {
        const errMsg = 'WebContainer filesystem barrier timeout: previous writes failed to settle';
        console.error(`[WebContainer] ${errMsg}`);
        this.setStartupStage('error', {
          phase: 'mount',
          message: errMsg,
          timestamp: Date.now(),
          recoverable: true,
          retryAction: 'reboot_container',
        });
        throw new Error(errMsg);
      }

      // Stale mount guard 2: verify project scope after barrier
      if (isStale()) {
        console.warn(
          `[WebContainer] Discarded stale mount after barrier for project "${targetProject}"`,
        );
        if (this.state.startupStage === 'mounting_files') {
          this.updateState({ startupStage: 'runtime_ready' });
        }
        return false;
      }

      const endSerialization = webcontainerPerf.startTimer(
        'project_serialization',
      );
      const tree = filesToFileSystemTree(files, dependencies, projectType);
      endSerialization({ fileCount: files.length });

      // Stale mount guard 3: verify project scope before mutating container filesystem
      if (isStale()) {
        console.warn(
          `[WebContainer] Discarded stale mount before container.mount for project "${targetProject}"`,
        );
        if (this.state.startupStage === 'mounting_files') {
          this.updateState({ startupStage: 'runtime_ready' });
        }
        return false;
      }

      const endMount = webcontainerPerf.startTimer('filesystem_mount');
      const container = await this.boot();

      // Stale mount guard 4: verify project scope after boot() completes
      if (isStale()) {
        console.warn(
          `[WebContainer] Discarded stale mount after boot() for project "${targetProject}"`,
        );
        if (this.state.startupStage === 'mounting_files') {
          this.updateState({ startupStage: 'runtime_ready' });
        }
        return false;
      }

      const diagnosticAttempt = this.diagnosticAttempt;
      const mountStarted = Date.now();
      this.diagnostics.record(diagnosticAttempt, 'mount', 'started');

      // Project isolation: if switching projects, clear old VFS files before mounting new tree
      const resolvedTargetProject = targetProject || this.activeProjectId;
      if (
        this.lastMountedProjectId &&
        (!resolvedTargetProject || this.lastMountedProjectId !== resolvedTargetProject)
      ) {
        console.log(`[WebContainer] Isolating workspace: clearing stale files from project "${this.lastMountedProjectId}"`);
        await this.clearWorkspace();
      }
      this.lastMountedProjectId = resolvedTargetProject;

      await container.mount(tree);

      // Stale mount guard 5: verify project scope after container.mount() completes
      if (isStale()) {
        console.warn(
          `[WebContainer] Discarded stale mount after container.mount() for project "${targetProject}"`,
        );
        if (this.state.startupStage === 'mounting_files') {
          this.updateState({ startupStage: 'runtime_ready' });
        }
        return false;
      }

      const hasUserNpmrc = files.some(
        (f) => (f.path || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() === '.npmrc',
      );
      if (!hasUserNpmrc) {
        try {
          await container.fs.writeFile('.npmrc', OPTIMIZED_NPMRC);
        } catch {
          // ignore
        }
      }
      this.mountedGeneration = this.runtimeGeneration;
      endMount();
      this.diagnostics.record(diagnosticAttempt, 'mount', 'succeeded', {
        durationMs: Date.now() - mountStarted,
      });
      this.updateState({
        startupStage: 'runtime_ready',
        status: 'ready',
        error: null,
        runtimeError: null,
      });
      return true;
    } catch (err) {
      if (isStale()) return false;
      const msg = err instanceof Error ? err.message : String(err);
      this.setStartupStage('error', {
        phase: 'mount',
        message: `Failed to mount project files: ${msg}`,
        timestamp: Date.now(),
        recoverable: true,
        retryAction: 'reboot_container',
      });
      return false;
    } finally {
      releaseMountLock();
    }
  }

  /**
   * Retrieves the current installed manifest fingerprint, if any.
   */
  public getInstalledFingerprint(): string | null {
    const owner = this.installedOwner;
    return owner &&
      owner.projectId === this.activeProjectId &&
      owner.generation === this.runtimeGeneration &&
      owner.instance === this.instance
      ? this.installedManifestFingerprint
      : null;
  }

  /**
   * Checks whether dependencies are installed and match the current project.
   * If project files are provided, delegates to needsDependencyInstall to verify fingerprint.
   * If called without arguments, verifies that node_modules exists AND a verified install
   * was completed for the active container/epoch.
   */
  public async isDependenciesInstalled(
    files?: ProjectFile[],
    extraDependencies?: Record<string, string>,
    projectType?: ProjectType,
  ): Promise<boolean> {
    if (!this.instance) return false;
    if (files && files.length > 0) {
      const check = await this.needsDependencyInstall(files, extraDependencies, projectType);
      return !check.needsInstall;
    }
    try {
      const entries = await this.instance.fs.readdir('node_modules');
      const hasEntries = Array.isArray(entries) && entries.some((name) => !name.startsWith('.'));
      if (!hasEntries) return false;
      return this.installedManifestFingerprint !== null;
    } catch {
      return false;
    }
  }

  /**
   * Checks whether node_modules exists at a specific target/workspace root in the active WebContainer.
   * Used by FEATURE-013 dependency sync to verify real filesystem presence instead of trusting stale fingerprints.
   */
  public async hasNodeModulesAtRoot(workspaceRoot = ''): Promise<boolean> {
    if (!this.instance) return false;
    const cleanRoot = workspaceRoot.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    const nmPath = cleanRoot ? `${cleanRoot}/node_modules` : 'node_modules';
    try {
      const entries = await this.instance.fs.readdir(nmPath);
      return Array.isArray(entries) && entries.some((name) => !name.startsWith('.'));
    } catch {
      return false;
    }
  }

  public async verifyInstalledDependencies(
    workspaceRoot: string,
    files: ProjectFile[],
    extraDependencies?: Record<string, string>,
  ) {
    const owner = this.captureStartupOwner();
    const container = this.instance;
    const check = await verifyInstalledDependencyScope({
      workspaceRoot, files, extraDependencies,
      readFile: async (path) => {
        if (!container || !this.isStartupOwner(owner)) return null;
        try { return await container.fs.readFile(path, 'utf-8'); } catch { return null; }
      },
    });
    if (!this.isStartupOwner(owner)) return { ...check, installed: false, reason: 'Runtime generation changed during verification' };
    return check;
  }

  public subscribePackageProcesses(listener: (event: PackageProcessEvent) => void): () => void {
    packageProcessListeners.add(listener);
    return () => { packageProcessListeners.delete(listener); };
  }

  /**
   * Dedicated, observable package manager installation process execution.
   * Spawns real container process, captures exit codes, streams logs, and handles cancellation.
   */
  public async installDependencies(options: {
    command?: string;
    args?: string[];
    cwd?: string;
    ignoreScripts?: boolean;
    onOutput?: (chunk: string) => void;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {}): Promise<{ ok: boolean; exitCode: number; error?: string }> {
    const trustCheck = runtimeTrustRegistry.canExecute(this.activeProjectId);
    if (!trustCheck.allowed) {
      const errMsg = trustCheck.reason || 'Execution blocked until repository is trusted.';
      return { ok: false, exitCode: -1, error: errMsg };
    }

    const container = await this.boot();
    if (!container) {
      const errMsg = 'WebContainer runtime is unavailable. Cannot install dependencies.';
      this.setStartupStage('error', {
        phase: 'install',
        message: errMsg,
        timestamp: Date.now(),
        recoverable: true,
        retryAction: 'reboot_container',
      });
      return { ok: false, exitCode: -1, error: errMsg };
    }

    const owner = this.captureStartupOwner();
    const pkgManager = options.command || 'npm';
    const rawArgs = options.args || getPackageManagerInstallArgs(pkgManager as 'npm' | 'pnpm' | 'yarn');
    const installArgs = [...rawArgs];
    if (options.ignoreScripts && !installArgs.includes('--ignore-scripts')) {
      installArgs.push('--ignore-scripts');
    }
    const cwd = (options.cwd || '/').replace(/\\/g, '/').replace(/\/+/g, '/') || '/';
    const timeoutMs = options.timeoutMs ?? 300000;

    // Wait for any prior install in this container to settle so sequential/conflicting installs
    // never race (deduplicating only when same owner AND identical cwd+command+args).
    const priorInstall = this.currentInstallPromise;

    const resolveProjectTerminalId = (): string | null => {
      const activeId = terminalSessionManager.getActiveSessionId();
      if (activeId) {
        const active = terminalSessionManager.getSession(activeId);
        if (active && !active.isDisposed && (!owner.projectId || active.projectId === owner.projectId)) {
          return active.id;
        }
      }
      if (owner.projectId) {
        const projectSessions = terminalSessionManager.getSessionsForProject(owner.projectId);
        if (projectSessions.length > 0) return projectSessions[0].id;
      }
      return null;
    };

    const emitInstallOutput = (chunk: string) => {
      if (options.onOutput) options.onOutput(chunk);
      if (!this.isStartupOwner(owner)) return;
      const targetTermId = resolveProjectTerminalId();
      if (targetTermId) {
        terminalSessionManager.pushSystemOutput(targetTermId, chunk);
      }
    };

    const signature = `${cwd}::${pkgManager}::${installArgs.join(' ')}`;
    const runInstall = async (): Promise<{ ok: boolean; exitCode: number; error?: string }> => {
      if (priorInstall) {
        await priorInstall.catch(() => {});
      }
      try {
        await container.fs.rm('/home/.npm', { recursive: true }).catch(() => {});
      } catch {}

      if (!this.isStartupOwner(owner) || options.signal?.aborted) {
        return { ok: false, exitCode: -1, error: 'Project switched before install started' };
      }

      this.setStartupStage('installing');
      this.diagnostics.record(this.diagnosticAttempt, 'install', 'started');

      const startMsg = `\r\n\x1b[36m[GB Coder] Running ${pkgManager} ${installArgs.join(' ')}...\x1b[0m\r\n`;
      emitInstallOutput(startMsg);

      let installProcess: WebContainerProcess;
      try {
        installProcess = await container.spawn(pkgManager, installArgs, { cwd });
        this.currentInstallProcess = installProcess;
      } catch (err) {
        const errMsg = `Failed to spawn ${pkgManager}: ${(err as Error)?.message || String(err)}`;
        this.diagnostics.record(this.diagnosticAttempt, 'install', 'failed', { code: 'UNKNOWN' });
        if (this.isStartupOwner(owner)) {
          this.setStartupStage('error', {
            phase: 'install',
            message: errMsg,
            timestamp: Date.now(),
            recoverable: true,
            retryAction: 'retry_install',
          });
        }
        return { ok: false, exitCode: -1, error: errMsg };
      }

      let timedOut = false;
      let timeoutReason = 'overall limit';
      const maxTimer = setTimeout(() => {
        timedOut = true;
        timeoutReason = `${Math.round(timeoutMs / 1000)}s limit`;
        try {
          installProcess.kill();
        } catch {}
      }, timeoutMs);

      const idleLimitMs = Math.min(120_000, timeoutMs);
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      const bumpIdleTimer = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          timedOut = true;
          timeoutReason = `${Math.round(idleLimitMs / 1000)}s inactivity stall`;
          try {
            installProcess.kill();
          } catch {}
        }, idleLimitMs);
      };
      bumpIdleTimer();

      let installTail = '';
      void installProcess.output.pipeTo(
        new WritableStream({
          write: (chunk: string) => {
            bumpIdleTimer();
            installTail = (installTail + chunk).slice(-4000);
            emitInstallOutput(chunk);
          },
        }),
      ).catch(() => {});

      const abortInstall = () => { try { installProcess.kill(); } catch { /* Already exited. */ } };
      options.signal?.addEventListener('abort', abortInstall, { once: true });
      if (options.signal?.aborted) abortInstall();

      const clearAllTimers = () => {
        options.signal?.removeEventListener('abort', abortInstall);
        clearTimeout(maxTimer);
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
      };

      try {
        const exitCode = await installProcess.exit;
        clearAllTimers();
        if (this.currentInstallProcess === installProcess) {
          this.currentInstallProcess = null;
        }

        if (!this.isStartupOwner(owner)) {
          return { ok: false, exitCode: -1, error: 'Project switched during install' };
        }

        if (timedOut) {
          const timeoutMsg = `Dependency installation exceeded ${timeoutReason}. Check network connectivity or retry installation.`;
          this.setStartupStage('error', {
            phase: 'install',
            message: timeoutMsg,
            timestamp: Date.now(),
            recoverable: true,
            retryAction: 'retry_install',
          });
          return { ok: false, exitCode: -1, error: timeoutMsg };
        }

        if (options.signal?.aborted) return { ok: false, exitCode: -1, error: 'Installation cancelled' };
        if (exitCode === 0) {
          const successMsg = `\r\n\x1b[32m[GB Coder] Dependencies installed successfully.\x1b[0m\r\n`;
          emitInstallOutput(successMsg);
          this.diagnostics.record(this.diagnosticAttempt, 'install', 'succeeded');
          return { ok: true, exitCode: 0 };
        } else {
          const isNetworkErr = /\b(EAI_AGAIN|ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|network)\b/i.test(installTail);
          const failMsg = `\r\n\x1b[31m[GB Coder] ${pkgManager} install exited with code ${exitCode}.\x1b[0m\r\n`;
          emitInstallOutput(failMsg);
          this.diagnostics.record(this.diagnosticAttempt, 'install', 'failed', { exitCode });
          this.setStartupStage('error', {
            phase: 'install',
            message: isNetworkErr
              ? `Network failure during ${pkgManager} install (exit ${exitCode}). Check connection and retry installation.`
              : `${pkgManager} install exited with code ${exitCode}. Check terminal logs for package errors.`,
            timestamp: Date.now(),
            recoverable: true,
            retryAction: 'retry_install',
          });
          return { ok: false, exitCode, error: `Process exited with code ${exitCode}` };
        }
      } catch (err) {
        clearAllTimers();
        if (this.currentInstallProcess === installProcess) {
          this.currentInstallProcess = null;
        }
        const errMsg = (err as Error)?.message || String(err);
        if (this.isStartupOwner(owner)) {
          this.setStartupStage('error', {
            phase: 'install',
            message: `Dependency install error: ${errMsg}`,
            timestamp: Date.now(),
            recoverable: true,
            retryAction: 'retry_install',
          });
        }
        return { ok: false, exitCode: -1, error: errMsg };
      }
    };

    const installPromise = runInstall().finally(() => {
      if (this.currentInstallPromise === installPromise) {
        this.currentInstallPromise = null;
        this.currentInstallOwner = null;
        this.currentInstallSignature = null;
      }
    });

    this.currentInstallOwner = owner;
    this.currentInstallSignature = signature;
    this.currentInstallPromise = installPromise;

    return installPromise;
  }

  /**
   * Whether the project's own files declare root npm metadata.
   *
   * Automatic install/dev-server dispatch is gated on this: a project without
   * its own root package.json stays idle (no invented manifest, no npm work), while
   * explicit manual terminal commands keep working against the booted shell.
   * Nested package.json (e.g. in packages/app/package.json) does NOT trigger root auto-start.
   */
  public hasNpmManifest(
    files: ProjectFile[],
    dependencies?: Record<string, string>,
    _projectType?: ProjectType,
  ): boolean {
    const hasExplicit = (files || []).some((f) =>
      (f.path || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() === 'package.json',
    );
    if (hasExplicit) return true;
    if (dependencies && Object.keys(dependencies).length > 0) return true;
    return false;
  }

  /**
   * Whether the project declares any nested npm manifests (e.g. in a monorepo).
   */
  public hasNestedNpmManifest(files: ProjectFile[]): boolean {
    return files.some((f) => {
      const clean = (f.path || '').replace(/^\/+/, '').toLowerCase();
      return clean !== 'package.json' && clean.endsWith('/package.json');
    });
  }

  /**
   * Verifies if dependency installation is needed based on container runtime state and manifest fingerprint.
   * Prevents redundant `npm install` cycles when reopening the same project with unchanged dependencies.
   */
  public async needsDependencyInstall(
    files: ProjectFile[],
    extraDependencies?: Record<string, string>,
    projectType?: ProjectType,
    workspaceRoot = '',
  ): Promise<{ needsInstall: boolean; reason: string; fingerprint: string }> {
    const verified = await this.verifyInstalledDependencies(workspaceRoot, files, extraDependencies);
    return {
      needsInstall: !verified.installed,
      reason: verified.reason,
      fingerprint: computeDependencyFingerprint(files, extraDependencies, projectType),
    };
  }

  private async legacyNeedsDependencyInstall(
    files: ProjectFile[],
    extraDependencies?: Record<string, string>,
    projectType?: ProjectType,
  ): Promise<{ needsInstall: boolean; reason: string; fingerprint: string }> {
    const endTimer = webcontainerPerf.startTimer('manifest_detection');
    const fingerprint = computeDependencyFingerprint(
      files,
      extraDependencies,
      projectType,
    );
    const owner = this.captureStartupOwner();
    const decision = (
      reason:
        | 'unbooted'
        | 'missing_node_modules'
        | 'fingerprint_mismatch'
        | 'owner_mismatch'
        | 'cached_verified',
    ) =>
      this.diagnostics.record(this.diagnosticAttempt, 'decision', 'observed', {
        reason,
      });

    if (!this.instance) {
      decision('unbooted');
      endTimer({ needsInstall: true, reason: 'unbooted' });
      return {
        needsInstall: true,
        reason: 'WebContainer instance is not yet booted',
        fingerprint,
      };
    }

    // Check actual runtime presence of node_modules in virtual filesystem
    const hasNodeModules = await this.isDependenciesInstalled();
    if (!this.isStartupOwner(owner))
      return {
        needsInstall: true,
        reason: 'Project/runtime changed during dependency check',
        fingerprint,
      };
    if (!hasNodeModules) {
      decision('missing_node_modules');
      endTimer({ needsInstall: true, reason: 'missing_node_modules' });
      return {
        needsInstall: true,
        reason: 'node_modules directory is missing in container virtual filesystem',
        fingerprint,
      };
    }

    // If node_modules exists, check if the installed manifest matches current project
    if (this.getInstalledFingerprint() !== fingerprint) {
      decision(
        this.installedManifestFingerprint === fingerprint
          ? 'owner_mismatch'
          : 'fingerprint_mismatch',
      );
      endTimer({ needsInstall: true, reason: 'fingerprint_mismatch' });
      return {
        needsInstall: true,
        reason: 'Project dependencies or lockfile have changed',
        fingerprint,
      };
    }

    endTimer({ needsInstall: false, reason: 'cached_and_verified' });
    decision('cached_verified');
    return {
      needsInstall: false,
      reason: 'Dependencies already installed and verified in active container',
      fingerprint,
    };
  }

  /**
   * Records that installation completed successfully for a given fingerprint.
   */
  public recordInstallComplete(
    fingerprint: string,
    owner = this.captureStartupOwner(),
  ): boolean {
    if ((this.instance && !owner.instance) || !this.isStartupOwner(owner)) return false;
    this.installedManifestFingerprint = fingerprint;
    this.installedOwner = owner;
    return true;
  }

  /**
   * Invalidates the dependency cache fingerprint (e.g. on container reset or file deletion).
   */
  public invalidateDependencyCache(): void {
    this.installedManifestFingerprint = null;
    this.installedOwner = null;
  }

  /**
   * Reads package.json content directly from the WebContainer virtual filesystem.
   */
  public async readPackageJson(): Promise<string | null> {
    if (!this.instance) return null;
    try {
      return await this.instance.fs.readFile('package.json', 'utf-8');
    } catch {
      return null;
    }
  }

  /**
   * Computes deterministic dependency fingerprint from manifest and lockfiles.
   */
  public computeDependencyFingerprint(
    files: ProjectFile[],
    extraDependencies?: Record<string, string>,
    projectType?: ProjectType,
  ): string {
    return computeDependencyFingerprint(files, extraDependencies, projectType);
  }

  /**
   * Returns the current file sync scope token so delayed operations can detect
   * project switches including A -> B -> A transitions.
   */
  public getFileSyncScope(): {
    projectId: string | null;
    scopeVersion: number;
    sessionEpoch: number;
  } {
    return {
      projectId: this.activeProjectId,
      scopeVersion: this.fileSyncCoordinator.getScopeVersion(),
      sessionEpoch: this.sessionEpoch,
    };
  }

  /**
   * Writes a single file to the WebContainer filesystem.
   * Debounced (200ms) and serialized through FileSyncCoordinator to eliminate write races.
   * Rejects stale writes whose originating projectId or scopeVersion no longer matches.
   */
  public async syncFile(
    path: string,
    content: string,
    projectId?: string,
    expectedScopeVersion?: number,
  ): Promise<void> {
    const activeScopeVersion = this.fileSyncCoordinator.getScopeVersion();
    if (projectId !== undefined && this.activeProjectId !== null && projectId !== this.activeProjectId) {
      console.warn(
        `[webcontainerService] Dropped stale syncFile path=${path} projectId=${projectId} activeProjectId=${this.activeProjectId}`,
      );
      return;
    }
    if (expectedScopeVersion !== undefined && expectedScopeVersion !== activeScopeVersion) {
      console.warn(
        `[webcontainerService] Dropped stale syncFile path=${path} expectedScopeVersion=${expectedScopeVersion} activeScopeVersion=${activeScopeVersion}`,
      );
      return;
    }
    webcontainerWatcher.markInternallySynced(path, content);
    this.fileSyncCoordinator.queueSync(
      path,
      content,
      projectId ?? this.activeProjectId,
      expectedScopeVersion,
    );
  }

  public getInstance(): WebContainer | null {
    return (
      this.instance ??
      (globalThis as unknown as { __GBCODER_WEBCONTAINER_INSTANCE__?: WebContainer })
        .__GBCODER_WEBCONTAINER_INSTANCE__ ??
      null
    );
  }

  /**
   * Reads a file directly from the WebContainer filesystem.
   */
  public async readFile(path: string): Promise<string> {
    const cleanPath = path.replace(/\\/g, '/').replace(/^\/+/, '').trim();
    let container = this.getInstance();
    if (!container) {
      const pendingBoot =
        this.bootPromise ??
        (globalThis as unknown as { __GBCODER_WEBCONTAINER_BOOT_PROMISE__?: Promise<WebContainer> })
          .__GBCODER_WEBCONTAINER_BOOT_PROMISE__;
      if (pendingBoot) {
        try {
          container = await pendingBoot;
        } catch {
          container = null;
        }
      }
    }

    if (!container) {
      throw new WebContainerWriteError(
        'RUNTIME_UNAVAILABLE',
        'WebContainer runtime is not booted or unavailable. Read cannot be completed.',
        cleanPath,
      );
    }
    return await container.fs.readFile(cleanPath, 'utf-8');
  }

  /**
   * Writes directly to the WebContainer filesystem immediately.
   * Enforces strict failure semantics: throws WebContainerWriteError if
   * runtime is unavailable, project is mismatched, path is invalid, or VFS write fails.
   */
  public async writeFile(path: string, content: string | Uint8Array, projectId?: string): Promise<void> {
    if (!path || typeof path !== 'string' || path.trim() === '') {
      throw new WebContainerWriteError(
        'INVALID_PATH',
        'Cannot write to empty or invalid path',
        path || '',
        projectId,
      );
    }

    const cleanPath = path.replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (cleanPath.startsWith('../') || cleanPath.includes('/../')) {
      throw new WebContainerWriteError(
        'INVALID_PATH',
        `Path traversal forbidden: "${cleanPath}"`,
        cleanPath,
        projectId,
      );
    }

    if (projectId && this.activeProjectId && projectId !== this.activeProjectId) {
      throw new WebContainerWriteError(
        'WRONG_PROJECT',
        `Write rejected: target projectId "${projectId}" does not match active projectId "${this.activeProjectId}"`,
        cleanPath,
        projectId,
      );
    }

    let container = this.getInstance();
    if (!container) {
      const pendingBoot =
        this.bootPromise ??
        (globalThis as unknown as { __GBCODER_WEBCONTAINER_BOOT_PROMISE__?: Promise<WebContainer> })
          .__GBCODER_WEBCONTAINER_BOOT_PROMISE__;
      if (pendingBoot) {
        try {
          container = await pendingBoot;
        } catch {
          container = null;
        }
      }
    }

    if (!container) {
      throw new WebContainerWriteError(
        'RUNTIME_UNAVAILABLE',
        'WebContainer runtime is not booted or unavailable. Write cannot be completed.',
        cleanPath,
        projectId,
      );
    }

    const dirIndex = cleanPath.lastIndexOf('/');
    if (dirIndex !== -1) {
      const dir = cleanPath.slice(0, dirIndex);
      try {
        await container.fs.mkdir(dir, { recursive: true });
      } catch (err: unknown) {
        if ((err as { code?: string })?.code !== 'EEXIST') {
          throw new WebContainerWriteError(
            'FILESYSTEM_WRITE_FAILED',
            `Failed to create directory "${dir}": ${(err as Error)?.message || 'unknown error'}`,
            cleanPath,
            projectId,
            err,
          );
        }
      }
    }

    try {
      const payload =
        typeof content === 'string' && isBinaryFilePath(cleanPath)
          ? decodeBinaryContent(content, cleanPath)
          : content;
      await container.fs.writeFile(cleanPath, payload);
      console.log('[webcontainerService] writeFile finished for:', cleanPath);
    } catch (err: unknown) {
      throw new WebContainerWriteError(
        'FILESYSTEM_WRITE_FAILED',
        `Failed to write file "${cleanPath}" to WebContainer: ${(err as Error)?.message || 'unknown error'}`,
        cleanPath,
        projectId,
        err,
      );
    }
  }

  /**
   * Flushes all pending debounced writes immediately.
   * Used prior to navigation, project switching, or backups.
   */
  public async flushFileSync(): Promise<FlushResult> {
    return this.fileSyncCoordinator.flush();
  }

  /**
   * Waits for any currently in-flight writes to settle to virtual disk.
   */
  public async barrierFileSync(timeoutMs?: number): Promise<boolean> {
    return this.fileSyncCoordinator.barrier(timeoutMs);
  }

  /**
   * Removes a file from the WebContainer filesystem, cancelling any pending debounced writes for it.
   */
  public async deleteFile(path: string, timeoutMs?: number): Promise<void> {
    const cleanPath = path.replace(/^\/+/, '').replace(/\/+$/, '');
    if (!cleanPath || cleanPath.includes('\\') || cleanPath.split('/').some((part) => !part || part === '.' || part === '..')) {
      throw new Error('Invalid delete path');
    }
    const project = this.activeProjectId;
    const epoch = this.sessionEpoch;
    const container = this.instance;
    const assertOwner = () => {
      if (project !== this.activeProjectId || epoch !== this.sessionEpoch || container !== this.instance) {
        throw new Error('Project changed during delete');
      }
    };
    const previousMount = this.mountQueue;
    let release: () => void = () => {};
    this.mountQueue = new Promise<void>((resolve) => { release = resolve; });
    try {
      await previousMount;
      assertOwner();
      await this.fileSyncCoordinator.handleDelete(
        cleanPath,
        timeoutMs,
        async (cleanPath) => {
        assertOwner();
        if (container) await container.fs.rm(cleanPath, { recursive: true });
        assertOwner();
      },
      );
    } finally {
      release();
    }
  }

  /**
   * Renames a file or directory in the WebContainer virtual filesystem.
   *
   * Serialize against mounts, pause affected writes, and remap pending edits only
   * after a successful physical move. Cross-device copies retain the whole source
   * until copying completes; other native errors propagate without fallback.
   */
  public async renameFile(
    oldPath: string,
    newPath: string,
    timeoutMs?: number,
  ): Promise<void> {
    const cleanOld = oldPath.replace(/^\/+/, '').replace(/\/+$/, '');
    const cleanNew = newPath.replace(/^\/+/, '').replace(/\/+$/, '');
    const safePath = (p: string) => p.length > 0 && !p.includes('\\') &&
      !p.split('/').some((part) => !part || part === '.' || part === '..');
    if (!safePath(cleanOld) || !safePath(cleanNew) || cleanNew.startsWith(`${cleanOld}/`)) {
      throw new Error('Invalid rename path');
    }
    if (cleanOld === cleanNew) return;
    const project = this.activeProjectId;
    const epoch = this.sessionEpoch;
    const container = this.instance;
    const assertOwner = () => {
      if (project !== this.activeProjectId || epoch !== this.sessionEpoch || container !== this.instance) {
        throw new Error('Project changed during rename');
      }
    };
    const previousMount = this.mountQueue;
    let release: () => void = () => {};
    this.mountQueue = new Promise<void>((resolve) => { release = resolve; });
    try {
      await previousMount;
      assertOwner();
      await this.fileSyncCoordinator.handleRename(
        cleanOld,
        cleanNew,
        timeoutMs,
        container
          ? async () => {
              assertOwner();
              if (!container) return; // Unbooted editors still rename their authoritative project state.
              const parent = cleanNew.includes('/') ? cleanNew.slice(0, cleanNew.lastIndexOf('/')) : '.';
              if (parent !== '.') await container.fs.mkdir(parent, { recursive: true });
              assertOwner();
              const entries = await container.fs.readdir(parent);
              assertOwner();
              if (
                entries.some(
                  (name) => name.toLowerCase() === cleanNew.split('/').pop()!.toLowerCase(),
                )
              ) {
                throw new Error(
                  `Rename destination already exists: ${cleanNew}`,
                );
              }
              try {
          await container.fs.rename(cleanOld, cleanNew);
        } catch (error) {
                const code = (error as { code?: string })?.code;
                if (code !== 'EXDEV' && !(error instanceof Error && error.message.startsWith('EXDEV:'))) throw error;
                assertOwner();
                await this.copyRenameSource(
                  container,
                  cleanOld,
                  cleanNew,
                  assertOwner,
                );
                assertOwner();
                // Only the complete source tree is removed, after every copy succeeded.
                await container.fs.rm(cleanOld, { recursive: true });
              }
              assertOwner();
            }
          : undefined,
      );
    } finally {
      release();
    }
  }

  /**
   * Copy without deleting any source entry. A failed copy can leave a partial
   * destination, but the source is intact and retry cannot overwrite that destination.
   */
  private async copyRenameSource(
    container: WebContainer, cleanOld: string, cleanNew: string, assertOwner: () => void,
  ): Promise<void> {
    assertOwner();
    let fileContent: Uint8Array;
    try {
      fileContent = await container.fs.readFile(cleanOld);
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code !== 'EISDIR' && !(error instanceof Error && error.message.startsWith('EISDIR:'))) throw error;
      assertOwner();
      const entries = await container.fs.readdir(cleanOld, {
        withFileTypes: true,
      });
      assertOwner();
      await container.fs.mkdir(cleanNew);
      for (const entry of entries) {
        await this.copyRenameSource(
          container,
          `${cleanOld}/${entry.name}`,
          `${cleanNew}/${entry.name}`,
          assertOwner,
        );
      }
      return;
    }
    assertOwner();
    await container.fs.writeFile(cleanNew, fileContent);
  }

  /**
   * Cancels pending file syncs for a specific path or all paths.
   */
  public cancelPendingSync(path?: string): void {
    if (path) {
      this.fileSyncCoordinator.cancelPath(path);
    } else {
      this.fileSyncCoordinator.cancelAll();
    }
  }

  /**
   * Spawns an interactive shell process (jsh) and hooks its I/O to callbacks.
   * If a healthy shell is already active and forceRestart is false, reconnects
   * the caller and replays recent buffer without destroying the process or killing Vite.
   */
  public async spawnInteractiveShell(options: {
    cols: number;
    rows: number;
    onData: (data: string) => void;
    forceRestart?: boolean;
  }): Promise<{
    write: (data: string) => void;
    resize: (cols: number, rows: number) => void;
    kill: () => void;
    disconnect: () => void;
  }> {
    const trustCheck = runtimeTrustRegistry.canExecute(this.activeProjectId);
    if (!trustCheck.allowed) {
      throw new Error(
        trustCheck.reason ||
          'Execution blocked: approve "Trust & Run" before opening an interactive shell.',
      );
    }
    const generation = this.runtimeGeneration;
    // 1. If not forcing a restart, check if an existing shell is active and healthy
    if (!options.forceRestart && this.shellProcess && this.shellWriter) {
      this.shellDataListeners.add(options.onData);

      // Replay recent terminal buffer so the connecting terminal gets immediate output context
      for (const chunk of this.shellOutputBuffer) {
        try {
          options.onData(chunk);
        } catch {
          // Ignored
        }
      }

      try {
        this.shellProcess.resize({ cols: options.cols, rows: options.rows });
      } catch {
        // Ignored
      }

      const writer = this.shellWriter;
      const process = this.shellProcess;

      return {
        write: (data: string) => {
          if (generation !== this.runtimeGeneration || this.shellProcess !== process) return;
          try {
            void writer.write(data).catch((err) => console.error('[WebContainer] Failed to write to shell:', err),
              );
          } catch (err) {
            console.error('[WebContainer] Failed to write to shell:', err);
          }
        },
        resize: (cols: number, rows: number) => {
          if (generation !== this.runtimeGeneration || this.shellProcess !== process) return;
          try {
            process.resize({ cols, rows });
          } catch (err) {
            console.error('[WebContainer] Failed to resize shell:', err);
          }
        },
        kill: () => {
          if (generation === this.runtimeGeneration && this.shellProcess === process) this.terminateShell();
        },
        disconnect: () => {
          this.shellDataListeners.delete(options.onData);
        },
      };
    }

    // 2. If a spawn is currently in progress, await it
    if (this.shellSpawnPromise) {
      await this.shellSpawnPromise;
      if (generation !== this.runtimeGeneration) throw new Error('Project changed while waiting for shell');
      return this.spawnInteractiveShell(options);
    }

    // 3. Otherwise, spawn a new shell session
    this.spawnAttempts++;
    const endSpawnTimer = webcontainerPerf.startTimer('shell_spawn');

    this.shellSpawnPromise = (async () => {
      const container = await this.boot();
      if (generation !== this.runtimeGeneration) throw new Error('Project changed before shell spawn');

      // Clean up previous shell if any
      this.terminateShell();

      const shellOwner = this.captureStartupOwner();
      const process = await container.spawn('jsh', {
        terminal: {
          cols: options.cols,
          rows: options.rows,
        },
      });
      if (generation !== this.runtimeGeneration) {
        process.kill();
        throw new Error('Project changed during shell spawn');
      }
      this.diagnostics.record(this.diagnosticAttempt, 'shell', 'observed');

      this.shellProcess = process;
      const writer = process.input.getWriter();
      this.shellWriter = writer;
      this.shellDataListeners.clear();
      this.shellOutputBuffer = [];
      this.shellDataListeners.add(options.onData);

      endSpawnTimer({ attempt: this.spawnAttempts });
      this.isShellPromptReady = false;

      // Pipe output to buffer and all active listeners
      process.output.pipeTo(
          new WritableStream({
            write: (chunk: string) => {
              if (generation !== this.runtimeGeneration || this.shellProcess !== process) return;
              this.shellOutputBuffer.push(chunk);
              if (this.shellOutputBuffer.length > 500) {
                this.shellOutputBuffer.shift();
              }
              this.shellDataListeners.forEach((listener) => {
                try {
                  listener(chunk);
                } catch {
                  // Ignored
                }
              });

              // Detect interactive shell prompt readiness (❯ prompt in jsh)
              if (chunk.includes('❯') || /[$#❯]\s*$/.test(chunk)) {
                this.isShellPromptReady = true;
              }

              this.observeStartupOutput(chunk);
            },
          }),
        )
        .catch((err) => {
          console.warn('[WebContainer] Shell output stream closed:', err);
        });

      // Handle process exit
      void process.exit.then((exitCode) => {
        if (generation !== this.runtimeGeneration || this.shellProcess !== process) return;
        console.log(
          `[WebContainer] Shell process exited with code ${exitCode}`,
        );
        this.diagnostics.record(this.diagnosticAttempt, 'shell', 'observed', {
          exitCode,
        });
        this.shellProcess = null;
        this.shellWriter = null;
        this.isDevServerActive = false;
        this.isDevServerStartingState = false;
        this.isShellPromptReady = false;
        if (this.automaticStartup) {
          this.markStartupUnknown(this.automaticStartup.owner, false);
          return;
        }
        if (exitCode !== 0 && this.state.startupStage !== 'idle') {
          this.setStartupStage('error', {
            phase: 'general',
            message: `Shell process exited with code ${exitCode}`,
            timestamp: Date.now(),
            recoverable: true,
            retryAction: 'restart_server',
          });
        } else {
          this.updateState({
            status: 'ready',
            startupStage: 'idle',
            previewStatus: 'idle',
            serverUrl: null,
            serverPort: null,
            activeServers: [],
          });
        }
      }, () => {
        // A persistent jsh can span session restarts. Validate its runtime
        // owner and the current operation's epoch, not its original epoch.
        const owner = this.automaticStartup?.owner ?? this.captureStartupOwner();
        if (
          !this.isRuntimeOwner(shellOwner) ||
          !this.isStartupOwner(owner) ||
          this.shellProcess !== process
        ) return; // Retired/superseded rejection: never mutate the next owner.

        // A finished attempt is immutable; retain it and record the new event
        // separately. Never persist the arbitrary rejection payload.
        if (owner.projectId && this.diagnostics.snapshot().find(
          attempt => attempt.id === this.diagnosticAttempt,
        )?.state !== 'running') {
          this.diagnosticAttempt = this.diagnostics.begin(
            owner.projectId, owner.epoch, owner.generation,
          );
        }
        this.diagnostics.record(this.diagnosticAttempt, 'shell', 'unknown', { code: 'UNKNOWN' });
        this.diagnostics.finish(this.diagnosticAttempt, 'unknown');
        if (this.startupWatchdog) clearTimeout(this.startupWatchdog);
        this.startupWatchdog = null;
        this.shellProcess = null;
        this.shellWriter = null;
        this.isDevServerActive = false;
        this.isDevServerStartingState = false;
        this.isShellPromptReady = false;
        this.updateState({
          startupStage: 'error',
          error: 'Shell exit status unknown',
          runtimeError: {
            phase: 'general',
            message: 'The shell exit promise rejected; child-process status is unknown. Inspect the terminal, or return to Projects and reopen before retrying.',
            timestamp: Date.now(),
            recoverable: true,
            retryAction: 'reboot_container',
          },
        });
        // Retain an owned automatic operation: rejection proves no child exit
        // code and must not unlock a duplicate install or automatic retry.
      });

      this.updateState({ status: 'running' });

      return {
        write: (data: string) => {
          if (generation !== this.runtimeGeneration || this.shellProcess !== process) return;
          try {
            void writer.write(data).catch((err) => console.error('[WebContainer] Failed to write to shell:', err),
              );
          } catch (err) {
            console.error('[WebContainer] Failed to write to shell:', err);
          }
        },
        resize: (cols: number, rows: number) => {
          if (generation !== this.runtimeGeneration || this.shellProcess !== process) return;
          try {
            process.resize({ cols, rows });
          } catch (err) {
            console.error('[WebContainer] Failed to resize shell:', err);
          }
        },
        kill: () => {
          if (generation === this.runtimeGeneration && this.shellProcess === process) this.terminateShell();
        },
        disconnect: () => {
          this.shellDataListeners.delete(options.onData);
        },
      };
    })();

    const pendingSpawn = this.shellSpawnPromise;
    try {
      return await pendingSpawn;
    } finally {
      if (this.shellSpawnPromise === pendingSpawn) this.shellSpawnPromise = null;
    }
  }

  /**
   * Spawns an agent-owned process with lifecycle hooks and direct WebContainerProcess reference.
   * Handles pre-spawn and mid-spawn AbortSignal cancellation to prevent orphan processes.
   */
  public async spawnAgentProcess(
    command: string,
    args: string[] = [],
    options?: {
      cwd?: string;
      env?: Record<string, string | undefined>;
      projectId?: string;
      signal?: AbortSignal;
      onOutput?: (chunk: string) => void;
      onSpawn?: (process: WebContainerProcess) => void;
    }
  ): Promise<{
    process: WebContainerProcess;
    exitPromise: Promise<number>;
  }> {
    const expectedProjectId = options?.projectId ?? this.activeProjectId;
    if (expectedProjectId !== this.activeProjectId) {
      throw new Error('Project switched before command execution.');
    }
    const trustCheck = runtimeTrustRegistry.canExecute(expectedProjectId);
    if (!trustCheck.allowed) {
      throw new Error(trustCheck.reason || 'Execution blocked until repository is trusted.');
    }

    if (options?.signal?.aborted) {
      throw new Error('Command execution was cancelled before start.');
    }

    const container = await this.boot();

    if (expectedProjectId !== this.activeProjectId) {
      throw new Error('Project switched before command spawn.');
    }
    if (options?.signal?.aborted) {
      throw new Error('Command execution was cancelled before spawn.');
    }

    const spawnOptions: SpawnOptions = {};
    if (options?.cwd && options.cwd !== '.' && options.cwd !== './') {
      spawnOptions.cwd = options.cwd;
    }
    if (options?.env) {
      spawnOptions.env = sanitizeRuntimeEnv(options.env);
    }

    const process = await container.spawn(command, args, spawnOptions);

    if (options?.signal?.aborted || expectedProjectId !== this.activeProjectId) {
      try {
        process.kill();
      } catch {}
      throw new Error('Command execution was cancelled or project switched before spawn completed.');
    }

    const abortProcess = () => {
      try {
        process.kill();
      } catch {
        // The process may have exited between abort and kill.
      }
    };
    options?.signal?.addEventListener('abort', abortProcess, { once: true });
    // Abort may have happened between the post-spawn check and listener registration.
    if (options?.signal?.aborted) abortProcess();
    void process.exit.then(
      () => options?.signal?.removeEventListener('abort', abortProcess),
      () => options?.signal?.removeEventListener('abort', abortProcess),
    );

    if (options?.onSpawn) {
      options.onSpawn(process);
    }

    if (options?.onOutput) {
      process.output.pipeTo(
        new WritableStream({
          write(chunk) {
            options.onOutput!(chunk);
          },
        }),
      ).catch(() => {});
    }

    return {
      process,
      exitPromise: process.exit,
    };
  }

  /**
   * Runs a one-off command inside the container and waits for exit code.
   */
  public async runCommand(
    command: string,
    args: string[] = [],
    onOutput?: (chunk: string) => void,
    options?: {
      cwd?: string;
      projectId?: string;
      signal?: AbortSignal;
      onSpawn?: (process: WebContainerProcess) => void;
    }
  ): Promise<{ exitCode: number }> {
    const { exitPromise } = await this.spawnAgentProcess(command, args, {
      cwd: options?.cwd,
      projectId: options?.projectId,
      signal: options?.signal,
      onOutput,
      onSpawn: options?.onSpawn,
    });

    const isPkgInstall =
      /^(?:npm|pnpm|yarn|bun)$/i.test((command || '').trim()) &&
      args.some((a) => /^(?:i|install|ci|add|uninstall|rm|remove|update|up|upgrade)$/i.test(a));
    const effectiveProjectId = options?.projectId ?? this.activeProjectId;
    const effectiveCwd = options?.cwd || '/';
    if (isPkgInstall && effectiveProjectId && typeof window !== 'undefined') {
      try {
        window.dispatchEvent(
          new CustomEvent('gb-coder:terminal-install-event', {
            detail: {
              phase: 'start',
              projectId: effectiveProjectId,
              cwd: effectiveCwd,
              command: `${command} ${args.join(' ')}`.trim(),
            },
          }),
        );
      } catch {
        // Non-blocking event dispatch
      }
    }

    const exitCode = await exitPromise;
    if (isPkgInstall && effectiveProjectId && typeof window !== 'undefined') {
      try {
        window.dispatchEvent(
          new CustomEvent('gb-coder:terminal-install-event', {
            detail: {
              phase: 'complete',
              projectId: effectiveProjectId,
              cwd: effectiveCwd,
              command: `${command} ${args.join(' ')}`.trim(),
              exitCode,
            },
          }),
        );
      } catch {
        // Non-blocking event dispatch
      }
    }
    return { exitCode };
  }

  /** Multi-terminal session management */
  public async createTerminalSession(options?: {
    title?: string;
    cols?: number;
    rows?: number;
    projectId?: string | null;
    epoch?: number;
    cwd?: string;
    targetId?: string;
    runtimeId?: string;
    profileId?: string;
    executionType?: 'pty-shell' | 'task-output';
    onData?: (data: string) => void;
  }) {
    const effectiveProjectId = options?.projectId !== undefined ? options.projectId : this.activeProjectId;
    const trustCheck = runtimeTrustRegistry.canExecute(effectiveProjectId);
    if (!trustCheck.allowed) {
      throw new Error(trustCheck.reason || 'Terminal blocked until repository is trusted.');
    }
    const container = await this.boot();
    return terminalSessionManager.createSession(container, {
      ...options,
      projectId: effectiveProjectId,
      epoch: options?.epoch !== undefined ? options.epoch : this.sessionEpoch,
    });
  }

  public getTerminalSession(id: string) {
    return terminalSessionManager.getSession(id);
  }

  public listTerminalSessions(projectId?: string): TerminalSessionSummary[] {
    return terminalSessionManager.listSessions(projectId ?? this.activeProjectId ?? undefined);
  }

  public async restartTerminalSession(id: string): Promise<TerminalSession | null> {
    const session = terminalSessionManager.getSession(id);
    const trustCheck = runtimeTrustRegistry.canExecute(session?.projectId ?? this.activeProjectId);
    if (!trustCheck.allowed) {
      throw new Error(trustCheck.reason || 'Terminal blocked until repository is trusted.');
    }
    const container = await this.boot();
    return terminalSessionManager.restartSession(id, container);
  }

  public detectCommands(files?: ProjectFile[]): ProjectCommandInfo {
    return detectProjectCommands(files || []);
  }

  public closeTerminalSession(id: string): void {
    terminalSessionManager.closeSession(id);
  }

  public writeToTerminalSession(id: string, data: string): boolean {
    return terminalSessionManager.writeToSession(id, data);
  }

  public resizeTerminalSession(id: string, cols: number, rows: number): void {
    terminalSessionManager.resizeSession(id, cols, rows);
  }

  public onTerminalSessionData(id: string, onData: (chunk: string) => void): () => void {
    return terminalSessionManager.subscribeSession(id, onData);
  }

  public subscribeTerminalSessions(listener: () => void): () => void {
    return terminalSessionManager.subscribe(listener);
  }
}

export const webcontainerService = new WebContainerManager();

if (typeof globalThis !== 'undefined') {
  (globalThis as unknown as { __GBCODER_WEBCONTAINER_SERVICE__?: WebContainerManager }).__GBCODER_WEBCONTAINER_SERVICE__ = webcontainerService;
}

export const subscribeWebContainer = (onChange: () => void) =>
  webcontainerService.subscribe(onChange);

export const getWebContainerSnapshot = () => webcontainerService.getState();
