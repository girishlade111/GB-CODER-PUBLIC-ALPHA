import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface ApiServerResponse {
  statusCode?: number;
  headersSent?: boolean;
  setHeader: (name: string, value: string) => void;
  status?: (code: number) => ApiServerResponse;
  json?: (data: unknown) => ApiServerResponse;
  send?: (data: unknown) => ApiServerResponse;
  end: (chunk?: string | Buffer) => void;
}

interface ApiServerRequest {
  method?: string;
  url?: string;
  body?: unknown;
  query?: Record<string, string>;
  [Symbol.asyncIterator]?: () => AsyncIterableIterator<Buffer | string>;
}

/**
 * API routes are nested file names like `ai` and `preview/sync`.
 *
 * This is a security boundary, not validation for its own sake. The request URL is
 * joined onto the `api/` directory and then `require()`d and invoked as a handler,
 * so a route containing `..` resolves outside that directory and makes the server
 * load and run any `.js` file it can name — `server/index.js` itself included.
 * Node's HTTP server does not normalise the URL before a middleware sees it, so
 * `GET /api/../server/index` arrives here verbatim.
 *
 * Dots are excluded from the character class, which is what makes traversal
 * impossible rather than merely unlikely: no combination of accepted segments can
 * produce a path outside `api/`.
 */
const SAFE_API_ROUTE = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;

/** Matches the `express.json({ limit: '10mb' })` the standalone server uses. */
const MAX_API_BODY_BYTES = 10 * 1024 * 1024;

/**
 * True when the peer is this machine.
 *
 * `host: true` below binds the dev server to every interface so a phone on the
 * same Wi-Fi can load the app for the QR mobile preview. That is a genuine need,
 * but it also means the `/api/*` handlers are LAN-reachable — and those handlers
 * spend the operator's LLM key with no authentication of their own.
 *
 * The split this makes is the useful one: a phone needs the *app*, which is
 * static, and never needs the API. A developer's own browser is always loopback.
 * So loopback-only leaves mobile preview working while denying the paid endpoints
 * to every other device on the network.
 *
 * The middleware also registers before Vite's own CORS handling, so an Origin
 * check here cannot be relied on — the peer address cannot be forged by a header.
 */
const isLoopbackPeer = (address: string | undefined): boolean => {
  if (!address) return false;
  // IPv4-mapped IPv6 arrives as '::ffff:127.0.0.1'.
  const normalized = address.startsWith('::ffff:') ? address.slice(7) : address;
  return normalized === '127.0.0.1' || normalized === '::1' || /^127\./.test(normalized);
};

