---
"loopzero": patch
---

Every agent route answers a caller the app could not resolve instead of rejecting the handler's promise: `401 AUTH_REQUIRED` when `server/context.ts` rejected the credential and `500 IDENTITY_UNAVAILABLE` when it failed. This covers the approve route, the run route's outage case, and the feedback and MCP routes of an agent whose policy is `'public'`. A `node:http` host that did not catch the rejection stopped on such a request. (#179, #181)
