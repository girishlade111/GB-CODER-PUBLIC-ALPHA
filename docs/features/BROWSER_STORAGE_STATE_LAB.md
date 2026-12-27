# Browser Storage State Lab (Issue #69 / F-P11B-02)

Browser Storage State Lab combines two clearly separated modes inside one lazy-loaded dialog:

1. **Actual Project Storage** (default for normal projects): Inspect genuinely persisted, permitted project-scoped records through typed domain-service adapters. Export selected records and clear selected clearable records with explicit confirmation.
2. **Simulated Storage** (default for Disposable Guest Sessions): Experiment with isolated **virtual** `localStorage`, `sessionStorage`, and `Cookies` collections without touching real parent application storage.

Original handoff scope (`GB-Coder-Agent-Handoff.pdf`, page 7, Issue #69):
"Inspect permitted project storage by scope. Export selected records and confirm clearing. Verify another project's data stays intact."

Note: Full GitHub issue body text for Issue #69 was unavailable during local verification; documentation reflects the original handoff scope verified in this repository.

## How to Open Storage State Lab

- **Command Palette:** Press `Ctrl+Shift+P` (`Cmd+Shift+P`) and run **Storage Lab: Browser Storage State Lab**.
- **Guest Session Banner:** Click **Storage Lab** directly from the banner (opens in **Simulated Storage**; **Actual Project Storage** is disabled in guest mode).

## Mode 1: Actual Project Storage (Real Persisted Records)

Actual Project Storage reads real persisted records strictly scoped to the active project via typed service adapters. It never enumerates arbitrary browser keys, IndexedDB databases, or CacheStorage caches.

| Scope | Backend | Store | Value Mode | Exportable | Clearable | Reversible | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Project Checkpoints (`checkpoints`) | IndexedDB | `gb-coder-checkpoints` | Metadata only | Yes (non-protected) | Yes (non-protected) | No | Protected checkpoints are locked from export and clearing |
| Quality Audit History (`audit-history`) | `localStorage` | `gb-coder-audit-history-v1` | Safe preview | Yes | Yes | No | Website Quality Auditor run summaries owned by this project |
| AI Operations Metadata (`ai-operations`) | `localStorage` | `gb-coder-ai-ops-history-v1` | Metadata only | Yes | Yes | No | Redacted execution metadata; never stores API keys, prompts, or responses |
| External CDN Libraries (`external-libraries`) | IndexedDB | `gb-coder-projects-db` (`externalLibraries`) | Safe preview | Yes | Yes | No | Project-scoped HTTPS CSS/JS references |
| Workspace Tab Layout (`workspace-tab-state`) | `localStorage` | `gb-coder-multi-project-workspace-v1` | Safe preview | Yes | Yes | Yes | Open tab paths and active tab for this project |
| Persisted Simulated Lab (`lab-persisted`) | `localStorage` | `gb-coder-storage-lab-v1:<projectId>` | Safe preview | Yes (non-sensitive) | Yes | No | Real persisted virtual `localStorage` and persistent virtual cookies; secret-flagged entries are masked and blocked from export |
| Project Source Files (`project-files`) | IndexedDB | `gb-coder-projects-db` (`projectFiles`) | Metadata only | No | No | N/A | Protected read-only; sensitive paths (`.env*`, `*secret*`, `*credential*`, `*.pem`, `*.key`, etc.) are masked |

### Ownership, Privacy, and Secret Protection

- Every inspection, export, and clear operation validates `projectId` ownership at the service boundary (`actualProjectStorageService.ts`).
- Rapid project or scope switching cancels in-flight inspection requests with `AbortController` and discards stale responses.
- Disposable guest sessions (`guest-*`) are blocked from reading, exporting, or clearing permanent project storage.
- `detectPotentialSecrets()` scans payloads before display/export. Flagged records are masked and excluded from export.
- Protected records (`project-files`, protected checkpoints) disable export and clear actions.
- Application secrets (BYOK API keys, auth/Supabase tokens, GitHub tokens, project environment variables, database credentials) are never exposed.

### Selected-Record Export

- Click individual checkboxes (or **Select all clearable records**), then click **Export Selected (N)**.
- Exports only explicitly selected permitted records in a structured JSON file (`schemaVersion: 1`, `mode: "actual-project-storage"`, `scopeId`, `projectId`, `projectName`, `exportedAt`, `recordCount`, `records`).
- Unselected records, protected records, secret-flagged records, and other projects' data are excluded.
- Unrestricted import of actual application storage records is intentionally not supported.

### Confirmed Scoped Clearing

- Select one or more clearable records and click **Clear Selected (N)**.
- A confirmation dialog (`role="alertdialog"`) shows the exact target project, scope, affected record names, and irreversibility notice.
- You can **Cancel**, **Export Selected First**, or **Confirm Clear**.
- Immediately before mutation, ownership, scope, and record existence are revalidated.
- After deletion, the service re-reads storage and reports exact `removedIds`, `failedIds`, and `remainingCount` (never masking partial failures as full success).
- Global `localStorage.clear()` and broad IndexedDB/CacheStorage deletions are never called.

## Mode 2: Simulated Storage (Virtual Lab)

Static HTML/CSS/JS previews render inside an opaque sandbox iframe:

```html
sandbox="allow-scripts"
```

Because `allow-same-origin` is intentionally omitted, preview code cannot access parent application storage, authentication cookies, BYOK API keys, or unrelated projects. Consequently, the parent IDE also cannot directly inspect arbitrary preview-origin `IndexedDB` or `CacheStorage`.

| Storage Type | Mode | Access | Persistence | Notes |
| --- | --- | --- | --- | --- |
| `localStorage` | **SIMULATED** | Read / Write | Project-scoped (`gb-coder-storage-lab-v1:<id>`); in-memory only in Guest Session | Virtual lab store; never exposes parent app `localStorage` keys |
| `sessionStorage` | **SIMULATED** | Read / Write | Tab session memory only | Resets on reload or guest session end; never exposes parent `sessionStorage` |
| `Cookies` | **SIMULATED** | Read / Write | Persistent cookies project-scoped; session cookies in tab memory | Virtual cookie jar with path metadata; never touches `document.cookie` |
| `IndexedDB` | **UNAVAILABLE** | Unavailable | None | Blocked by opaque sandbox boundary; use Storage Footprint Explorer for app-level DB stats |
| `CacheStorage` | **UNAVAILABLE** | Unavailable | None | Blocked by opaque sandbox boundary; use Storage Footprint Explorer for app-level cache cleanup |

### Simulated Lab Operations and Safety Limits

- **Add / Edit / Remove Entry:** Supports plain text and validated JSON (parsed safely without `eval`).
- **Search / Filter:** Filters keys and values inside the active tab.
- **Limits:** `100` entries per collection, `128` character keys (rejects empty keys, control chars, duplicates, and `__proto__`, `constructor`, `prototype`), `16 KiB` max value, `256 KiB` max import JSON.
- **Import / Export JSON:** Separate `schemaVersion: 1` payload tagged with `simulated: true`. Supports `skip` or `overwrite` duplicate strategies and rejects malformed JSON or mismatched storage types.
- **Scoped Reset:** Requires explicit confirmation naming the active project or guest session; never affects unrelated projects or global browser storage.

## Guest Session Behavior

- Entering a Disposable Guest Session opens Storage State Lab in **Simulated Storage** (volatile tab memory only).
- Switching to **Actual Project Storage** shows a clear disabled notice explaining that guest sessions cannot access permanent project storage.
- Ending the guest session wipes guest-owned simulated lab entries immediately without touching normal projects.

## Offline Behavior

All supported **Actual Project Storage** scopes (IndexedDB and `localStorage` adapters) and all **Simulated Storage** operations work completely locally offline once the application chunk is available/prepared. No network calls are required.

## Unavailable Preview-Origin Storage

Real browser storage owned by an arbitrary preview origin (`IndexedDB`, `CacheStorage`, opaque-origin `localStorage`/`sessionStorage`/`cookies`) remains unavailable because `sandbox="allow-scripts"` intentionally excludes `allow-same-origin`. Simulated Storage entries are never presented as preview-origin storage.

## Relationship to Storage Footprint Explorer (Phase 11A)

Use **Storage: Open Storage Footprint Explorer** for real application-level IndexedDB footprint accounting, checkpoint deduplication stats, browser quota estimates, and safe cache cleanup. Browser Storage State Lab focuses on permitted record inspection, selected-record export, and confirmed scoped removal.
