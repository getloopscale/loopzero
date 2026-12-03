---
'create-loopzero': patch
---

The `cli` and `desktop` surfaces import the agent from `src/server/agents/chat.ts`, where the default template keeps it, so a scaffolded CLI or desktop app no longer stops on start with `ERR_MODULE_NOT_FOUND`. The desktop webview imports the agent card from `src/shared/agent.ts`. The CLI asks for approval of a gated tool (`Allow <tool>? [y/N]` on stderr) and refuses it when stdin is not a terminal, where before every turn of the default agent was refused with `HITL_APPROVAL_REQUIRED` (#23).
