---
'loopzero-host': minor
---

`loopzero-host/chat-commands` gains what an assistant's `/export` and `/tts` commands need. `exportConversationHtml` writes a conversation as a self-contained HTML page inside a workspace: a new file named for the time by default, or a path the caller gives, refused with `ConversationExportError` when it leaves the workspace (also through a symbolic link), enters a protected folder or does not end in `.html`. `conversationHtml` returns the page itself. `openSpokenReplies` keeps when answers are spoken (`always`, `inbound` or `off`, with an override per chat), optionally in a file, and `parseTtsCommand` reads OpenClaw's `/tts` syntax. `parseLoopCommand` now also reads `status`, `help` and a bare `stop`, which ends every loop of the chat.
