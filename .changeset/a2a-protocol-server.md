---
"loopzero-agents": minor
"loopzero": minor
---

Agents answer A2A protocol 1.0 at `POST /api/agents/<name>/a2a`, with tasks, streaming, resubscription, cancellation and push notifications, and resume a task that paused for an approval when the client sends `toolDecisions`. The well-known card describes that endpoint in 1.0. `configureA2A` keeps tasks on disk, turns push notifications on and signs the cards. `export const a2a = false` turns the route off. `loopzero-agents/a2a` exports the server pieces. (#180)
