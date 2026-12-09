---
"loopzero-agents": minor
---

A failed turn rejects in the client with `AgentTurnError`, exported from `loopzero-agents/client`, whose `code` is the one the server sent in its `data-error-code` part. The server still masks the error text before a browser reads it, and the client used to drop the code, so `useAgent().error` could not tell an invalid key from an empty balance. An error that arrives without a code rejects as before.
