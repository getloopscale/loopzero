---
"loopzero": minor
"loopzero-agents": minor
---

`loopzero start` keeps agent turns across a crash or a deploy. Each turn of a served agent is held under a lease and written step by step, and a worker continues the turns a stopped process left unfinished, at startup and then every 30 seconds. On SIGTERM the server refuses new turns, waits up to 30 seconds for the running ones, and leaves any still running to another process, which continues it from its last step. `agents.durableTurns` in `loopzero.config.ts` sets `leaseMs`, `recoverEveryMs`, `drainTimeoutMs` and the lease store of each agent (`leases`, a directory per agent by default), or turns it all off with `false`. `loopzero-agents` passes `runLeases`, `runLeaseMs` and `recoverInterruptedTurn` through to `loopzero-sdk`. Both packages now need `loopzero-sdk` 0.22.0 or later. (#176)
