---
"loopbot": minor
---

`loopbot proxy validate` checks that the operator's HTTPS proxy is reachable, and `loopbot proxy start` runs a local capture proxy; a process started with `LOOPBOT_DEBUG_PROXY_URL` (or `LOOPBOT_PROXY_URL`) routes its requests through it, and `loopbot proxy sessions` lists them. (#1571)
