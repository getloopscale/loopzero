---
"loopzero-host": minor
---

`startMcpEventRuns` takes `arguments`, sent with every subscription so a server can match events against them, and writes a subscription renewal that failed as `mcp events: <server>: renewal failed (...)`. It needs `loopzero-sdk` 0.3.0, whose subscriber follows the MCP Events extension (SEP-3415) with webhook delivery; with `events` omitted it now subscribes to what each server lists in `events/list`.
