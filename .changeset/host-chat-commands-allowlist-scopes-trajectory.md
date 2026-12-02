---
'loopzero-host': minor
---

`loopzero-host/chat-commands` keeps a runtime allowlist per scope and exports more of a session.

Breaking for callers of `openRuntimeAllowlist`: `list`, `has`, `add` and `remove` now take an `AllowlistScope` (`'dm'` or `'group'`). The file is written as version 2 (`{"version":2,"dm":[...],"group":[...]}`), and a version 1 file is read with its senders in both scopes, which is what they admitted before.

`parseAllowlistCommand` reads OpenClaw's `/allowlist` grammar (`[list|add|remove] [dm|group|all] [--channel <name>] <entry>`) and refuses any option it does not support with `AllowlistCommandError`. `allowlistSenderOf` resolves an entry to a channel and a sender id, taking the channel the command was sent in when the entry names none.

`exportConversationHtml` takes a `context` (the system prompt and the tools, read from an agent's options with `conversationContextOf`) and shows it before the messages, passed through `redact` like every other text. `exportConversationTrajectory` writes a conversation as JSON Lines events in the shape of OpenClaw's trajectory events (`context.compiled`, `user.message`, `assistant.message`, `tool.call`, `tool.result`), with every string passed through `redact`. `conversationTrajectory` and `trajectoryJsonl` return the events and the text without writing a file.
