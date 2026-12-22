import type { ProjectFile } from '../../../types/files';
import {
  RUBY_STDLIB_VERSION,
  RUBY_STDLIB_WASM_BYTES,
  RUBY_STDLIB_WASM_SHA256,
  RUBY_STDLIB_WASM_URL,
  RUBY_WASI_SHIM_URL,
  RUBY_WASI_SHIM_VERSION,
  RUBY_WASM_ESM_URL,
  RUBY_WASM_VERSION,
  parseGemfile,
} from '../phpWordPressRubyEcosystem';
import {
  buildWorkerSecurityPreamble,
  buildWorkerSha256Helper,
  clampNativeOutput,
  DEFAULT_NATIVE_EXECUTION_MS,
  MAX_NATIVE_OUTPUT_BYTES,
  sanitizeNativeEntryPath,
  sanitizeWorkspaceFiles,
} from '../security';
import type {
  NativeExecutionRequest,
  NativeExecutionResult,
  NativeLogEntry,
  NativeRuntimeAdapter,
  NativeRuntimeCapabilities,
} from '../types';
import { IsolatedWorkerClient } from '../workerClient';

const RUBY_ALLOWED_PREFIXES = [
  `https://cdn.jsdelivr.net/npm/@ruby/wasm-wasi@${RUBY_WASM_VERSION}/`,
  `https://cdn.jsdelivr.net/npm/@ruby/3.4-wasm-wasi@${RUBY_WASM_VERSION}/`,
  `https://cdn.jsdelivr.net/npm/@bjorn3/browser_wasi_shim@${RUBY_WASI_SHIM_VERSION}/`,
];

export const RUBY_CAPABILITIES: NativeRuntimeCapabilities = {
  id: 'ruby',
  label: `Ruby ${RUBY_STDLIB_VERSION} (ruby.wasm)`,
  runtimeName: `@ruby/wasm-wasi@${RUBY_WASM_VERSION} + @ruby/3.4-wasm-wasi@${RUBY_WASM_VERSION} + @bjorn3/browser_wasi_shim@${RUBY_WASI_SHIM_VERSION} (SHA-256 verified)`,
  license: 'MIT AND (BSD-2-Clause OR Ruby) AND (MIT OR Apache-2.0)',
  supportsTerminalOutput: true,
  supportsHtmlPreview: true,
  supportsInteractiveForms: false,
  supportsPackages: false,
  supportsCancellation: true,
  supportsMultiFile: true,
  experimental: true,
  maxExecutionMs: DEFAULT_NATIVE_EXECUTION_MS,
  maxOutputBytes: MAX_NATIVE_OUTPUT_BYTES,
  limitations: [
    `Runs Ruby ${RUBY_STDLIB_VERSION} + stdlib in an opaque-origin sandboxed Web Worker via WASI Preview 1 (SHA-256 verified).`,
    'Supports multi-file require_relative/lib imports, ARGV/$stdin/$stdout/$stderr, persistent REPL/cell binding, pure-Ruby vendored gems under vendor/, and zero-socket in-process Rack call(env) preview.',
    'Unsupported: native C-extension gems (nokogiri, pg, mysql2, sqlite3, bcrypt, ffi, puma, unicorn, bootsnap), Bundler/RubyGems network installs (blocked by sandbox CSP), Process.fork, raw TCP/UDP sockets, and full Rails/Hanami servers.',
  ],
};

