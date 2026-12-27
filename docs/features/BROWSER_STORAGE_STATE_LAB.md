# Browser Storage State Lab (Issue #69 / F-P11B-02)

Browser Storage State Lab provides a safe, isolated environment to inspect, create, edit, test, import, export, and reset **simulated** client-side storage state scoped to an active project or disposable guest session.

## Security Boundary: Simulated vs Real Browser Storage

GB Coder renders static HTML/CSS/JS previews inside an opaque sandbox iframe:

```html
sandbox="allow-scripts"
```

Because `allow-same-origin` is intentionally omitted, preview code cannot access parent application storage, authentication cookies, BYOK API keys, or unrelated projects. Consequently, the parent IDE also cannot directly inspect arbitrary preview-origin `IndexedDB` or `CacheStorage`.

Rather than weakening iframe isolation or CSP, Browser Storage State Lab explicitly labels each storage type:

| Storage Type | Mode | Access | Persistence | Notes |
| --- | --- | --- | --- | --- |
| `localStorage` | **SIMULATED** | Read / Write | Project-scoped (`gb-coder-storage-lab-v1:<id>`); in-memory only in Guest Session | Virtual lab store; never exposes parent app `localStorage` keys |
| `sessionStorage` | **SIMULATED** | Read / Write | Tab session memory only | Resets on reload or guest session end; never exposes parent `sessionStorage` |
| `Cookies` | **SIMULATED** | Read / Write | Persistent cookies project-scoped; session cookies in tab memory | Virtual cookie jar with path metadata; never touches `document.cookie` |
| `IndexedDB` | **UNAVAILABLE** | Unavailable | None | Blocked by opaque sandbox boundary; use Storage Footprint Explorer for app-level DB stats |
| `CacheStorage` | **UNAVAILABLE** | Unavailable | None | Blocked by opaque sandbox boundary; use Storage Footprint Explorer for app-level cache cleanup |

## How to Open Storage State Lab

- **Command Palette:** Press `Ctrl+Shift+P` (`Cmd+Shift+P`) and run **Storage Lab: Browser Storage State Lab**.
- **Guest Session Banner:** Click **Storage Lab** directly from the banner.

## Supported Operations

- **Add / Edit / Remove Entry:** Supports plain text and validated JSON formats (parsed safely without `eval`).
- **Search / Filter:** Filters keys and values inside the active tab.
- **Validation & Safety Limits:**
  - Maximum `100` entries per collection.
  - Maximum key length `128` characters (rejects empty keys, control chars, duplicates, and reserved keys `__proto__`, `constructor`, `prototype`).
  - Maximum value length `16 KiB`.
  - Maximum import JSON payload `256 KiB`.
- **Import / Export JSON:** Uses a structured `schemaVersion: 1` payload tagged with `simulated: true` and `storageKind`. Exports contain only lab entries (never application credentials or unrelated browser storage). Imports reject malformed JSON, unsupported schema versions, mismatched storage types, dangerous object keys, and duplicate keys inside the payload. Supports `skip` or `overwrite` conflict handling.
- **Scoped Reset:** Clicking **Clear <storageType>** displays an in-app confirmation naming the active project or guest session. Confirming clears only that lab collection and never calls `localStorage.clear()` or modifies unrelated projects, credentials, or caches.

## Offline Behavior

All supported lab operations (`localStorage`, `sessionStorage`, `Cookies` simulations, validation, import/export, and scoped resets) execute completely locally and work offline.

## Relationship to Storage Footprint Explorer (Phase 11A)

Use **Storage: Open Storage Footprint Explorer** for real application-level IndexedDB footprint accounting, checkpoint deduplication stats, browser quota estimates, and safe cache cleanup. Browser Storage State Lab does not duplicate or expose privileged application storage.
