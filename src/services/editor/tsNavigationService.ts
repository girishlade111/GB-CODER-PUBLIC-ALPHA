/**
 * Main-thread Monaco provider registration for TypeScript/JavaScript
 * `Go to Implementation` and `Go to Type Definition`.
 *
 * Lazily spawns `tsNavigationWorker.ts` on first invocation so the TypeScript
 * compiler never enters the initial bundle or blocks the UI thread.
 */

import type * as monacoEditor from 'monaco-editor';
import {
  buildProjectTsFiles,
  isTsNavResultOwnedByProject,
  type TsNavFileEntry,
  type TsNavKind,
  type TsNavQueryRequest,
  type TsNavRange,
  type TsNavWorkerResponse,
} from './tsNavigationTypes';

export interface TsSemanticNavigationOptions {
  getProjectId: () => string;
  getProjectFiles: () => readonly TsNavFileEntry[];
}

const QUERY_TIMEOUT_MS = 10_000;

function languageForTsNavPath(filePath: string): 'typescript' | 'javascript' {
  return /\.(?:[cm]?js|jsx)$/i.test(filePath) ? 'javascript' : 'typescript';
}

interface PendingRequest {
  projectId: string;
  resolve: (locations: TsNavRange[]) => void;
  timer: ReturnType<typeof setTimeout>;
}

let sharedWorker: Worker | null = null;
let sharedWorkerPromise: Promise<Worker | null> | null = null;
let nextRequestId = 1;
const pendingRequests = new Map<number, PendingRequest>();

function rejectAllPending(): void {
  for (const [, entry] of pendingRequests) {
    clearTimeout(entry.timer);
    entry.resolve([]);
  }
  pendingRequests.clear();
}

function terminateSharedWorker(): void {
  rejectAllPending();
  if (sharedWorker) {
    try {
      sharedWorker.terminate();
    } catch {
      // ignore
    }
    sharedWorker = null;
  }
  sharedWorkerPromise = null;
}

function resetWorkerProject(projectId?: string): void {
  if (!sharedWorker) return;
  try {
    sharedWorker.postMessage({ type: 'reset', projectId });
  } catch {
    terminateSharedWorker();
  }
}

async function ensureWorker(): Promise<Worker | null> {
  if (sharedWorker) return sharedWorker;
  if (sharedWorkerPromise) return sharedWorkerPromise;

  sharedWorkerPromise = (async () => {
    try {
      const mod = await import('./tsNavigationWorker?worker');
      const WorkerCtor = mod.default;
      const worker = new WorkerCtor();
      worker.onmessage = (event: MessageEvent<TsNavWorkerResponse>) => {
        const res = event.data;
        if (!res || typeof res.requestId !== 'number') return;
        const entry = pendingRequests.get(res.requestId);
        if (!entry) return;
        clearTimeout(entry.timer);
        pendingRequests.delete(res.requestId);
        if (res.projectId !== entry.projectId) {
          entry.resolve([]);
          return;
        }
        entry.resolve(Array.isArray(res.locations) ? res.locations : []);
      };
      worker.onerror = (event) => {
        console.warn('[TsNavigation] Semantic navigation worker error:', event.message || event);
        terminateSharedWorker();
      };
      sharedWorker = worker;
      return worker;
    } catch (err) {
      console.warn('[TsNavigation] Failed to initialize semantic navigation worker:', err);
      sharedWorkerPromise = null;
      return null;
    }
  })();

  return sharedWorkerPromise;
}

/**
 * Registers project-scoped `ImplementationProvider` and `TypeDefinitionProvider`
 * for TypeScript and JavaScript models. Returns an `IDisposable` that cleanly
 * removes both providers, cancels pending queries, and resets worker state.
 */
