import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectFile } from '../../types/files';
import type { NativeExecutionRequest, NativeRuntimeSnapshot } from '../../services/nativeRuntime/types';
import Codicon from '../ui/Codicon';

interface NativeRuntimePreviewProps {
  snapshot: NativeRuntimeSnapshot;
  files: ProjectFile[];
  activePath: string | null;
  deviceViewport: 'desktop' | 'tablet' | 'mobile';
  trustRequired?: boolean;
  trustReason?: string;
  onReviewTrust?: () => void;
  onRun: (request?: NativeExecutionRequest) => void;
  onCancel: () => void;
  onReset: () => void;
}

export const NativeRuntimePreview: React.FC<NativeRuntimePreviewProps> = ({
  snapshot,
  files,
  activePath,
  deviceViewport,
  trustRequired = false,
  trustReason,
  onReviewTrust,
  onRun,
  onCancel,
  onReset,
}) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [routeInput, setRouteInput] = useState(snapshot.currentPath || '/');
  const [jqFilter, setJqFilter] = useState('');
  const [jqRaw, setJqRaw] = useState(false);
  const [jqCompact, setJqCompact] = useState(false);
  const [jqSort, setJqSort] = useState(false);
  const [selectedPythonEntry, setSelectedPythonEntry] = useState('main.py');

  const pythonFiles = useMemo(
    () =>
      files
        .map((f) => (f.path || '').replace(/^\/+/, ''))
        .filter((p) => p.endsWith('.py')),
    [files],
  );

  const jqFileContent = useMemo(() => {
    const activeJq =
      activePath && activePath.endsWith('.jq')
        ? files.find((f) => f.path === activePath)
        : undefined;
    const defaultJq =
      activeJq ||
      files.find((f) => f.path.toLowerCase() === 'filter.jq') ||
      files.find((f) => f.path.toLowerCase().endsWith('.jq'));
    return defaultJq?.content ?? '';
  }, [files, activePath]);

  useEffect(() => {
    setRouteInput(snapshot.currentPath || '/');
  }, [snapshot.currentPath]);

  useEffect(() => {
    if (snapshot.runtimeId === 'jq') {
      setJqFilter(jqFileContent);
    }
  }, [snapshot.runtimeId, jqFileContent]);

  useEffect(() => {
    if (snapshot.runtimeId !== 'python') return;
    if (activePath && activePath.endsWith('.py') && pythonFiles.includes(activePath)) {
      setSelectedPythonEntry(activePath);
      return;
    }
    if (pythonFiles.includes('main.py')) {
      setSelectedPythonEntry('main.py');
    } else if (pythonFiles.length > 0 && !pythonFiles.includes(selectedPythonEntry)) {
      setSelectedPythonEntry(pythonFiles[0]);
    }
  }, [snapshot.runtimeId, activePath, pythonFiles, selectedPythonEntry]);

  // Listen only to postMessages originating from our active sandboxed srcDoc iframe.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data) return;
      if (data.__gbDotNetEvent === true) {
        return;
      }
      if (data.__gbNativeNav !== true) return;
      const rawPath = typeof data.path === 'string' ? data.path : '/';
      if (!rawPath.startsWith('/')) return;
      const method = data.method === 'POST' ? 'POST' : 'GET';
      const body = typeof data.body === 'string' ? data.body : '';
      onRun({ requestPath: rawPath, method, body });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [onRun]);

  const isBusy = snapshot.status === 'initializing' || snapshot.status === 'running';
  const caps = snapshot.capabilities;

  const buildCurrentRunRequest = (): NativeExecutionRequest => {
    if (snapshot.runtimeId === 'jq') {
      const flags: string[] = [];
      if (jqRaw) flags.push('-r');
      if (jqCompact) flags.push('-c');
      if (jqSort) flags.push('-S');
      return {
        jqFilter: jqFilter || jqFileContent || '.',
        jqFlags: flags,
      };
    }
    if (snapshot.runtimeId === 'python') {
      return { entryFile: selectedPythonEntry || 'main.py' };
    }
    return { requestPath: routeInput || '/', method: 'GET' };
  };

  if (trustRequired) {
    return (
      <div
        className="flex h-full w-full items-center justify-center bg-[#1f1f1f] p-6 text-center"
        data-testid="native-runtime-trust-gate"
      >
        <div className="max-w-md rounded border border-[#cca700]/40 bg-[#252526] p-5">
          <div className="flex items-center justify-center gap-2 text-xs font-semibold text-[#cca700]">
            <Codicon name="shield" className="text-[15px]" />
            <span>Untrusted Workspace: Execution Blocked</span>
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-[#cccccc]">
            {trustReason ||
              'Explicit execution approval is required before launching browser WebAssembly runtimes for imported code.'}
          </p>
          {onReviewTrust && (
            <button
              type="button"
              onClick={onReviewTrust}
              data-testid="native-review-trust-btn"
              className="mt-4 rounded-[3px] bg-[#0078d4] px-3 py-1.5 text-[11px] font-medium text-white hover:bg-[#006cbd] transition-colors"
            >
              Review & Trust Repository
            </button>
          )}
        </div>
      </div>
    );
  }

  const res = snapshot.lastResult;

  return (
    <div
      className="flex h-full w-full min-h-0 flex-col bg-[#1f1f1f] text-xs text-[#cccccc]"
      data-testid="native-runtime-preview"
    >
      {/* Controls Toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2b2b2b] bg-[#181818] px-3 py-1.5"
        data-testid="native-runtime-toolbar"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              isBusy
                ? 'bg-[#0078d4] animate-pulse'
                : snapshot.status === 'error'
                  ? 'bg-[#f14c4c]'
                  : snapshot.status === 'ready'
                    ? 'bg-[#4ec9b0]'
                    : 'bg-[#858585]'
            }`}
          />
          <span className="truncate font-semibold text-[11px] text-[#e6e6e6]">
            {caps?.label || 'Native WASM Runtime'}
          </span>
          <span
            className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
              caps?.experimental
                ? 'bg-[#cca700]/15 text-[#cca700]'
                : 'bg-[#4ec9b0]/15 text-[#4ec9b0]'
            }`}
            data-testid="native-runtime-badge"
          >
            {caps?.experimental ? 'Experimental WASM' : 'Verified WASM'}
          </span>
          <span className="hidden sm:inline truncate text-[11px] text-[#858585]" data-testid="native-stage-label">
            {snapshot.stageLabel}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {snapshot.runtimeId === 'python' && pythonFiles.length > 0 && (
            <div className="flex items-center gap-1 mr-1">
              {pythonFiles.slice(0, 4).map((pyPath) => (
                <button
                  key={pyPath}
                  type="button"
                  onClick={() => setSelectedPythonEntry(pyPath)}
                  className={`rounded px-2 py-0.5 font-mono text-[10.5px] transition-colors ${
                    selectedPythonEntry === pyPath
                      ? 'bg-[#04395e] text-white'
                      : 'bg-[#252526] text-[#9cdcfe] hover:bg-[#2a2d2e]'
                  }`}
                >
                  {pyPath}
                </button>
              ))}
            </div>
          )}

          {isBusy ? (
            <button
              type="button"
              onClick={onCancel}
              data-testid="native-cancel-btn"
              className="inline-flex items-center gap-1 rounded-[3px] bg-[#a1260d] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#c53012] transition-colors"
            >
              <Codicon name="debug-stop" className="text-[12px]" />
              <span>Stop</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onRun(buildCurrentRunRequest())}
              data-testid="native-run-btn"
              className="inline-flex items-center gap-1 rounded-[3px] bg-[#0078d4] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#006cbd] transition-colors"
            >
              <Codicon name="play" className="text-[12px]" />
              <span>Run</span>
            </button>
          )}

          <button
            type="button"
            onClick={onReset}
            data-testid="native-reset-btn"
            className="inline-flex items-center gap-1 rounded-[3px] border border-[#3c3c3c] bg-[#252526] px-2 py-1 text-[11px] text-[#cccccc] hover:bg-[#2a2d2e] transition-colors"
            title="Dispose worker and reset sandbox state"
          >
            <Codicon name="refresh" className="text-[12px]" />
            <span>Reset</span>
          </button>
        </div>
      </div>

      {/* Mode-specific secondary bar (PHP/WordPress routes or jq filter controls) */}
      {(snapshot.runtimeId === 'php' || snapshot.runtimeId === 'wordpress') && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onRun({ requestPath: routeInput || '/', method: 'GET' });
          }}
          className="flex flex-wrap items-center gap-1.5 border-b border-[#2b2b2b] bg-[#202022] px-3 py-1.5"
          data-testid="native-route-bar"
        >
          <span className="text-[10.5px] font-mono text-[#858585]">Route:</span>
          <input
            type="text"
            value={routeInput}
            onChange={(e) => setRouteInput(e.target.value)}
            aria-label="Runtime request route"
            className="min-w-0 flex-1 rounded-[2px] border border-[#3c3c3c] bg-[#181818] px-2 py-0.5 font-mono text-[11px] text-[#cccccc] focus:border-[#0078d4] outline-none"
          />
          <button
            type="submit"
            disabled={isBusy}
            className="rounded-[2px] bg-[#2d2d30] px-2 py-0.5 text-[11px] text-[#cccccc] hover:bg-[#3c3c3c] disabled:opacity-50"
          >
            Go
          </button>
          {snapshot.runtimeId === 'wordpress' ? (
            <div className="flex items-center gap-1">
              {['/', '/wp-login.php', '/wp-admin/', '/?rest_route=/gb/v1/info'].map((route) => (
                <button
                  key={route}
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    setRouteInput(route);
                    onRun({ requestPath: route, method: 'GET' });
                  }}
                  className="rounded bg-[#252526] px-1.5 py-0.5 font-mono text-[10px] text-[#9cdcfe] hover:bg-[#2a2d2e]"
                >
                  {route}
                </button>
              ))}
            </div>
          ) : (
            <div className="flex items-center gap-1">
              {files
                .map((f) => f.path)
                .filter((p) => p.endsWith('.php') && !p.startsWith('includes/'))
                .slice(0, 3)
                .map((phpPath) => {
                  const route = `/${phpPath}`;
                  return (
                    <button
                      key={phpPath}
                      type="button"
                      disabled={isBusy}
                      onClick={() => {
                        setRouteInput(route);
                        onRun({ requestPath: route, method: 'GET' });
                      }}
                      className="rounded bg-[#252526] px-1.5 py-0.5 font-mono text-[10px] text-[#9cdcfe] hover:bg-[#2a2d2e]"
                    >
                      {route}
                    </button>
                  );
                })}
            </div>
          )}
        </form>
      )}

      {snapshot.runtimeId === 'jq' && (
        <div className="border-b border-[#2b2b2b] bg-[#202022] px-3 py-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="native-jq-filter" className="text-[11px] font-medium text-[#9cdcfe]">
              jq Filter Expression
            </label>
            <div className="flex items-center gap-3 text-[11px] text-[#cccccc]">
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={jqRaw}
                  onChange={(e) => setJqRaw(e.target.checked)}
                />
                <span>-r raw</span>
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={jqCompact}
                  onChange={(e) => setJqCompact(e.target.checked)}
                />
                <span>-c compact</span>
              </label>
              <label className="inline-flex items-center gap-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={jqSort}
                  onChange={(e) => setJqSort(e.target.checked)}
                />
                <span>-S sort</span>
              </label>
            </div>
          </div>
          <textarea
            id="native-jq-filter"
            data-testid="native-jq-filter-input"
            value={jqFilter}
            onChange={(e) => setJqFilter(e.target.value)}
            rows={3}
            spellCheck={false}
            className="w-full rounded-[2px] border border-[#3c3c3c] bg-[#181818] p-2 font-mono text-[11px] text-[#d4d4d4] focus:border-[#0078d4] outline-none"
          />
        </div>
      )}

      {/* Main Output / HTML Preview Surface */}
      <div className="min-h-0 flex-1 overflow-auto bg-[#181818]">
        {snapshot.status === 'initializing' && !res?.html ? (
          <div className="flex h-full flex-col items-center justify-center p-6 text-center">
            <div className="h-6 w-6 rounded-full border-2 border-[#0078d4] border-t-transparent animate-spin" />
            <p className="mt-3 text-xs font-medium text-[#e6e6e6]">{snapshot.stageLabel}</p>
            <p className="mt-1 max-w-sm text-[11px] text-[#858585]">
              Loading WebAssembly runtime lazily inside an isolated browser worker.
            </p>
          </div>
        ) : caps?.supportsHtmlPreview && res?.html ? (
          <div
            className={`flex h-full w-full justify-center ${
              deviceViewport !== 'desktop' ? 'bg-[#141414] p-3' : ''
            }`}
          >
            <iframe
              ref={iframeRef}
              title="Sandboxed native preview"
              srcDoc={
                snapshot.runtimeId === 'dotnet' && res.metadata?.sandboxPolicy === 'blazor-wasm-local'
                  ? res.html
                  : `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; script-src 'unsafe-inline'; form-action 'none';">${res.html}`
              }
              sandbox="allow-scripts allow-forms"
              style={{
                width:
                  deviceViewport === 'mobile'
                    ? '375px'
                    : deviceViewport === 'tablet'
                      ? '768px'
                      : '100%',
                height: '100%',
              }}
              className="border-0 bg-white"
              data-testid="native-preview-iframe"
            />
          </div>
        ) : (
          <div className="p-3 space-y-3 font-mono text-[11.5px]">
            {snapshot.error && (
              <div
                className="rounded border border-[#f14c4c]/60 bg-[#251718] p-2.5 text-[#f48771]"
                data-testid="native-error-box"
              >
                {snapshot.error}
              </div>
            )}

            {res && (
              <div className="flex flex-wrap items-center gap-3 text-[10.5px] text-[#858585]">
                <span>Exit code: {res.exitCode}</span>
                {typeof res.statusCode === 'number' && <span>HTTP {res.statusCode}</span>}
                <span>Duration: {res.durationMs}ms</span>
                {res.truncated && <span className="text-[#cca700]">Output truncated</span>}
              </div>
            )}

            {res?.stdout ? (
              <div>
                <div className="mb-1 text-[10px] uppercase tracking-wider text-[#858585]">
                  stdout / Output
                </div>
                <pre
                  data-testid="native-stdout"
                  className="whitespace-pre-wrap break-words rounded border border-[#2b2b2b] bg-[#1f1f1f] p-3 text-[#d4d4d4] select-text"
                >
                  {res.stdout}
                </pre>
              </div>
            ) : !isBusy && !snapshot.error ? (
              <div className="text-[#858585] py-4">
                Click Run to execute inside the sandboxed {caps?.label || 'WASM'} worker.
              </div>
            ) : null}

            {res?.stderr ? (
              <div>
                <div className="mb-1 text-[10px] uppercase tracking-wider text-[#f48771]">
                  stderr / Diagnostics
                </div>
                <pre
                  data-testid="native-stderr"
                  className="whitespace-pre-wrap break-words rounded border border-[#f14c4c]/40 bg-[#251718] p-3 text-[#f48771] select-text"
                >
                  {res.stderr}
                </pre>
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* Capabilities & Limitations Disclosure */}
      {caps && (
        <details
          className="border-t border-[#2b2b2b] bg-[#181818] px-3 py-1.5 text-[10.5px] text-[#858585]"
          data-testid="native-limitations"
        >
          <summary className="cursor-pointer select-none font-medium text-[#cccccc] hover:text-white">
            Runtime capabilities and sandbox limits ({caps.runtimeName} | {caps.license})
          </summary>
          <ul className="mt-1.5 list-disc pl-4 space-y-0.5 text-[#9e9e9e]">
            {caps.limitations.map((item, idx) => (
              <li key={idx}>{item}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
};

export default NativeRuntimePreview;
