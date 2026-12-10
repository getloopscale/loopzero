---
"loopzero-agents": patch
---

`turnEventStream` closes a finished turn with a `done` that carries its usage when the runner sent none. A local `loopzero-sdk` run streams `system`, `user` and `assistant` messages and no terminal `status`, so a turn run by `runBoundaryTurn` produced no `done`, and the `finish` chunk a web client reads had no tokens, time, cost or model. The `done` now takes the turn's token counts, model and cost from its outcome and the time the turn took; a cancelled turn still gets none. A runner's own `done` with no duration takes the measured one. (#56, #57)
