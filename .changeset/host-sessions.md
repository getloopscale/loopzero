---
'loopzero-host': minor
---

New `loopzero-host/sessions` entry point with four session capabilities an assistant app wires to its own chats and storage.

- `createSessionLauncher` opens a new session in the caller's chat or in a chat the app allows, optionally starting its first turn on an instruction, and returns the new session's key and id. `sessionsCreateTool` exposes it to an agent as `sessions_create`.
- `openSessionSnoozes` puts a session aside until a time or for a duration (`readSnoozeTime` reads `30m`, `2h`, `1d` or an ISO 8601 time with a zone). The snooze is kept in a file, survives a restart, and when it comes due a reminder is sent to the session's chat; a failed delivery is retried, and a message from the user cancels it. `sessionSnoozeTool` exposes it as `session_snooze`.
- `openSessionProjects` binds a session to one of the projects the app registers. A project that is a Git repository gets a worktree on a branch of its own; the binding is kept in a file, happens once, and `contextFor` returns the project's directory and its `AGENTS.md` or `CLAUDE.md` for the session's prompt. `sessionProjectTool` exposes it as `session_project`.
- `openProgressCards` keeps each session's plan (up to 50 steps, at most one in progress) and note, checked as OpenClaw's `progress_card` tool checks them. `createProgressDraft` shows a running turn as one chat message on an adapter that can edit: it appears after a start delay, is edited as tool calls and plan steps move, at most once per interval, fits the platform's character limit, and ends as a summary. `renderProgressDraft` is the text it sends.

Every refusal is a `SessionError` with a code such as `unknown_project`, `target_not_allowed` or `invalid_progress_card`, and a state file that cannot be read is a `SessionStateFileError` naming the file.
