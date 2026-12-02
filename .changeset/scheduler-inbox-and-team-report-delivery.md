---
'loopzero-agents': minor
'loopzero-host': minor
---

`loopzero-agents/tools` gains the pieces a scheduler host used to write itself. `ScheduleInbox` keeps scheduled answers in one bounded local file, `createScheduleInboxTool` reads them back as `read_schedule_inbox`, `SCHEDULE_INBOX_TARGET` describes that target to `createScheduleTools`, and `withScheduleInbox` stores `inbox` answers before handing any other target to the chat delivery. A failed read or write is a `ScheduleInboxError` that names the file and keeps the cause. `parseScheduleSpec` reads a fixed job written as `<cron> <platform>:<channelId>` and throws `ScheduleSpecError` for a bad line. `jobAgentRunPort` runs each job as the agent its `agent` field names and fails a job whose agent the host does not have.

`loopzero-host/team-reports` gains `deliverTeamReport`, which builds one report, delivers its Markdown and sends a one-line failure when the report cannot be built, and `teamActivitySources`, which returns the GitHub source and, when a channel and token are given, the Discord source.
