---
'loopzero-host': minor
---

New `loopzero-host/chat-commands` entry point with the pieces behind an assistant's chat commands. `forkConversation` copies a session's transcript into a new session and leaves the original untouched. `readConversation` and `conversationText` read a conversation and fit it into one chat message. `askSideQuestion` answers a question about the conversation without adding it to the history. `createChatLoops` runs a prompt on an interval in a chat on an existing scheduler. `openRuntimeAllowlist` keeps the senders allowed at runtime in a file, and `createSessionModelSwitch` switches a session to a second model and back.