function localApiPlugin(): Plugin {
  return {
    name: 'local-api-handler',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (req.url === '/' || req.url === '') {
          res.statusCode = 302;
          res.setHeader('Location', '/app/');
          res.end();
          return;
        }

        const reqPathOnly = (req.url || '').split('?')[0];
        if (reqPathOnly === '/badges/open-in-gbcoder.svg') {
          req.url = '/app/badges/open-in-gbcoder.svg';
          return next();
        }
        if (
          (reqPathOnly === '/github' ||
            reqPathOnly.startsWith('/github/') ||
            reqPathOnly === '/ide' ||
            reqPathOnly === '/ide/' ||
            reqPathOnly === '/preview-popout' ||
            reqPathOnly.startsWith('/preview/')) &&
          req.method === 'GET'
        ) {
          req.url = '/app/';
          return next();
        }

        if (!req.url?.startsWith('/api/')) {
          return next();
        }

        /*
         * These handlers are unauthenticated and spend the operator's LLM key, so
         * they are for the developer on this machine and nobody else — see
         * `isLoopbackPeer`. Refused with a plain 403 rather than a CORS error, so
         * the reason is unambiguous when someone tries this from a phone.
         */
        if (!isLoopbackPeer(req.socket.remoteAddress)) {
          res.statusCode = 403;
          res.end(JSON.stringify({ error: 'The local API is only reachable from the machine running it.' }));
          return;
        }

        const urlPath = req.url.split('?')[0];
        const route = decodeURIComponent(urlPath.replace(/^\/api\//, ''));

        if (/^sandbox(?:\/|$)/i.test(route)) {
          res.statusCode = 410;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              error: 'Remote sandbox execution has been permanently disabled. GB Coder executes user code exclusively in the browser.',
              code: 'REMOTE_EXECUTION_DISABLED',
              executionMode: 'browser-only',
            }),
          );
          return;
        }

        if (!SAFE_API_ROUTE.test(route)) {
          // Falls through to Vite's 404 rather than 400, so a bad route looks the
          // same as a missing one and cannot be used to probe the filesystem.
          return next();
        }

        /*
         * Resolve against `api/` first, then `dev-api/`.
         *
         * `dev-api/` holds handlers that are useful locally but must not be deployed
         * — a Redis connectivity probe and the LAN-address lookup. Both were in `api/`,
         * where being present is enough to publish a live function, and the pair pushed
         * the count to 14 against Vercel's twelve-function Hobby limit, so every deploy
         * failed at upload with the build itself succeeding.
         *
         * Each candidate directory is checked independently: a route that escapes one
         * must not then be tried against the other.
         */
        const searchDirs = [path.resolve(__dirname, 'api'), path.resolve(__dirname, 'dev-api')];

        let handlerFile: string | undefined;
        for (const dir of searchDirs) {
          // Second gate, independent of the regex above, and re-applied per directory.
          const candidateFile = path.resolve(dir, `${route}.js`);
          if (!candidateFile.startsWith(dir + path.sep)) continue;
          if (fs.existsSync(candidateFile)) {
            handlerFile = candidateFile;
            break;
          }
        }

        if (!handlerFile) {
          return next();
        }

        try {
          const apiRes = res as unknown as ApiServerResponse;
          if (!apiRes.status) {
            apiRes.status = function (code: number) {
              this.statusCode = code;
              return this;
            };
          }
          if (!apiRes.json) {
            apiRes.json = function (data: unknown) {
              if (!this.headersSent) {
                this.setHeader('Content-Type', 'application/json');
              }
              this.end(JSON.stringify(data));
              return this;
            };
          }
          if (!apiRes.send) {
            apiRes.send = function (data: unknown) {
              this.end(typeof data === 'string' ? data : JSON.stringify(data));
              return this;
            };
          }

          const apiReq = req as unknown as ApiServerRequest;

          if (['POST', 'PUT', 'PATCH'].includes(req.method || '')) {
            if (!apiReq.body) {
              /*
               * Bounded because this middleware has no reverse proxy in front of it
               * in development, and `express.json({ limit })` — which the standalone
               * server uses — has no equivalent here. Without a cap, a single
               * streaming request can grow the heap until the dev server dies.
               */
              const declared = Number(req.headers['content-length'] ?? 0);
              if (declared > MAX_API_BODY_BYTES) {
                res.statusCode = 413;
                res.end(JSON.stringify({ error: 'Request body too large.' }));
                return;
              }

              const chunks: Buffer[] = [];
              let size = 0;
              for await (const chunk of req) {
                const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
                size += buffer.length;
                if (size > MAX_API_BODY_BYTES) {
                  res.statusCode = 413;
                  res.end(JSON.stringify({ error: 'Request body too large.' }));
                  return;
                }
                chunks.push(buffer);
              }

              const bodyStr = Buffer.concat(chunks).toString('utf-8');
              try {
                apiReq.body = bodyStr ? JSON.parse(bodyStr) : {};
              } catch {
                apiReq.body = bodyStr;
              }
            }
          }

          if (!apiReq.query && req.url.includes('?')) {
            const searchParams = new URL(req.url, 'http://localhost').searchParams;
            const queryObj: Record<string, string> = {};
            searchParams.forEach((val, key) => { queryObj[key] = val; });
            apiReq.query = queryObj;
          }

          const resolvedPath = require.resolve(handlerFile);
          delete require.cache[resolvedPath];
          const handler = require(resolvedPath);
          const fn = typeof handler === 'function' ? handler : handler.default || handler;
          await fn(apiReq, apiRes);
        } catch (err: unknown) {
          console.error(`[local-api-handler] error on ${urlPath}:`, err);
          if (!res.headersSent) {
            const { wantsStatusHtml, sendStatusPage } = require('./api/_lib/status-response.cjs');
            if (wantsStatusHtml(req)) { sendStatusPage(res, 500); return; }
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            /*
             * A constant message. `err.message` from a failed `require` embeds the
             * absolute path of the file it could not find, which turns this
             * dispatcher into a filesystem oracle for anyone who can reach it.
             * The detail is already in the log above.
             */
            res.end(JSON.stringify({ error: 'Internal Server Error' }));
          }
        }
      });
    },
  };
}