export function registerTsSemanticNavigationProviders(
  monaco: typeof monacoEditor,
  options: TsSemanticNavigationOptions,
): monacoEditor.IDisposable {
  let disposed = false;
  const latestSeqByKind: Record<TsNavKind, number> = {
    implementation: 0,
    typeDefinition: 0,
  };
  // Preview-only models created solely so Monaco's multi-result Peek widget can
  // resolve URIs for unopened project files without throwing "Model not found".
  const previewModels = new Set<monacoEditor.editor.ITextModel>();

  const isModelAttachedToEditor = (target: monacoEditor.editor.ITextModel): boolean => {
    const editors = monaco.editor.getEditors?.() ?? [];
    return editors.some((ed) => ed.getModel?.() === target);
  };

  const disposePreviewModels = (): void => {
    for (const m of previewModels) {
      try {
        if (!m.isDisposed?.() && !isModelAttachedToEditor(m)) {
          m.dispose();
        }
      } catch {
        // ignore disposal races
      }
    }
    previewModels.clear();
  };

  const runSemanticQuery = async (
    kind: TsNavKind,
    model: monacoEditor.editor.ITextModel,
    position: monacoEditor.Position,
    token: monacoEditor.CancellationToken,
  ): Promise<monacoEditor.languages.Location[]> => {
    if (disposed || token.isCancellationRequested || model.isDisposed?.()) return [];
    const projectId = options.getProjectId();
    const targetUri = model.uri?.toString?.() ?? '';
    if (!projectId || !isTsNavResultOwnedByProject(targetUri, projectId)) {
      return [];
    }

    const seq = ++latestSeqByKind[kind];
    const requestId = nextRequestId++;

    const liveModelOverlays = (monaco.editor.getModels?.() ?? [])
      .filter((m) => !m.isDisposed?.() && isTsNavResultOwnedByProject(m.uri?.toString?.() ?? '', projectId))
      .map((m) => ({
        uri: m.uri.toString(),
        content: m.getValue(),
      }));

    const files = buildProjectTsFiles(projectId, options.getProjectFiles(), liveModelOverlays);
    if (files.length === 0) return [];

    const offset = model.getOffsetAt(position);
    const worker = await ensureWorker();
    if (
      !worker ||
      disposed ||
      token.isCancellationRequested ||
      options.getProjectId() !== projectId ||
      latestSeqByKind[kind] !== seq
    ) {
      return [];
    }

    const rawLocations = await new Promise<TsNavRange[]>((resolve) => {
      let settled = false;
      const finish = (locs: TsNavRange[]) => {
        if (settled) return;
        settled = true;
        cancelSub.dispose();
        clearTimeout(timer);
        pendingRequests.delete(requestId);
        resolve(locs);
      };
      const cancelSub = token.onCancellationRequested(() => finish([]));
      const timer = setTimeout(() => finish([]), QUERY_TIMEOUT_MS);
      pendingRequests.set(requestId, { projectId, resolve: finish, timer });

      const payload: TsNavQueryRequest = {
        type: 'query',
        requestId,
        projectId,
        kind,
        targetUri,
        offset,
        files,
      };
      try {
        worker.postMessage(payload);
      } catch {
        finish([]);
      }
    });

    if (
      disposed ||
      token.isCancellationRequested ||
      options.getProjectId() !== projectId ||
      latestSeqByKind[kind] !== seq
    ) {
      return [];
    }

    const fileContentByUri = new Map(files.map((f) => [f.uri, f]));
    const result: monacoEditor.languages.Location[] = [];
    for (const loc of rawLocations) {
      if (!isTsNavResultOwnedByProject(loc.uri, projectId)) continue;
      result.push({
        uri: monaco.Uri.parse(loc.uri),
        range: {
          startLineNumber: loc.startLineNumber,
          startColumn: loc.startColumn,
          endLineNumber: loc.endLineNumber,
          endColumn: loc.endColumn,
        },
      });
    }

    // When multiple results trigger Monaco's Peek widget, ensure each target URI
    // has a project-scoped read model so Monaco never throws "Model not found".
    if (result.length > 1) {
      for (const loc of result) {
        const uriStr = loc.uri.toString();
        const snap = fileContentByUri.get(uriStr);
        if (!snap) continue;
        const existing = monaco.editor.getModel?.(loc.uri);
        if (existing) {
          if (previewModels.has(existing) && !isModelAttachedToEditor(existing) && existing.getValue() !== snap.content) {
            existing.setValue(snap.content);
          }
          continue;
        }
        try {
          const created = monaco.editor.createModel(
            snap.content,
            languageForTsNavPath(snap.path),
            loc.uri,
          );
          previewModels.add(created);
        } catch {
          // Ignore if another concurrent flow already created this model URI.
        }
      }
    }
    return result;
  };

  const languages = ['typescript', 'javascript'] as const;
  const disposables: monacoEditor.IDisposable[] = [];

  for (const lang of languages) {
    disposables.push(
      monaco.languages.registerImplementationProvider(lang, {
        provideImplementation: (model, position, token) =>
          runSemanticQuery('implementation', model, position, token),
      }),
    );
    disposables.push(
      monaco.languages.registerTypeDefinitionProvider(lang, {
        provideTypeDefinition: (model, position, token) =>
          runSemanticQuery('typeDefinition', model, position, token),
      }),
    );
  }

  return {
    dispose: () => {
      if (disposed) return;
      disposed = true;
      const projectId = options.getProjectId();
      rejectAllPending();
      resetWorkerProject(projectId);
      disposePreviewModels();
      for (const d of disposables) {
        try {
          d.dispose();
        } catch {
          // ignore
        }
      }
    },
  };
}
