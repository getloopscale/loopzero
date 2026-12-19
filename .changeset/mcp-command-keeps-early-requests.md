---
"loopzero": patch
---

`loopzero mcp <agent>` now answers a request that reaches stdin while the agent module is still loading. Those lines were dropped, so an MCP client that sends `initialize` as soon as it starts the server waited forever.