const lazyEditorCssAssets = new Set<string>();

function offlineEditorManifestPlugin(): Plugin {
  return {
    name: 'offline-editor-manifest',
    apply: 'build',
    generateBundle(_options, bundle) {
      lazyEditorCssAssets.clear();
      const required = new Set<string>();
      const optional = new Set<string>();
      const visitChunk = (fileName: string, seen: Set<string>, trackCssAsLazy = false) => {
        if (seen.has(fileName)) return;
        seen.add(fileName);
        const item = bundle[fileName];
        if (!item) return;
        required.add(`/app/${fileName}`);
        if (item.type === 'chunk') {
          for (const imp of item.imports) visitChunk(imp, seen, false);
          const meta = (item as { viteMetadata?: { importedCss?: Set<string>; importedAssets?: Set<string> } }).viteMetadata;
          if (meta?.importedCss) {
            for (const css of meta.importedCss) {
              required.add(`/app/${css}`);
              if (trackCssAsLazy) lazyEditorCssAssets.add(`/app/${css}`);
            }
          }
          if (meta?.importedAssets) {
            for (const asset of meta.importedAssets) {
              if (/\.worker-[^/]+\.js$/i.test(asset)) {
                if (/ts\.worker-/i.test(asset)) optional.add(`/app/${asset}`);
                else required.add(`/app/${asset}`);
              } else if (/\.(?:ttf|woff2?)$/i.test(asset)) {
                required.add(`/app/${asset}`);
              }
            }
          }
        }
      };

      const seen = new Set<string>();
      for (const [fileName, item] of Object.entries(bundle)) {
        if (item.type !== 'chunk') continue;
        if (
          /^assets\/(?:fullstackFeature|monaco-react|editor\.main|editor\.api|NewProjectModal|ProjectTabBar|SnapshotManagerModal|SnippetManagerModal|FileTimelinePanel|FileTimelineDiffModal|html|htmlMode|css|cssMode|jsonMode|javascript|typescript|tsMode)-[^/]+\.js$/i.test(fileName) &&
          !/^assets\/typescript-compiler-/i.test(fileName)
        ) {
          visitChunk(fileName, seen, /^assets\/editor\.main-[^/]+\.js$/i.test(fileName));
        }
      }

      for (const fileName of Object.keys(bundle)) {
        if (/^assets\/(?:editor|html|css|json)\.worker-[^/]+\.js$/i.test(fileName)) {
          required.add(`/app/${fileName}`);
        } else if (/^assets\/ts\.worker-[^/]+\.js$/i.test(fileName)) {
          optional.add(`/app/${fileName}`);
        }
      }

      // Exclude already-precached entry files? Keep them harmlessly so readiness confirms them too.
      const sortedRequired = Array.from(required).sort();
      const sortedOptional = Array.from(optional).sort();
      let h = 2166136261;
      const joined = `${sortedRequired.join('\n')}::${sortedOptional.join('\n')}`;
      for (let i = 0; i < joined.length; i += 1) {
        h ^= joined.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
      }

      this.emitFile({
        type: 'asset',
        fileName: 'offline-editor-manifest.json',
        source: JSON.stringify(
          {
            schemaVersion: 1,
            buildId: `ed-${h.toString(16).padStart(8, '0')}`,
            required: sortedRequired,
            optional: sortedOptional,
          },
          null,
          2,
        ),
      });
    },
  };
}

