---
"loopzero": minor
---

The MCP server answers clients that speak revision `2026-07-28`, over HTTP and stdio (#119). Those clients never send `initialize`; they get the same tools, app resources, approval rule and `pre_tool_call` plugins as the 2025 ones, whose replies do not change. `protocolVersions` of `handleMcpToolsHttp` now has `2026-07-28` in its default; leave it out to serve the older revisions only. The new requests are handled by `@modelcontextprotocol/server` 2.x, a new dependency.
