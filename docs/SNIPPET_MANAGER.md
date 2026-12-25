# Snippet Manager Guide

This guide explains how to open, organize, insert, import, export, and back up personal reusable code snippets in GB Coder, and clarifies how legacy console sessions are handled.

## Where to Find Snippet Manager

1. Open any project in the Advanced IDE (`/app/projects/<id>/ide`).
2. Open the Command Palette (`Ctrl+Shift+P` on Windows/Linux, `Cmd+Shift+P` on macOS).
3. Run **Snippets: Open Snippet Manager**.

Snippet Manager is lazy-loaded on demand so it does not slow down initial IDE startup, and its chunk is included in the build-generated offline editor manifest for offline preparation.

## Storage Scope and Ownership

- Snippets are stored locally in your browser under `localStorage` key `gb-coder-snippets`.
- This is a **personal local library** shared across your projects on the same browser origin.
- Creating, editing, or deleting a snippet **never modifies or deletes your project files**.
- Deleting a project does **not** remove your personal snippets.
- If `gb-coder-snippets` contains malformed JSON, GB Coder leaves the raw data untouched and displays a warning rather than silently overwriting it.
- Invalid or duplicate records inside an array are skipped during loading so the rest of your library stays readable.
- Browser storage quota errors (`QuotaExceededError`) are caught and reported without throwing or wiping existing snippets.

## Supported Features

- **Create & Edit**: Save full-page or single-language snippets (`HTML`, `CSS`, `JavaScript`) with name, description, category, tags, and scope label (`private` or `public`). Leave a language code field blank while creating to capture the current active project buffer.
- **Filter & Sort**: Search by name, description, or tags; filter by **Type** (`All Types`, `Full Page`, `HTML`, `CSS`, `JavaScript`), filter by **Category**, filter by tag chips, and sort by **Recent**, **Oldest**, or **Name**.
- **Copy**: Copies the snippet code to your clipboard without modifying open files.
- **Quick Insert**: Inserts the snippet code at the active Monaco cursor/selection (or appends if no selection is available). The edit is pushed to Monaco's undo stack so `Ctrl+Z` / `Cmd+Z` reverts it cleanly.
- **Replace / Replace All**: Replaces the matching target file after asking for confirmation when the file already contains non-empty content. Unrelated files are not modified.
- **Delete**: Asks for confirmation before removing a snippet. Only the selected snippet entry is deleted.
- **Import & Export**: Export a single snippet or your full library as JSON, and import `.json` snippet files (including HTML-only, CSS-only, or JavaScript-only snippets). Imported snippets are stored strictly as plain text and are never automatically executed.

## Offline Behavior

- Previously saved snippets remain readable and editable offline because `gb-coder-snippets` is stored locally in `localStorage`.
- When you run **Prepare for Offline** for the editor scope, the `SnippetManagerModal` chunk is included in the offline editor manifest so opening Snippet Manager works without a network connection.

## Safety Limits

- Never store API keys, tokens, passwords, or private `.env` secrets inside snippets.
- Snippets are local-only; GB Coder does not automatically upload or sync your snippet library to any remote server.
- Imported code is treated strictly as text and inserted only when you explicitly click **Quick Insert** or **Replace**.

## Note on Legacy SessionManager

`src/components/SessionManager.tsx` and `src/services/sessionDataService.ts` are obsolete, unmounted console-tab manager modules from an earlier version of the standalone console UI. They are **not** bundled into the production application and are preserved only to avoid deleting legacy files or user data without explicit authorization. Their modern equivalents in GB Coder are:

- **Workspace & open tabs**: `multiProjectWorkspaceStore` + `WorkspaceRestorePrompt`
- **Terminal sessions**: `terminalSessionManager` + `TerminalTab`
- **AI chat conversations**: `ConversationStore`
- **Project snapshots & rollback**: **Project Time Machine** (`SnapshotManagerModal`)
- **Full project backup/export**: `BackupRestoreModal`
