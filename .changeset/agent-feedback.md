---
"loopzero": minor
"loopzero-agents": minor
---

People can rate the runs of an agent, and scorers can score a share of them in production (#124). `export const feedback = {}` turns on `POST`, `GET` and `PUT` at `/api/agents/<name>/feedback`, under the agent's policy; its `scorers` take a `sampleRate` from 0 to 1. A run answers with its trace id in `x-loopzero-trace-id`, `HttpTransport.sendFeedback` rates the last run, and `loopzero feedback <agent>` lists what was said. `setFeedbackStore` with `createPostgresFeedbackStore` keeps it in PostgreSQL.

`AgentEndpoint` gains `feedback`, so a policy that switches over every endpoint of an agent that exports `feedback` has one more case.