function buildRubyWorkerScript(): string {
  const security = buildWorkerSecurityPreamble(RUBY_ALLOWED_PREFIXES);
  const sha256Helper = buildWorkerSha256Helper();
  return `
${security}
${sha256Helper}
let vm = null;
let knownWorkspacePaths = [];

function toB64Utf8(s) {
  const bytes = new TextEncoder().encode(String(s ?? ''));
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function writeWorkspaceToRuby(files) {
  if (!vm) return;
  const payload = (files || []).map((f) => ({
    path: String(f.path || '').replace(/^\\/+/, ''),
    content: String(f.content ?? ''),
  })).filter((f) => f.path && !f.path.includes('..') && !f.path.includes('\\0'));

  const prevB64 = toB64Utf8(JSON.stringify(knownWorkspacePaths));
  const nextB64 = toB64Utf8(JSON.stringify(payload));
  vm.eval(\`
    require 'base64'
    require 'json'
    require 'fileutils'
    FileUtils.mkdir_p('/workspace')
    JSON.parse(Base64.decode64('\${prevB64}')).each do |old_rel|
      full = File.join('/workspace', old_rel)
      File.delete(full) if File.file?(full)
    end
    JSON.parse(Base64.decode64('\${nextB64}')).each do |entry|
      full = File.join('/workspace', entry['path'])
      FileUtils.mkdir_p(File.dirname(full))
      File.binwrite(full, entry['content'].b)
    end
    $LOAD_PATH.unshift('/workspace/lib') if File.directory?('/workspace/lib') && !$LOAD_PATH.include?('/workspace/lib')
    $LOAD_PATH.unshift('/workspace') unless $LOAD_PATH.include?('/workspace')
    Dir.glob('/workspace/vendor/*/lib').each do |vlib|
      $LOAD_PATH.unshift(vlib) unless $LOAD_PATH.include?(vlib)
    end
  \`);
  knownWorkspacePaths = payload.map((f) => f.path);
}

self.onmessage = async (event) => {
  const { id, method, payload } = event.data || {};
  try {
    if (method === 'init') {
      self.postMessage({ kind: 'progress', label: 'Downloading Ruby ${RUBY_STDLIB_VERSION} WASM (${Math.round(RUBY_STDLIB_WASM_BYTES / (1024 * 1024))} MB)...' });
      const [rubyMod, wasiMod, wasmResp] = await Promise.all([
        import('${RUBY_WASM_ESM_URL}'),
        import('${RUBY_WASI_SHIM_URL}'),
        fetch('${RUBY_STDLIB_WASM_URL}'),
      ]);
      if (!wasmResp.ok) throw new Error('Failed to fetch ruby+stdlib.wasm: HTTP ' + wasmResp.status);
      const buf = await wasmResp.arrayBuffer();
      if (buf.byteLength !== ${RUBY_STDLIB_WASM_BYTES}) {
        throw new Error('ruby+stdlib.wasm byte size mismatch (' + buf.byteLength + ' != ${RUBY_STDLIB_WASM_BYTES})');
      }
      self.postMessage({ kind: 'progress', label: 'Verifying SHA-256 integrity of Ruby WASM...' });
      const hex = await __gbSha256Hex__(buf);
      if (hex !== '${RUBY_STDLIB_WASM_SHA256}') {
        throw new Error('ruby+stdlib.wasm SHA-256 verification failed.');
      }
      self.postMessage({ kind: 'progress', label: 'Compiling Ruby ${RUBY_STDLIB_VERSION} WebAssembly module...' });
      const rubyModule = await WebAssembly.compile(buf);
      const fds = [
        new wasiMod.OpenFile(new wasiMod.File([])),
        new wasiMod.OpenFile(new wasiMod.File([])),
        new wasiMod.OpenFile(new wasiMod.File([])),
        new wasiMod.PreopenDirectory('/', new Map()),
      ];
      const wasi = new wasiMod.WASI([], [], fds, { debug: false });
      const res = await rubyMod.RubyVM.instantiateModule({ module: rubyModule, wasip1: wasi });
      vm = res.vm;
      vm.eval("require 'stringio'; require 'json'; require 'fileutils'; $__gb_binding__ = binding");
      writeWorkspaceToRuby(payload && payload.files);
      self.postMessage({ kind: 'response', id, ok: true, result: { ready: true, rubyVersion: vm.eval('RUBY_VERSION').toString() } });
      return;
    }

    if (method === 'syncFiles') {
      if (vm) writeWorkspaceToRuby((payload && payload.files) || []);
      self.postMessage({ kind: 'response', id, ok: true, result: { synced: true } });
      return;
    }

    if (method === 'execute') {
      if (!vm) throw new Error('Ruby runtime not initialized.');
      const t0 = performance.now();
      const files = (payload && payload.files) || [];
      if (files.length > 0) writeWorkspaceToRuby(files);

      const mode = String((payload && payload.mode) || 'script');
      const relCwd = String((payload && payload.cwd) || '').trim().replace(/^\\/+/, '');
      if (relCwd.includes('..') || relCwd.includes('\\0')) throw new Error('Unsafe Ruby cwd rejected.');
      const absCwd = relCwd ? '/workspace/' + relCwd : '/workspace';
      const stdinStr = String((payload && payload.stdin) || '');
      const args = Array.isArray(payload && payload.args) ? payload.args.map(String) : [];

      let runnerRb = '';
      if (mode === 'repl' || mode === 'cell') {
        const codeB64 = toB64Utf8((payload && payload.code) || '');
        const stdinB64 = toB64Utf8(stdinStr);
        runnerRb = \`
require 'base64'; require 'stringio'; require 'json'
Dir.chdir(\${JSON.stringify(absCwd)}) if File.directory?(\${JSON.stringify(absCwd)})
__gb_out = StringIO.new
__gb_err = StringIO.new
__gb_orig_out, __gb_orig_err, __gb_orig_in = $stdout, $stderr, $stdin
$stdout, $stderr, $stdin = __gb_out, __gb_err, StringIO.new(Base64.decode64('\${stdinB64}').force_encoding('UTF-8'))
__gb_exit = 0
__gb_expr = nil
begin
  __gb_val = eval(Base64.decode64('\${codeB64}').force_encoding('UTF-8'), $__gb_binding__, '<cell>', 1)
  __gb_expr = __gb_val.inspect
rescue SystemExit => e
  __gb_exit = e.status
rescue Exception => e
  __gb_err.puts("#{e.class}: #{e.message}\\n" + (e.backtrace || []).first(10).join("\\n"))
  __gb_exit = 1
ensure
  $stdout, $stderr, $stdin = __gb_orig_out, __gb_orig_err, __gb_orig_in
end
JSON.generate({ stdout: __gb_out.string, stderr: __gb_err.string, exitCode: __gb_exit, cellExpressionResult: __gb_expr })
\`;
      } else if (mode === 'rack') {
        const rawEntry = String((payload && payload.entryFile) || 'app.rb').trim().replace(/^\\/+/, '');
        if (!rawEntry || rawEntry.includes('..') || rawEntry.includes('\\0')) throw new Error('Unsafe Rack entry path.');
        const absEntry = '/workspace/' + rawEntry;
        const reqPathB64 = toB64Utf8((payload && payload.requestPath) || '/');
        const reqMethod = String((payload && payload.method) || 'GET').toUpperCase();
        const reqBodyB64 = toB64Utf8((payload && payload.body) || '');
        const reqCtB64 = toB64Utf8((payload && payload.contentType) || '');
        runnerRb = \`
require 'base64'; require 'stringio'; require 'json'; require 'uri'
Dir.chdir('/workspace')
__gb_out = StringIO.new
__gb_err = StringIO.new
__gb_orig_out, __gb_orig_err = $stdout, $stderr
$stdout, $stderr = __gb_out, __gb_err
__gb_status = 500
__gb_mime = 'text/plain; charset=utf-8'
__gb_body = ''
__gb_path = '/'
begin
  u = URI.parse(Base64.decode64('\${reqPathB64}').force_encoding('UTF-8'))
  __gb_path = u.path.to_s.empty? ? '/' : u.path
  load \${JSON.stringify(absEntry)}
  raise 'Rack entrypoint must define APP or app responding to #call' unless defined?(APP) && APP.respond_to?(:call)
  env = {
    'REQUEST_METHOD' => \${JSON.stringify(reqMethod)},
    'PATH_INFO' => __gb_path,
    'QUERY_STRING' => u.query.to_s,
    'SERVER_NAME' => 'ruby.local',
    'SERVER_PORT' => '80',
    'rack.input' => StringIO.new(Base64.decode64('\${reqBodyB64}').force_encoding('UTF-8')),
    'CONTENT_TYPE' => Base64.decode64('\${reqCtB64}').force_encoding('UTF-8'),
  }
  st, hdrs, body_enum = APP.call(env)
  __gb_status = st.to_i
  hdrs.each { |k, v| __gb_mime = v.to_s if k.to_s.downcase == 'content-type' }
  chunks = []
  body_enum.each { |c| chunks << c.to_s }
  __gb_body = chunks.join
rescue Exception => e
  __gb_err.puts("#{e.class}: #{e.message}\\n" + (e.backtrace || []).first(10).join("\\n"))
  __gb_status = 500
ensure
  $stdout, $stderr = __gb_orig_out, __gb_orig_err
end
JSON.generate({ stdout: __gb_out.string, stderr: __gb_err.string, statusCode: __gb_status, mimeType: __gb_mime, body: __gb_body, currentPath: __gb_path })
\`;
      } else {
        const rawEntry = String((payload && payload.entryFile) || 'main.rb').trim().replace(/^\\/+/, '');
        if (!rawEntry || rawEntry.includes('..') || rawEntry.includes('\\0')) throw new Error('Unsafe Ruby script path.');
        const absEntry = '/workspace/' + rawEntry;
        const stdinB64 = toB64Utf8(stdinStr);
        const argsB64 = toB64Utf8(JSON.stringify(args));
        runnerRb = \`
require 'base64'; require 'stringio'; require 'json'
Dir.chdir(\${JSON.stringify(absCwd)}) if File.directory?(\${JSON.stringify(absCwd)})
__gb_out = StringIO.new
__gb_err = StringIO.new
__gb_orig_out, __gb_orig_err, __gb_orig_in = $stdout, $stderr, $stdin
__gb_orig_argv = ARGV.dup
$stdout, $stderr, $stdin = __gb_out, __gb_err, StringIO.new(Base64.decode64('\${stdinB64}').force_encoding('UTF-8'))
ARGV.replace(JSON.parse(Base64.decode64('\${argsB64}')))
__gb_exit = 0
begin
  raise Errno::ENOENT, 'Ruby entrypoint not found: ' + \${JSON.stringify(rawEntry)} unless File.file?(\${JSON.stringify(absEntry)})
  load \${JSON.stringify(absEntry)}
rescue SystemExit => e
  __gb_exit = e.status
rescue Exception => e
  __gb_err.puts("#{e.class}: #{e.message}\\n" + (e.backtrace || []).first(12).join("\\n"))
  __gb_exit = 1
ensure
  ARGV.replace(__gb_orig_argv)
  $stdout, $stderr, $stdin = __gb_orig_out, __gb_orig_err, __gb_orig_in
end
JSON.generate({ stdout: __gb_out.string, stderr: __gb_err.string, exitCode: __gb_exit })
\`;
      }

      const rawJson = vm.eval(runnerRb).toString();
      const parsed = JSON.parse(rawJson);
      const durationMs = Math.round(performance.now() - t0);
      if (mode === 'rack') {
        const isHtml = String(parsed.mimeType || '').toLowerCase().includes('html');
        self.postMessage({
          kind: 'response',
          id,
          ok: true,
          result: {
            stdout: isHtml ? parsed.stdout : parsed.body,
            stderr: parsed.stderr || '',
            html: isHtml ? parsed.body : undefined,
            statusCode: parsed.statusCode,
            mimeType: parsed.mimeType,
            currentPath: parsed.currentPath,
            exitCode: parsed.statusCode >= 500 ? 1 : 0,
            durationMs,
          },
        });
      } else {
        self.postMessage({
          kind: 'response',
          id,
          ok: true,
          result: {
            stdout: parsed.stdout || '',
            stderr: parsed.stderr || '',
            exitCode: Number(parsed.exitCode) || 0,
            cellExpressionResult: parsed.cellExpressionResult ?? undefined,
            durationMs,
          },
        });
      }
      return;
    }

    throw new Error('Unknown Ruby worker method: ' + method);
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

export class RubyWorkerAdapter implements NativeRuntimeAdapter {
  public readonly id = 'ruby' as const;
  public readonly capabilities = RUBY_CAPABILITIES;
  private client = new IsolatedWorkerClient(buildRubyWorkerScript, false, RUBY_ALLOWED_PREFIXES);

  public async init(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void> {
    const safeFiles = sanitizeWorkspaceFiles(files);
    for (const gem of parseGemfile(files)) {
      if (gem.status === 'incompatible-native') {
        onLog({ level: 'warn', message: `Unsupported native gem "${gem.name}": ${gem.reason}` });
      }
    }
    onLog({ level: 'info', message: `Initializing Ruby ${RUBY_STDLIB_VERSION} (ruby.wasm ${RUBY_WASM_VERSION})...` });
    await this.client.call('init', { files: safeFiles }, 120_000, onLog, onProgress);
    onLog({ level: 'success', message: `Ruby ${RUBY_STDLIB_VERSION} WebAssembly runtime ready.` });
  }

  public async syncFiles(files: ProjectFile[]): Promise<void> {
    if (!this.client.isAlive()) return;
    await this.client.call('syncFiles', { files: sanitizeWorkspaceFiles(files) }, 15_000);
  }

  public async execute(
    request: NativeExecutionRequest,
    onLog: (entry: NativeLogEntry) => void,
  ): Promise<NativeExecutionResult> {
    const mode = request.mode ?? 'script';
    const safeFiles = sanitizeWorkspaceFiles(
      (request as NativeExecutionRequest & { _files?: ProjectFile[] })._files ?? [],
    );
    let entryFile = 'main.rb';
    if (mode !== 'repl' && mode !== 'cell') {
      try {
        entryFile = sanitizeNativeEntryPath(request.entryFile || (mode === 'rack' ? 'app.rb' : 'main.rb'));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        onLog({ level: 'error', message: msg });
        return { ok: false, stdout: '', stderr: msg, exitCode: 1, durationMs: 0, error: msg };
      }
    }

    let safeCwd = '';
    if (request.cwd?.trim() && request.cwd.trim() !== '.' && request.cwd.trim() !== './') {
      try {
        safeCwd = sanitizeNativeEntryPath(request.cwd, '');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, stdout: '', stderr: msg, exitCode: 1, durationMs: 0, error: msg };
      }
    }

    onLog({ level: 'info', message: `ruby (${mode}) ${entryFile}` });

    try {
      const res = await this.client.call<{
        stdout: string;
        stderr: string;
        exitCode: number;
        durationMs: number;
        html?: string;
        statusCode?: number;
        mimeType?: string;
        currentPath?: string;
        cellExpressionResult?: string;
      }>(
        'execute',
        {
          mode,
          entryFile,
          files: safeFiles,
          cwd: safeCwd,
          args: request.args,
          stdin: request.stdin,
          code: request.code,
          requestPath: request.requestPath,
          method: request.method,
          body: request.body,
          contentType: request.contentType,
        },
        this.capabilities.maxExecutionMs,
        onLog,
      );

      const outClamped = clampNativeOutput(res.stdout || '');
      const errClamped = clampNativeOutput(res.stderr || '');
      const ok = res.exitCode === 0;
      if (outClamped.text) onLog({ level: ok ? 'info' : 'warn', message: outClamped.text });
      if (errClamped.text) onLog({ level: 'error', message: errClamped.text });

      return {
        ok,
        stdout: outClamped.text,
        stderr: errClamped.text,
        exitCode: res.exitCode,
        html: res.html,
        statusCode: res.statusCode,
        mimeType: res.mimeType,
        currentPath: res.currentPath,
        cellExpressionResult: res.cellExpressionResult,
        durationMs: res.durationMs,
        truncated: outClamped.truncated || errClamped.truncated,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onLog({ level: 'error', message: msg });
      return { ok: false, stdout: '', stderr: msg, exitCode: 1, durationMs: 0, error: msg };
    }
  }

  public cancel(onLog?: (entry: NativeLogEntry) => void): void {
    this.client.cancel('Ruby execution cancelled; worker terminated.', onLog);
  }

  public async reset(
    files: ProjectFile[],
    onLog: (entry: NativeLogEntry) => void,
    onProgress?: (label: string) => void,
  ): Promise<void> {
    this.client.terminate();
    this.client = new IsolatedWorkerClient(buildRubyWorkerScript, false, RUBY_ALLOWED_PREFIXES);
    await this.init(files, onLog, onProgress);
  }

  public dispose(): void {
    this.client.terminate();
  }
}
