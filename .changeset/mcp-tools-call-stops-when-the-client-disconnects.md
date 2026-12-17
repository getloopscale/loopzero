---
"loopzero": patch
---

A tool called over MCP is aborted when the HTTP client disconnects, for clients of the 2025 revisions and of 2026-07-28. Its handler gets the request's `signal`, which on 2026-07-28 also aborts on `notifications/cancelled`. A tool that the Tasks extension runs as a task keeps running, as before ([#139](https://github.com/getloopscale/loopzero/issues/139)).
