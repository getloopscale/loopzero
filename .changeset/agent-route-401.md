---
"loopzero": patch
---

An agent route answers 401 `AUTH_REQUIRED` when `server/context.ts` rejects the caller's credential with `AuthRequiredError`, as file routes and actions do. The run route answered 500 and the approvals, feedback, thread and MCP routes answered 500 `IDENTITY_UNAVAILABLE`. An MCP agent that declares `mcpOAuth` answers with its `WWW-Authenticate` challenge. (#179)
