# Disposable Guest Session (Issue #91 / F-P11B-01)

Disposable Guest Session lets you open a temporary, in-memory coding scratchpad in GB Coder without signing in, without creating a permanent IndexedDB project, and without altering your saved projects or workspace restore state.

## Important Disclaimer

Disposable Guest Session is **not** browser incognito mode and does **not** guarantee anonymous browsing. It does not erase browser history, downloaded files (such as ZIP exports), browser caches, or network logs.

## How to Start a Guest Session

1. **From the Dashboard:** Click **Start Guest Session** on the Home (`/app/`) or Projects (`/app/projects`) header.
2. **From the VS Code IDE:** Open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and run **Start Disposable Guest Session**.
3. Choose a temporary workspace name and an offline static starter template (**Sample HTML/CSS/JS** or **Blank Static Starter**), then click **Start Guest Session**.

If you already have a normal project open in the IDE, GB Coder flushes pending edits for that project first (blocking the transition if saving fails) and leaves your normal project tabs and workspace metadata untouched.

## What Is Available in Guest Mode

- Creating, editing, renaming, duplicating, and deleting temporary files and folders.
- Monaco editor syntax highlighting and supported editor shortcuts.
- Sandboxed static HTML/CSS/JS live preview (`sandbox="allow-scripts"`, no `allow-same-origin`).
- Temporary in-memory session save (`Ctrl+S` / `Cmd+S`), which clears the unsaved indicator inside the guest tab only.
- Explicit **Export ZIP** download.
- Explicit **Save as New Project** conversion into a permanent IndexedDB project.
- **Browser Storage State Lab** in isolated guest memory mode (cleared automatically when the session ends).
- Independent browser-tab isolation: opening guest sessions in two tabs creates separate in-memory sessions that never overwrite each other.

## What Is Disabled for Isolation

To prevent temporary content from leaking into permanent browser storage or external services, the following features are disabled inside guest mode:

- Permanent Project Time Machine checkpoints.
- Per-file revision timeline.
- Persistent Local Database Studio.
- Git Source Control and remote GitHub credentials.
- Cloud Sync and public share badges.
- WebContainer dev server and native WASM runtimes.
- Inherited environment variables, project credentials, and BYOK API keys.
- Writing guest file paths or commands to `gbcoder_recent_files` / `gbcoder_recent_commands`.

## What Happens on Reload or Session End

- **Browser reload / tab close:** All temporary guest files are stored solely in JavaScript tab memory and are discarded on reload or tab close. A `beforeunload` confirmation prompt is registered once edits are made, though browsers do not guarantee unload prompts in every situation.
- **End Session:** Click **End Session** in the Guest Session banner (or run **Guest Session: End Disposable Guest Session** in the Command Palette). Canceling keeps all temporary edits intact. Confirming disposes guest Monaco models, clears guest diagnostics, clears guest Storage State Lab memory, revokes guest preview object URLs, and returns you to your prior normal project or dashboard.

## How to Preserve Your Work

Guest work is never automatically promoted into a permanent project.

- **Save as New Project:** Validates the project name (rejecting duplicates or invalid characters), validates all file paths, strips temporary session metadata and credentials, writes a fresh UUID project via `projectDatabase.createProject()`, and verifies the saved file count before ending the guest session. If saving fails, your guest data stays open for retry or cancellation.
- **Export ZIP:** Packages the guest source files into a downloadable `.zip` archive using client-side JSZip.

## Offline Behavior

After the editor shell and required assets are prepared (see **Offline: Check Offline Readiness**), Disposable Guest Session starts, edits, saves in memory, and cleans up offline with zero network requests. Unprepared lazy Monaco language grammars may require a prior online open or offline preparation.

## Current Limitations

- Static HTML/CSS/JS projects only in guest mode (WebContainer/framework dev servers remain disabled for isolation).
- AI chat conversations and AI operations history are not persisted for guest sessions.
- Not a replacement for OS profiles or browser incognito windows.
