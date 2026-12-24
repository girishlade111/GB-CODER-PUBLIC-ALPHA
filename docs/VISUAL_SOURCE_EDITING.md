# Visual Source Editing & Live Element Inspection Architecture

Primary Issue: `#154`

## 1. Security Boundary & Preview Instrumentation

- Static fallback previews continue running inside `sandbox="allow-scripts"` without `allow-same-origin`.
- Communication uses a dedicated, versioned `postMessage` channel (`gb-coder:visual-edit`, v1).
- The parent IDE validates every inbound message against:
  - exact `event.source === iframe.contentWindow`
  - `event.origin === 'null'`
  - active `projectId`, `sessionId`, and `revision`
  - strict payload size cap (64 KB), field allowlist, and string length limits
- Iframe messages are strictly **read-only observations**. The preview bridge can never request or execute privileged IDE file writes.
- Sensitive data (form/input values, passwords, cookies, `localStorage`, environment variables, credentials, raw DOM dumps) is never read or transmitted.
- Cross-origin WebContainer or native runtime previews display an honest unavailable/read-only state without weakening sandbox, CSP, COOP, or COEP.

## 2. Deterministic DOM-to-Source Mapping

- When building a static `srcDoc` preview (`buildStaticFallbackSrcDoc`), an HTML opening-tag tokenizer emits temporary `data-gb-ve-id="ve-N"` markers **only inside the ephemeral preview document**.
- Project files and exported websites never receive `data-gb-ve-id` attributes.
- The parent IDE retains an in-memory `VisualEditSourceMap` indexed by `ve-N` containing:
  - `projectId` and content hash (`revision`)
  - validated workspace-relative `path` (via `normalizeWorkspaceRelativePath`)
  - exact character offsets (`startOffset`, `openTagEnd`, `styleAttrRange`), line, and column
  - `tagName`, `idAttr`, `classAttr`, and authored inline `style` value
- Confidence states:
  - `verified`: Marker resolves in the IDE-owned map, content hash matches current file, and tag matches.
  - `ambiguous`: Dynamic JS-created element, repeated template without unique marker, missing source entry, or unsupported framework. Editing is disabled.
  - `stale`: Source file hash changed since the preview was built. Refresh is required before applying edits.

## 3. Supported Formats & Unsupported Contexts

- **Supported (verified surgical edits):** Static HTML files (`.html`, `.htm`), inline `style` attributes, embedded `<style>` blocks, and linked local `.css` stylesheets inside the project workspace.
- **Unsupported (inspection only / honest notice):** Dynamically generated DOM nodes, React/JSX/TSX, Vue SFC, Svelte, CSS-in-JS, Shadow DOM, portals, external cross-origin stylesheets, and cross-origin WebContainer/native dev-server previews.

## 4. Supported Style Operations & CSS Cascade

- Bounded property allowlist: `color`, `background-color`, `font-size`, `font-weight`, `line-height`, `padding`, `margin`, `width`, `height`, `border-width`, `border-style`, `border-color`, `border-radius`, `display`, `flex-direction`, `justify-content`, `align-items`, `gap`, `grid-template-columns`.
- All user-entered values are validated against injection tokens (`;`, `{`, `}`, `<`, `>`, `url(`, `expression(`, `javascript:`, `@import`, comments, null bytes).
- Cascade distinction: computed style (from `getComputedStyle`), authored inline `style`, and matched project CSS rule (with explicit element match-count disclosure for shared selectors).
- Never inserts `!important` automatically and never modifies external/inaccessible stylesheets.

## 5. Surgical Source Patching, Diff Approval & Recovery

- Patches modify only the targeted declaration or attribute range inside the authored file, preserving unrelated formatting, comments, and line endings.
- Live staged preview applies validated temporary DOM styles only inside the sandboxed preview and never writes to project files.
- Before applying any approved edit:
  1. The user reviews original vs proposed source in `LocalDiffEditor` (`VisualEditDiffModal`).
  2. Active `projectId`, `revision`, and file hash are revalidated against current workspace state (blocking stale or conflicting writes).
  3. A recoverable pre-edit checkpoint is created via `checkpointStore.createCheckpoint`. Writes are blocked if checkpoint creation fails.
  4. Only the approved file is updated, persisted through the project file store, and synchronized to Monaco / preview.
- Recovery: Uses checkpoint-based single-file restoration (and native editor undo where active in the open Monaco model).
