# AI Operations History Guide

This guide explains how GB Coder records and displays local AI operation metadata inside **Code History > AI Operations**.

## Where to Find It

1. Open **Code History** from the IDE menu or History view.
2. Select the **AI Operations** tab.

To view records for a single project or across all local projects, use the **Project Scope** dropdown (`Current: <Project Name>` or `All Projects`).

## Which Operations Are Recorded

Only real, observable AI operations executed inside GB Coder are recorded:

- **GB Assist: Ask** (`assist_ask`): Ask-mode requests submitted through GB Assist.
- **GB Assist: Code** (`assist_code`): Code-mode requests submitted through GB Assist.
- **GB Assist: Agent Task** (`agent_task`): Autonomous Agent-mode tasks managed by the agent engine.
- **Edit Proposal Applied / Rejected** (`edit_apply`, `edit_reject`): When you explicitly apply or reject a proposed file edit.
- **Tool Execution / Denied** (`tool_execute`, `tool_deny`): When you approve or deny a pending tool action.
- **Vision-to-Code** (`vision_to_code`): Screenshot-to-code generation requests made with your own API key.

Opening the AI panel, switching tabs, or changing provider settings never creates history records. Legacy selection-based AI operation history is not written by the current workspace.

## Operation Statuses

- **In Progress**: The operation has started and has not yet reached a final state.
- **Completed**: The operation returned a result successfully.
- **Failed**: The operation encountered an error (a short redacted error summary is stored).
- **Cancelled**: You stopped the operation, rejected an edit, denied a tool call, or switched projects while a request was in flight.

Each operation ID can only transition to a final status once, preventing duplicate entries.

## Project Scope & Persistence

- Records are stored locally in your browser (`localStorage` key `gb-coder-ai-ops-history-v1`), partitioned by project ID.
- Switching projects while a request is pending keeps the record attached to its originating project.
- History persists across browser reloads.
- Retention is bounded automatically: up to **100** recent operations per project and **50** tracked projects.
- Deleting a project removes that project's AI operation history automatically.

## What Is Stored (and What Is Not)

Stored locally (metadata only):

- Unique operation ID, project ID, operation type, status
- Start/completion timestamps and measured duration
- Provider name/ID and model ID (when known)
- Related relative file path (when applicable, query strings stripped)
- Short safe operation summary and redacted error summary (when failed)

Never stored in AI Operations history:

- API keys, auth tokens, or Authorization headers
- Private environment variables
- Raw request or response payloads
- Internal system prompts
- Raw user prompts or AI-generated response text
- Full source code contents or screenshot bytes

Because source code is not stored in this metadata log, **Restore Code** and **View Diff** actions are not shown on AI Operations entries. Use **File Timeline** or **Project Time Machine** for code checkpoints and diffs.

## Clearing History

Use the **Clear** button on the **AI Operations** tab to remove recorded metadata for either the selected project or all projects after confirmation. Clearing AI operation metadata never affects **Saved Files** (`gb-coder-history`), project files, or checkpoints.

## Offline Availability

- Previously recorded AI operation metadata loads offline from browser-local storage with zero network requests.
- Live AI inference still requires network connectivity and your configured BYOK provider key (or an available local OpenAI-compatible endpoint).
