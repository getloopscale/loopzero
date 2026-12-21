---
"loopzero-agents": patch
---

An error thrown by a turn's event source, rather than sent as an `error` event, is logged on the server with its stack, and a refused send thrown that way is logged as one warning. Before, only the client heard about it. (#178)
