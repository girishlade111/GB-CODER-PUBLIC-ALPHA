# Unified Template Registry Guide (Phase 12)

`src/services/templates/unifiedTemplateRegistry.ts` is the single authoritative catalog for all framework starters, ready-made website templates, preserved legacy static templates, and custom user templates in GB Coder.

## Core Files

- `src/services/templates/templateTypes.ts`: Shared TypeScript contracts (`UnifiedTemplateDescriptor`, `UnifiedTemplateCategory`, `TemplateStartupConfig`, `TemplateVerificationStatus`).
- `src/services/templates/templateCatalogData.ts`: Lightweight metadata and lazy dynamic `import()` loaders. Never statically import multi-file template payloads here.
- `src/services/templates/unifiedTemplateRegistry.ts`: Validation, deduplication, alias resolution, category filtering, lazy file generation, compatibility checks, and custom/favorite/recent persistence.
- `src/services/enhancedTemplateService.ts`: Compatibility facade delegating to `unifiedTemplateRegistry`.
- `src/components/projects/dashboardTemplatesCatalog.tsx`: UI projection helpers and Lucide icon renderers consumed by Dashboard Home, Templates View, `NewProjectModal`, and `TemplateSelectorModal`.

## Supported Categories

`ALL_UNIFIED_CATEGORIES` defines 10 categories:

1. `Popular`
2. `Frontend`
3. `Backend`
4. `Fullstack`
5. `Docs/Blogs/Slides`
6. `Creative`
7. `Mobile/VR`
8. `Vanilla`
9. `Native Languages`
10. `Ready-Made Websites`

Entries may belong to multiple categories without duplicating IDs. `getUnifiedCategoriesWithCounts()` hides empty categories automatically until a runtime is registered for them.

## Verification Statuses

Every template must declare an honest `verificationStatus`:

- `verified`: Tested and ready in WebContainer or static browser preview.
- `experimental`: Runs in WebContainer with resource or bundler caveats (for example Next.js 16 App Router, Astro, Angular).
- `cli-only`: Executes in the WebContainer terminal without an HTTP dev server (`autoStart: false`).
- `simulated`: Client-side React simulation of another router/runtime (`supportStatus: 'client_simulated'`).
- `unsupported`: Cannot execute in browser WebContainer (`generateFiles` rejects).
- `planned`: Reserved milestone slot, hidden from active starter lists (`generateFiles` rejects).

## Adding a Framework in Phases 13 to 19

1. Create a lazy generator module under `src/services/templates/starters/<framework>.ts` exporting a factory that returns `TemplatePayload` (`{ files: Array<{ path: string; content: string }> }`).
2. Add a `TemplateRegistryEntry` to `BUILTIN_REGISTRY_ENTRIES` in `src/services/templates/templateCatalogData.ts`, or register dynamically at runtime using `registerUnifiedTemplate`:

```ts
import { registerUnifiedTemplate } from '../services/templates/unifiedTemplateRegistry';

registerUnifiedTemplate(
  {
    id: 'svelte-vite-starter',
    aliases: ['svelte'],
    name: 'Svelte (Vite)',
    title: 'Svelte (Vite)',
    description: 'Svelte 5 Vite starter running inside WebContainer.',
    kind: 'starter',
    framework: 'svelte',
    language: 'TypeScript',
    languageVariant: 'Svelte + TypeScript',
    category: 'framework',
    categories: ['Frontend'],
    difficulty: 'beginner',
    author: 'GB Coder',
    supportStatus: 'ready',
    verificationStatus: 'verified',
    runtimeType: 'webcontainer',
    projectType: 'plain',
    recommendedEditor: 'vscode',
    packageManager: 'npm',
    entry: 'src/App.svelte',
    dependencies: { svelte: '^5.0.0' },
    devDependencies: { vite: '^5.4.11', '@sveltejs/vite-plugin-svelte': '^4.0.0' },
    startupConfig: {
      requiresInstall: true,
      requiresBuildStep: true,
      devCommand: 'npm run dev',
      buildCommand: 'npm run build',
      defaultPort: 5173,
      executionKind: 'dev-server',
      autoInstall: true,
      autoStart: true,
    },
    icon: 'globe',
    iconKey: 'globe',
    badge: 'Ready · WebContainer',
    tags: ['svelte', 'vite', 'typescript'],
    isOfficial: true,
    requiresBuildStep: true,
    runtimeNotes: 'Runs Svelte Vite dev server in WebContainer.',
  },
  () => import('./starters/svelteStarter').then((m) => m.createSvelteStarterPayload()),
);
```

3. Verify registry integrity, duplicate-ID/alias validation, path safety, lazy chunk splitting, and WebContainer startup via `node scripts/phase12-unified-template-registry-tests.mjs`, `npm run typecheck`, and `npm run verify:bundle`.

## External Template Architecture (Phase 13)

New starter source payloads live exclusively in the separate `GB-CODER-TEMPLATES` monorepo and are never bundled into GB Coder's JavaScript chunks.

### Core Remote Modules

- `src/services/templates/pinnedRemoteManifest.ts`: Lightweight app-controlled official manifest (`PINNED_REMOTE_TEMPLATES`) pinning version, commit SHA, SHA-256 checksum, and archive byte size. Also resolves delivery base URLs (`VITE_TEMPLATE_CDN_BASE_URL` for Cloudflare R2/custom CDN, `raw.githubusercontent.com`, `cdn.jsdelivr.net`, GitHub Pages).
- `src/services/templates/remoteTemplateCache.ts`: Bounded IndexedDB archive cache (`MAX_CACHED_TEMPLATES = 40`, `MAX_CACHE_BYTES = 25 MB`) with LRU eviction and offline catalog snapshot persistence.
- `src/services/templates/remoteTemplateLoader.ts`: Dynamically imported loader verifying origin/redirect trust, HTTP downloads, SHA-256 digests, archive sizes, ZIP path traversal/decompression caps, request deduplication, progress reporting, retries, and `AbortSignal` cancellation.

### Adding a Remote Template Workflow

1. Add the starter directory under `GB-CODER-TEMPLATES/templates/<domain>/<id>/` with `template.json`, `LICENSE`, `README.md`, `package.json`, compatible lockfile, and source files.
2. Run `npm run check` inside `GB-CODER-TEMPLATES` to validate metadata, duplicate IDs, and path safety, and generate deterministic ZIPs + `dist/catalog.json` + `dist/pinned-manifest.json`.
3. Update `src/services/templates/pinnedRemoteManifest.ts` in `GB-CODER-PUBLIC-ALPHA` with the pinned entry checksums (`version`, `sha256`, `archiveSize`, `commitSha`). Only artifacts matching the app-controlled pinned manifest run automatically; unpinned remote catalog entries require explicit Phase 09-11 execution consent.
