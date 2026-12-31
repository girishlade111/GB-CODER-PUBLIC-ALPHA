/**
 * Lazy-loaded Web Worker backing `Go to Implementation` and `Go to Type Definition`
 * using TypeScript's real LanguageService API.
 *
 * Monaco 0.58's bundled `ts.worker.js` only exposes `getDefinitionAtPosition` and
 * `getReferencesAtPosition`. This isolated ES module worker runs off the main thread
 * and is loaded strictly on demand when the user invokes either command.
 */

import * as ts from 'typescript';
import {
  dedupeTsNavLocations,
  isTsNavResultOwnedByProject,
  textSpanToMonacoRange,
  type TsNavFileSnapshot,
  type TsNavRange,
  type TsNavWorkerRequest,
  type TsNavWorkerResponse,
} from './tsNavigationTypes.ts';

interface VirtualFileRecord {
  content: string;
  version: number;
}

const DEFAULT_COMPILER_OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Node10,
  jsx: ts.JsxEmit.ReactJSX,
  esModuleInterop: true,
  allowSyntheticDefaultImports: true,
  allowJs: true,
  allowNonTsExtensions: true,
  noEmit: true,
  skipLibCheck: true,
  strict: false,
};

let activeProjectId: string | null = null;
let files = new Map<string, VirtualFileRecord>();
let compilerOptions: ts.CompilerOptions = { ...DEFAULT_COMPILER_OPTIONS };
let tsconfigContentCache: string | null = null;
let languageService: ts.LanguageService | null = null;

function disposeService(): void {
  if (languageService) {
    try {
      languageService.dispose();
    } catch {
      // ignore disposal error
    }
    languageService = null;
  }
  files = new Map();
  compilerOptions = { ...DEFAULT_COMPILER_OPTIONS };
  tsconfigContentCache = null;
  activeProjectId = null;
}

function parseProjectCompilerOptions(snapshots: readonly TsNavFileSnapshot[]): {
  options: ts.CompilerOptions;
  changed: boolean;
} {
  const tsconfig = snapshots.find((f) => /(^|\/)tsconfig\.json$/i.test(f.path));
  const rawContent = tsconfig?.content ?? null;
  if (rawContent === tsconfigContentCache) {
    return { options: compilerOptions, changed: false };
  }
  tsconfigContentCache = rawContent;
  if (!rawContent) {
    return { options: { ...DEFAULT_COMPILER_OPTIONS }, changed: true };
  }
  try {
    const parsedJson = ts.parseConfigFileTextToJson(tsconfig!.uri, rawContent);
    const rawOpts = parsedJson.config?.compilerOptions;
    if (rawOpts && typeof rawOpts === 'object') {
      const converted = ts.convertCompilerOptionsFromJson(rawOpts, tsconfig!.uri.replace(/\/tsconfig\.json$/i, ''));
      return {
        options: {
          ...DEFAULT_COMPILER_OPTIONS,
          ...converted.options,
          noEmit: true,
          skipLibCheck: true,
          allowNonTsExtensions: true,
        },
        changed: true,
      };
    }
  } catch {
    // Malformed tsconfig.json falls back safely to defaults.
  }
  return { options: { ...DEFAULT_COMPILER_OPTIONS }, changed: true };
}

function createService(): ts.LanguageService {
  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => Array.from(files.keys()).filter((uri) => !/\.json$/i.test(uri)),
    getScriptVersion: (fileName) => String(files.get(fileName)?.version ?? 0),
    getScriptSnapshot: (fileName) => {
      const rec = files.get(fileName);
      if (!rec) return undefined;
      return ts.ScriptSnapshot.fromString(rec.content);
    },
    getCurrentDirectory: () => '',
    getCompilationSettings: () => compilerOptions,
    getDefaultLibFileName: () => '',
    fileExists: (fileName) => files.has(fileName),
    readFile: (fileName) => files.get(fileName)?.content,
    directoryExists: (dirName) => {
      const prefix = dirName.endsWith('/') ? dirName : `${dirName}/`;
      for (const uri of files.keys()) {
        if (uri.startsWith(prefix)) return true;
      }
      return false;
    },
    getDirectories: () => [],
  };

  return ts.createLanguageService(host, ts.createDocumentRegistry());
}

function syncProjectFiles(projectId: string, snapshots: readonly TsNavFileSnapshot[]): void {
  if (activeProjectId !== projectId) {
    disposeService();
    activeProjectId = projectId;
  }

  const nextUris = new Set<string>();
  for (const snap of snapshots) {
    if (!isTsNavResultOwnedByProject(snap.uri, projectId)) continue;
    nextUris.add(snap.uri);
    const existing = files.get(snap.uri);
    if (!existing) {
      files.set(snap.uri, { content: snap.content, version: 1 });
    } else if (existing.content !== snap.content) {
      files.set(snap.uri, { content: snap.content, version: existing.version + 1 });
    }
  }

  for (const existingUri of Array.from(files.keys())) {
    if (!nextUris.has(existingUri)) {
      files.delete(existingUri);
    }
  }

  const parsedOpts = parseProjectCompilerOptions(snapshots);
  if (parsedOpts.changed) {
    compilerOptions = parsedOpts.options;
    if (languageService) {
      try {
        languageService.dispose();
      } catch {
        // ignore
      }
      languageService = null;
    }
  }

  if (!languageService) {
    languageService = createService();
  }
}

function handleQuery(request: Extract<TsNavWorkerRequest, { type: 'query' }>): TsNavWorkerResponse {
  const { requestId, projectId, kind, targetUri, offset, files: snapshots } = request;
  if (!isTsNavResultOwnedByProject(targetUri, projectId)) {
    return { requestId, projectId, locations: [] };
  }

  try {
    syncProjectFiles(projectId, snapshots);
    if (!languageService || !files.has(targetUri)) {
      return { requestId, projectId, locations: [] };
    }

    const raw =
      kind === 'implementation'
        ? languageService.getImplementationAtPosition(targetUri, offset)
        : languageService.getTypeDefinitionAtPosition(targetUri, offset);

    if (!raw || raw.length === 0) {
      return { requestId, projectId, locations: [] };
    }

    const locations: TsNavRange[] = [];
    for (const item of raw) {
      if (!item?.fileName || !isTsNavResultOwnedByProject(item.fileName, projectId)) continue;
      const targetRec = files.get(item.fileName);
      if (!targetRec) continue;
      locations.push(
        textSpanToMonacoRange(
          item.fileName,
          targetRec.content,
          item.textSpan.start,
          item.textSpan.length,
        ),
      );
    }

    return {
      requestId,
      projectId,
      locations: dedupeTsNavLocations(locations),
    };
  } catch (err) {
    return {
      requestId,
      projectId,
      locations: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

self.onmessage = (event: MessageEvent<TsNavWorkerRequest>) => {
  const msg = event.data;
  if (!msg) return;
  if (msg.type === 'reset') {
    if (!msg.projectId || msg.projectId === activeProjectId) {
      disposeService();
    }
    return;
  }
  if (msg.type === 'query') {
    const response = handleQuery(msg);
    self.postMessage(response);
  }
};
