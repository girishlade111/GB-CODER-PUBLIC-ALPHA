# Multi-Project Workspace Architecture & Isolation Contract (Issue #167)

## Overview

GB Coder supports multiple simultaneously open projects in VS Code IDE mode without duplicating the IndexedDB project store or introducing multiple WebContainer instances.

## State Ownership & Persistence

- **Project records & files (sole source of truth):** Existing IndexedDB database `gb-coder-projects-db` (`projects` and `projectFiles` stores keyed by `[projectId, path]`).
- **Workspace metadata (`localStorage`, `gb-coder-multi-project-workspace-v1`):** Lightweight metadata only (`openProjectIds`, `activeProjectId`, and per-project `openPaths`, `activePath`, `splitOpenPaths`, `splitActivePath`). Never stores file contents, terminal scrollback, environment secrets, or credentials.
- **Workspace settings (`localStorage`, `gb-coder-multi-project-settings-v1`):** Validated preferences under `Settings > Multi-project Workspace (Advanced)`: `enabled`, `restorePreviousSession`, `maxOpenProjects` (`1-10`; mobile defaults to `1`, low-memory desktop defaults to `3`, standard desktop defaults to `5`), `inactiveRuntimePolicy` (`stop-and-restart` | `manual`), `showProjectTabBar`.
- **Legacy compatibility:** Reads `gb-coder-active-project-id` and `gb-coder-vscode-view` non-destructively when multi-project metadata is absent.

## Isolation Contract

1. **Monaco models & undo/redo:** Every model uses URI `file:///__gb_projects__/<encodedProjectId>/<normalizedRelativePath>` built via `src/utils/monacoModelUri.ts` (reusing Phase 06 `normalizeWorkspaceRelativePath`). Models stay alive (`keepCurrentModel={true}`) across project switches and are disposed only when their owning project tab is explicitly closed. Monaco undo histories are in-memory per browser session and do not survive full browser reloads.
2. **Unsaved buffers & saves:** `App.tsx` tracks per-project `projectBuffersRef` (`record`, `project`, `savedSnapshot`, `pendingSave`, `dirtyPaths`). `flushProjectSave(explicitProjectId?)` saves only the target project and updates active refs only if the project is still active when the async write settles.
3. **Diagnostics:** `diagnosticsService` stores editor, build, and runtime diagnostics in per-`projectId` buckets, rejecting stale marker/error updates from inactive projects and clearing only on explicit project close.
4. **Syntax Rewrite & AI context:** `VSCodeMode.handleApplySyntaxRewriteUpdates` rejects results where `meta.projectId !== effectiveProjectId` or generation changed. `ContextBuilder` and `WorkspaceAdapter` operate strictly on the supplied active project tree and exclude sensitive/env paths by default.
5. **Credentials & environment variables:** `credentialStore.ts` provides `saveProjectCredential` / `readProjectCredential` / `forgetProjectCredential` / `clearProjectCredentials` strictly namespaced by `proj:<encodedProjectId>:<credentialId>` with no global fallback. `src/services/workspace/projectEnvironmentStore.ts` keeps project environment variables in volatile per-project memory only, sanitized via `sanitizeRuntimeEnv`.
6. **Terminal history & runtime ownership:** `terminalSessionManager` strictly filters `listSessions(projectId)` and `getOrCreateSession` by `projectId`, and keeps bounded in-memory per-project history (`500` chunks / `128 KB`) tagged with `isHistorical` and `processState` (`live` | `stopped` | `restarted`). WebContainer remains a singleton enforced by `ResourceScheduler`; inactive runtimes follow `stop-and-restart` rather than claiming fake suspension.
7. **Preview isolation:** `WorkbenchLivePreview` is keyed by `effectiveProjectId` to detach inactive frames on switch; `livePreviewChannel` stamps optional `projectId` and exposes `isPreviewPayloadForProject`. Existing sandbox, CSP, COOP, and COEP protections remain intact.

## Issue #167 Implementation Matrix

| Requirement | Status | Notes |
| --- | --- | --- |
| Multiple open projects & tab bar | Implemented & Verified | `ProjectTabBar`, deduplication, `maxOpenProjects`, Playwright E2E pass |
| Independent editors, buffers, undo/redo, cursor/scroll | Implemented & Verified | Scoped Monaco URIs + `keepCurrentModel` + `workspaceSessionRegistry` |
| Safe project close (Save/Discard/Cancel) | Implemented & Verified | `CloseProjectConfirmModal`, failed-save blocks close, IndexedDB preserved |
| Project-specific settings & env profiles | Implemented (Service) | `projectEnvironmentStore` + scoped `credentialStore` helpers; UI editor deferred |
| Credential & env var isolation | Implemented (Service) | Unit-tested; live WebContainer runtime env propagation environment-blocked |
| Bounded terminal history retention | Implemented (Service) | 500 chunks / 128 KB in-memory per project, honest stopped/restarted flags |
| Workspace restore confirmation & reload | Implemented | `WorkspaceRestorePrompt` on dashboard; declining preserves saved projects |
| Resource monitoring panel & mobile cap | Implemented | `WorkspaceResourcePanel` (labeled estimates / `Unavailable`); mobile defaults to 1 |
| Safe runtime switching / sequential restart | Implemented | Singleton `ResourceScheduler`, honest stop-and-restart policy |
| Shortcut collision resolution (#129) | Implemented & Verified | `Ctrl+Shift+E` = Explorer in VS Code IDE, Export in Standard Editor |
| Independent live WebContainer terminals & previews | Unsupported (Env-blocked) | Headless test environment cannot boot WebContainer; static preview verified |
| True runtime suspend/resume | Unsupported (Browser/API) | WebContainer cannot genuinely suspend in memory; uses stop-and-restart |
| Cross-project search & source navigation | Deferred (Phase 07C) | Currently scoped to active project |
| Explicitly confirmed cross-project file copy | Deferred (Phase 07C) | Not yet implemented |
| Close-all-projects workflow | Deferred (Phase 07C) | Individual tab close implemented |
