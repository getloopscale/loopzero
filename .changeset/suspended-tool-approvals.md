---
"loopzero": minor
"loopzero-agents": minor
"loopzero-presenter": minor
---

A served agent can now resume a tool that paused its own call with `ctx.suspend(payload)` (`loopzero-sdk` 0.21.0). When the run ends with a paused call and the app has a durable approval store, the call is stored as an approval and the client gets a `tool-approval-request` whose detail carries `suspendedPayload`, the value the tool passed. `POST /api/agents/<name>/approve/<id>` with `{ approved: true, payload }` runs the tool again with `payload` as its `ctx.resumeData`; a payload the tool's `resumeSchema` rejects answers 400 `TOOL_RESUME_DATA_INVALID` and the approval stays pending. A paused subagent call is answered the same way, with `payload: { toolDecisions }`. The approvals listing shows `suspendedPayload`, `WireToolApproval` carries it, and `loopzero-agents` exports `OnToolSuspended`, the hook `streamAgentUIMessages` takes as `onToolSuspended`. The payload of a call a gate deferred still never reaches the tool. (#172)
