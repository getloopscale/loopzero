---
'loopzero-agents': minor
---

`loopzero-agents/advisor` exports `createAdvisor()`, a code plugin that reviews a run while it works on the session's own model. When the same tool call fails twice, or every fifteen tool calls, it asks the reviewer whether the agent is still on the person's request, and appends a short correction to the tool result the agent reads next. Reviews are capped per run (two by default), bounded by a timeout, and each one reports its outcome, token usage and cost through `onReview` and `totals()`.
