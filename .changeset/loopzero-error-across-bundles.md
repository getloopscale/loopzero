---
"loopzero": patch
---

A `LoopZeroError` thrown in a route keeps its status under `loopzero dev` and `loopzero start`. The CLI server and `loopzero/server/http` hold different copies of the class, so the server treated the error as unknown and answered 500. Every instance now carries a registry symbol that `instanceof LoopZeroError` reads, whichever copy built it. (#140)
