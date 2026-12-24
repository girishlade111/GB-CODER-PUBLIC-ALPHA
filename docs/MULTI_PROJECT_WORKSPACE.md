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
3. **Cross-project search & navigation:** `searchAcrossOpenProjects` reuses `searchWorkspaceFiles`, searches only explicitly supplied open projects (never closed projects), excludes sensitive/credential/env paths, tags unsaved buffers, supports `AbortSignal` cancellation, and stays strictly read-only. Navigation pairs `projectId` + normalized path and preserves previous project dirty buffers and undo history.
4. **Explicit cross-project file copy:** `crossProjectFileCopyService` and `CopyToProjectModal` require explicit user confirmation, validate paths via `normalizeWorkspaceRelativePath`, block sensitive/env files, support text and base64 binary assets, let users pick working vs saved source content when dirty, create a mandatory pre-overwrite recovery checkpoint via `checkpointStore`, reject stale previews, verify exact destination content, and never delete or modify the source file.
5. **Diagnostics:** `diagnosticsService` stores editor, build, and runtime diagnostics in per-`projectId` buckets, rejecting stale marker/error updates from inactive projects and clearing only on explicit project close.
6. **Syntax Rewrite & AI context:** `VSCodeMode.handleApplySyntaxRewriteUpdates` rejects results where `meta.projectId !== effectiveProjectId` or generation changed. `ContextBuilder` and `WorkspaceAdapter` operate strictly on the supplied active project tree and exclude sensitive/env paths by default.
7. **Credentials & environment variables:** `credentialStore.ts` provides `saveProjectCredential` / `readProjectCredential` / `forgetProjectCredential` / `describeProjectCredential` / `listProjectCredentialIds` / `clearProjectCredentials` strictly namespaced by `proj:<encodedProjectId>:<credentialId>` with no global fallback. `src/services/workspace/projectEnvironmentStore.ts` keeps project environment variables in volatile per-project memory only, sanitized via `sanitizeRuntimeEnv`. Both are editable via `ProjectEnvCredentialsModal` with masked values by default.
8. **Terminal history & runtime ownership:** `terminalSessionManager` strictly filters `listSessions(projectId)` and `getOrCreateSession` by `projectId`, and keeps bounded in-memory per-project history (`500` chunks / `128 KB`) tagged with `isHistorical` and `processState` (`live` | `stopped` | `restarted`). WebContainer remains a singleton enforced by `ResourceScheduler` (dynamically imported in `App.tsx` for on-demand resource monitoring); inactive runtimes follow `stop-and-restart` rather than claiming fake suspension.
9. **Preview isolation:** `WorkbenchLivePreview` is keyed by `effectiveProjectId` to detach inactive frames on switch; `livePreviewChannel` stamps optional `projectId` and exposes `isPreviewPayloadForProject`. Existing sandbox, CSP, COOP, and COEP protections remain intact.
10. **Close All Projects:** `CloseAllProjectsModal` lists all open tabs and unsaved states, saves each project independently under its own `projectId`, preserves tabs if any save fails (does not claim atomic cross-project persistence), requires two-step confirmation for discard, disposes closed models/viewStates/diagnostics/runtime ownership, and preserves all permanent IndexedDB records and checkpoints.

## Issue #167 Final Requirements Matrix

| Requirement | Status | Evidence / Notes |
| --- | --- | --- |
| Multiple open projects & tab bar | COMPLETE | `ProjectTabBar`, deduplication, `maxOpenProjects`, Playwright E2E verified |
| Independent editors, buffers, undo/redo, cursor/scroll | COMPLETE | Scoped Monaco URIs + `keepCurrentModel` + `workspaceSessionRegistry` |
| Safe project close (Save/Discard/Cancel) | COMPLETE | `CloseProjectConfirmModal`, failed-save blocks close, DB preserved |
| Close All Projects workflow | COMPLETE | `CloseAllProjectsModal`, per-project save, failure retention, E2E verified |
| Cross-project search (open projects only, read-only) | COMPLETE | `searchAcrossOpenProjects` + `WorkspaceSearchPanel` scope selector |
| Cross-project file & line/column navigation | COMPLETE | `pendingNavTarget` + `{ projectId, path, line, column }` |
| Cross-project semantic symbol navigation | UNSUPPORTED | No cross-project symbol index exists; file/line/column navigation provided |
| Explicit cross-project file copy (text & binary) | COMPLETE | `crossProjectFileCopyService` + `CopyToProjectModal` + checkpoint-on-overwrite |
| Project environment variable editor UI | COMPLETE | `ProjectEnvCredentialsModal` (session-only memory, masked, validated) |
| Project credential editor UI | COMPLETE | `ProjectEnvCredentialsModal` (no global fallback, AES-GCM opt-in) |
| Persistent workspace layout & restore confirmation | COMPLETE | `WorkspaceRestorePrompt` on dashboard; declining preserves saved DB |
| Resource monitoring panel & mobile cap (1) | COMPLETE | `WorkspaceResourcePanel` (labeled estimates / `Unavailable`), lazy scheduler |
| Bounded terminal history retention (service) | PARTIAL | Service layer complete (`500` chunks / `128 KB`); live WebContainer terminal blocked |
| Shortcut collision resolution (#129) | COMPLETE | `Ctrl+Shift+E` = Explorer in VS Code IDE, Export in Standard Editor |
| Live WebContainer multi-project execution & env injection | BLOCKED | Headless test environment cannot boot WebContainer; requires future COOP/COEP browser release check |
| True runtime suspend/resume | UNSUPPORTED | Browser/WebContainer API limitation; honest stop-and-restart policy used |

## Required Future Release Verification (Live WebContainer)

In a real COOP/COEP browser environment supporting WebContainer boot:
1. Open Project A and Project B with distinct dev servers and synthetic environment variables.
2. Start Project A's dev server and verify live terminal output and preview URL belong strictly to Project A.
3. Switch to Project B, verify Project A's inactive runtime stops cleanly (or warns under manual mode), start Project B, and verify no Project A env vars, preview content, or terminal output leak into Project B.
4. Switch back to Project A and verify retained historical terminal output is clearly marked stopped/historical before restarting.
