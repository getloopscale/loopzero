---
'@getloopscale/loopzero-agents': minor
---

Add `streamFromEmitter` to `@getloopscale/loopzero-agents/bridge`: it turns a producer that pushes events to a callback into an abortable `AsyncIterable`, for `generateAgentRoutes` and `streamAgentResponse`. `return()` aborts the producer at once unless a final event was already seen.
