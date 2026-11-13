---
'@getloopscale/loopzero-agents': minor
---

`Shutdown.register` now returns a disposer, and `@getloopscale/loopzero-agents/commands` exports `exitAfterDrain` for a normal exit that lets output drain. `createShutdown` takes `drain: true` to use it.
