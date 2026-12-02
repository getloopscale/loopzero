---
'loopzero-agents': minor
---

`loopzero-agents` now runs a whole chat turn for an app, not just the agent call inside it.

- `loopzero-agents/bridge`: `runBoundaryTurn` and `createBoundaryTurnRunner` run one turn on an agent built and disposed by a request boundary (`createContainer().withAgent`). A build or disposal that fails becomes a `turn_failed` outcome, and secrets are masked in events, in the failure reason and in the model id. With `model`, the outcome carries a `PricedTurnUsage`. A run the SDK itself ended as cancelled comes back as `{ ok: true, cancelled: true }`.
- `loopzero-agents/bridge`: `runTimelineTurn` and `runOutcome` run a turn on a kept session agent from the run's timeline (`run.events()`), so live text deltas reach the client. `loopzero-agents/control` adds `timelineSessionTurn`, the matching `runTurn` for `createSessionStore`.
- `loopzero-agents/bridge`: `turnEventStream` turns a turn runner into the async source `generateAgentRoutes` streams. Its `done` carries the turn's usage, model and cost, and a failed turn that streamed no error ends with one `turn_failed` error.
- `loopzero-agents/bridge`: `completeFromTurnRunner` is the OpenAI-compatible `complete` port over any turn runner. It and `completeFromTurn` now throw `TurnCompletionError` (code `turn_failed` or `run_cancelled`, same message as before) in place of a plain `Error`.
- `loopzero-agents/usage`: `pricedTurnUsage` and the `PricedTurnUsage` type.

LoopClaw's `/control`, WebChat and HTTP API turns now run on these. Nothing changes in what LoopClaw sends or logs.