function stripMockProviderPlugin(): Plugin {
  const virtualId = '\0gbcoder:prod-mock-provider-stub';
  return {
    name: 'strip-mock-provider-in-prod',
    apply: 'build',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer) return null;
      if (/(?:^|\/)mockProvider(?:\.ts)?$/.test(source) && importer.includes('services')) {
        return virtualId;
      }
      return null;
    },
    load(id) {
      if (id !== virtualId) return null;
      return `
        export class MockProvider {
          constructor() {
            throw new Error('MockProvider is disabled in production builds.');
          }
          static setScenarioHandler() {}
        }
      `;
    },
  };
}

const appBase = process.env.VITE_BASE_PATH || '/app/';
const outDir = process.env.VITE_OUT_DIR || 'dist/app';

// https://vitejs.dev/config/
export default defineConfig({
  base: appBase,
  plugins: [
    localApiPlugin(),
    stripMockProviderPlugin(),
    offlineEditorManifestPlugin(),
    react({
      // Exclude storybook stories
      exclude: [],
    }),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      // Only include small essential app-shell icons; large branding PNGs cache lazily on demand.
      includeAssets: [
        'favicon.ico',
        'favicon-16x16.png',
        'favicon-32x32.png',
        'apple-touch-icon.png',
        'android-chrome-192x192.png',
        'favicon.svg',
        'robots.txt',
      ],
      manifest: {
        name: 'GB Coder',
        short_name: 'GB Coder',
        description: 'Advanced web code editor with AI assistance',
        theme_color: '#1e1e1e',
        background_color: '#1e1e1e',
        display: 'standalone',
        start_url: '/app/',
        scope: '/app/',
        icons: [
          {
            src: '/app/favicon.ico',
            sizes: '64x64 32x32 24x24 16x16',
            type: 'image/x-icon',
          },
          {
            src: '/app/android-chrome-192x192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: '/app/android-chrome-512x512.png',
            sizes: '512x512',
            type: 'image/png',
          },
        ],
      },
      workbox: {
        // Precache essential application-shell assets only. Heavy editors, compilers,
        // workers, templates, and WASM runtimes are cached lazily via runtimeCaching.
        globPatterns: [
          'index.html',
          'manifest.webmanifest',
          'offline-editor-manifest.json',
          'assets/index-*.{js,css}',
          'assets/react-core-*.js',
          'assets/SessionRecoveryModal-*.js',
          'assets/authService-*.js',
        ],
        globIgnores: [
          '**/gbcoder-logo*.png',
          '**/android-chrome-512x512.png',
          '**/sitemap.xml',
          'assets/*.worker-*.js',
          'assets/editor.main-*.{js,css}',
          'assets/typescript-compiler-*.js',
          'assets/vue-compiler-*.js',
          'assets/fullstackFeature-*.js',
        ],
        maximumFileSizeToCacheInBytes: 2 * 1024 * 1024,
        cleanupOutdatedCaches: true,
        manifestTransforms: [
          (entries) => ({
            manifest: entries.filter((entry) => !lazyEditorCssAssets.has(`/app/${entry.url}`)),
            warnings: [],
          }),
        ],
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            // Lazy hashed JS/CSS chunks and local icon fonts (Monaco, codicons, compilers, templates, workers)
            urlPattern: /\/app\/assets\/.*\.(?:js|css|ttf|woff2?)(?:\?.*)?$/i,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'gbcoder-app-chunks-cache',
              matchOptions: {
                ignoreSearch: true,
                // Content-hashed same-origin bundles must match whether warmed by fetch()
                // (no Origin header) or requested by ES module import() (sends Origin).
                ignoreVary: true,
              },
              expiration: {
                maxEntries: 150,
                maxAgeSeconds: 60 * 60 * 24 * 14,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'gbcoder-google-fonts-cache',
              expiration: {
                maxEntries: 10,
                maxAgeSeconds: 60 * 60 * 24 * 365,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
          {
            urlPattern: /^https:\/\/cdn\.jsdelivr\.net\/.*/i,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'gbcoder-cdn-jsdelivr-cache',
              expiration: {
                maxEntries: 50,
                maxAgeSeconds: 60 * 60 * 24 * 7,
              },
            },
          },
          {
            urlPattern: /^https:\/\/unpkg\.com\/.*/i,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'gbcoder-unpkg-cache',
              expiration: {
                maxEntries: 50,
                maxAgeSeconds: 60 * 60 * 24 * 7,
              },
            },
          },
          {
            urlPattern: /^https:\/\/esm\.sh\/.*/i,
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'gbcoder-esm-sh-cache',
              expiration: {
                maxEntries: 50,
                maxAgeSeconds: 60 * 60 * 24 * 7,
              },
            },
          },
          {
            urlPattern: /\.(?:png|jpg|jpeg|svg|gif|webp)$/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'gbcoder-images-cache',
              expiration: {
                maxEntries: 100,
                maxAgeSeconds: 60 * 60 * 24 * 30,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
    }),
  ],
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    include: [
      'react',
      'react-dom',
      'lucide-react',
    ],
    exclude: [
      '@monaco-editor/react',
      'monaco-editor',
    ],
    esbuildOptions: {
      target: 'esnext',
    },
  },
  build: {
    outDir,
    emptyOutDir: true,
    target: 'esnext',
    minify: 'esbuild',
    sourcemap: false,
    cssCodeSplit: true,
    rollupOptions: {
      external: (id) => id.includes('@lmnr-ai/lmnr'),
      output: {
        chunkFileNames: (chunkInfo) => {
          // Monaco >=0.56 moved its full entry point from editor.main.js to esm/vs/index.js.
          // Rename only that emitted chunk via chunkFileNames (which does not alter Rollup's
          // dynamic chunk graph) so it never collides with Workbox's `assets/index-*` precache glob.
          if (
            chunkInfo.name === 'index' &&
            chunkInfo.moduleIds.some((id) => /node_modules[\\/]monaco-editor[\\/]esm[\\/]vs[\\/]index\.js$/.test(id))
          ) {
            return 'assets/editor.main-[hash].js';
          }
          return 'assets/[name]-[hash].js';
        },
        manualChunks: (id) => {
          // Monaco Editor - separate chunk (loaded lazily)
          if (id.includes('@monaco-editor')) return 'monaco-react';
          // Let Rollup keep the engine behind LocalMonacoEditor's dynamic import.
          // Grouping worker URL wrappers or shared helpers with it makes it eager.
          if (id.includes('monaco-editor')) return undefined;

          // TypeScript compiler - separate chunk (loaded lazily for TS/TSX mode only)
          if (id.includes('node_modules') && id.includes('typescript')) {
            return 'typescript-compiler';
          }

          // Client-side bundler for multi-file React/Vue projects. Both are
          // heavy and only needed once a framework project is opened, so they
          // must stay out of the entry chunk. Checked before the generic
          // node_modules buckets below so they are not swept into react-core.
          /*
           * esbuild-wasm is left unbucketed for the same reason as JSZip: it is
           * CommonJS, so naming its chunk captured the shared interop helper and
           * created a static edge from the React chunk into it. Its only entry
           * point is a dynamic import in the project bundler, which is enough
           * for Rollup to split it correctly on its own.
           */
          if (id.includes('@vue/compiler-sfc') || id.includes('@vue/compiler-')) {
            return 'vue-compiler';
          }
          
          // React ecosystem - core chunk
          if (id.includes('node_modules')) {
            /*
             * `qrcode.react` is excluded before this bucket, not after it. Its
             * package name contains the substring `react`, so the generic test
             * below matched it and parked ~20 KB of QR encoder inside
             * `react-core` — a chunk the browser preloads for first paint. The
             * library is only reachable from the lazily-loaded mobile-preview
             * dialog, so it belongs behind that dynamic import.
             *
             * Matched on the path segment after `node_modules/` so a file merely
             * being *used by* React (or any unrelated `react-` prefixed package)
             * cannot trip this.
             */
            if (/node_modules[\\/]qrcode\.react[\\/]/.test(id)) {
              return undefined;
            }
            if (id.includes('react') || id.includes('react-dom') || id.includes('scheduler')) {
              return 'react-core';
            }
            if (id.includes('lucide-react')) {
              return 'ui-icons';
            }
            if (id.includes('@vercel') || id.includes('web-vitals')) {
              return 'analytics';
            }
            if (id.includes('axios')) {
              return 'http-client';
            }
            /*
             * JSZip is deliberately NOT bucketed by hand.
             *
             * Naming a chunk for a CommonJS dependency parks Rollup's generated
             * interop helper inside that chunk. React is also CommonJS and needs
             * the same helper, which created a *static* edge from `react-core`
             * into the JSZip chunk and pulled 95 kB of zip code into first paint
             * even though every `import('jszip')` in the app is dynamic.
             *
             * Left unbucketed, Rollup derives the chunk from the dynamic import
             * boundary and keeps the shared helper somewhere neutral.
             */
            if (id.includes('react-diff-viewer')) {
              return 'diff-tools';
            }
            if (id.includes('xterm')) {
              return 'terminal';
            }
            if (id.includes('prettier')) {
              return 'formatter';
            }
          }

          /*
           * Application code is deliberately NOT grouped by hand.
           *
           * Two manual buckets used to exist here, `critical-ui` and
           * `deferred-components`, and they actively defeated code splitting.
           * `manualChunks` decides which *chunk* a module lands in, not whether
           * that chunk is eager: putting a lazily-imported module in a chunk
           * that also contains a statically-imported one makes the whole chunk
           * statically reachable, so Vite emits a `modulepreload` for it.
           *
           * Concretely, `EnhancedConsole` is loaded via React.lazy but was
           * grouped into `critical-ui` alongside `NavigationBar`, which dragged
           * it — and through it xterm (275 kB) — into first paint. The chunk
           * named `deferred-components` was preloaded for the same reason.
           *
           * Returning undefined lets Rollup split along the real dynamic
           * `import()` boundaries, which is the only thing that actually
           * determines what loads when.
           */
          return undefined;
        },
      },
    },
    chunkSizeWarningLimit: 500,
    commonjsOptions: {
      include: [/node_modules/],
    },
  },
  esbuild: {
    drop: process.env.NODE_ENV === 'production' ? ['console', 'debugger'] : [],
    legalComments: 'none',
  },
  server: {
    /*
     * Bind every interface, not just loopback.
     *
     * Required by the QR mobile preview: a phone on the same Wi-Fi reaches the
     * dev server through this machine's LAN address, and Vite's default
     * `localhost` bind makes that impossible. `/api/preview/lan-info` reports
     * the address so the QR code can encode it.
     *
     * Only affects `npm run dev`. `server/index.js` stays on 127.0.0.1 because
     * it hands out PTY shells, which must not be reachable from the network.
     */
    host: true,
    headers: {
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Opener-Policy': 'same-origin',
    },
    /*
     * The `/terminal` WebSocket proxy to server/index.js has been removed.
     *
     * It existed to forward the PTY terminal, and it defeated the only boundary
     * protecting that shell. `server/index.js` binds 127.0.0.1 specifically because
     * it hands out a real shell, but this proxy sat in front of it on a server
     * bound to every interface — and http-proxy forwards the request headers
     * verbatim, so a caller on the LAN simply omitted `Origin` and passed the
     * check. Net effect: a LAN-reachable shell, while the comment above
     * `host: true` claimed the opposite.
     *
     * Re-add this only alongside a shared-secret handshake on the upgrade path.
     * A WebSocket cannot carry an Authorization header, so the secret has to be a
     * query parameter, and that is only safe if the peer is loopback.
     */
  },
  preview: {
    headers: {
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Opener-Policy': 'same-origin',
    },
    port: 4173,
  },
});
