/**
 * Monaco Editor Web Worker Environment Configuration for GB Coder.
 *
 * Configures `globalThis.MonacoEnvironment.getWorker` using Vite's native `?worker`
 * bundling. Each worker is bundled as an isolated, same-origin ES module worker,
 * completely offloading syntax validation, tokenization, and language services from
 * the main browser thread without triggering cross-origin worker script restrictions
 * or COEP / CSP blocking.
 */

import editorWorker from 'monaco-editor/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/language/typescript/ts.worker?worker';

export interface MonacoWorkerStats {
  editor: number;
  json: number;
  css: number;
  html: number;
  typescript: number;
  optionalTsWorkerUnavailable: boolean;
}

const workerStats: MonacoWorkerStats = {
  editor: 0,
  json: 0,
  css: 0,
  html: 0,
  typescript: 0,
  optionalTsWorkerUnavailable: false,
};

export function getMonacoWorkerStats(): Readonly<MonacoWorkerStats> {
  return { ...workerStats };
}

export function setupMonacoEnvironment(): void {
  if (typeof window === 'undefined') return;

  // Prevent duplicate definition if already configured
  const existing = (window as unknown as { MonacoEnvironment?: { getWorker?: unknown } }).MonacoEnvironment;
  if (existing && typeof existing.getWorker === 'function') {
    return;
  }

  (window as unknown as { MonacoEnvironment: { getWorker: (workerId: string, label: string) => Worker } }).MonacoEnvironment = {
    getWorker(_workerId: string, label: string): Worker {
      if (label === 'json') {
        workerStats.json++;
        return new jsonWorker();
      }
      if (label === 'css' || label === 'scss' || label === 'less') {
        workerStats.css++;
        return new cssWorker();
      }
      if (label === 'html' || label === 'handlebars' || label === 'razor') {
        workerStats.html++;
        return new htmlWorker();
      }
      if (label === 'typescript' || label === 'javascript') {
        workerStats.typescript++;
        const worker = new tsWorker();
        // ts.worker (~6.9 MB) is an optional offline asset. When offline without it cached,
        // prevent its fetch-failure Event from bubbling as an unhandled pageerror while
        // preserving full error reporting whenever online.
        worker.addEventListener('error', (event) => {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            workerStats.optionalTsWorkerUnavailable = true;
            console.warn(
              '[Monaco] Optional JS/TS language worker unavailable offline; basic editing and syntax highlighting remain active.',
            );
            // Stop the raw fetch-failure Event before Monaco's worker.onerror rejects with it
            // and rethrows `: Event` via onUnexpectedError. Online errors remain untouched.
            event.preventDefault();
            event.stopImmediatePropagation();
          }
        });
        return worker;
      }
      workerStats.editor++;
      return new editorWorker();
    },
  };

  (window as unknown as { __gbCoderWorkerStats: MonacoWorkerStats }).__gbCoderWorkerStats = workerStats;
}

// Automatically configure when imported in browser environment
setupMonacoEnvironment();
