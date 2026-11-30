---
'loopzero-agents': patch
---

`useAgent` accepts `chatId`, the conversation the binding continues. The server keeps history by that id, so an app that lists past conversations can supply the stored id and the agent remembers the earlier turns.
