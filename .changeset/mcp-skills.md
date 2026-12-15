---
"loopzero": minor
---

An agent can publish skills over MCP (#121). `export const mcpSkills = { dirs, inline }`, or `skills` in the options of `handleMcpToolsHttp` and the other MCP helpers, serves them through the Skills extension to clients of revision `2026-07-28`. Nothing is published without it.
