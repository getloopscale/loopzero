---
"loopzero": patch
---

A request's subject resolver now runs once even when an agent's code looks up `subject()` twice at the same time. Concurrent lookups share the pending answer, so the handler keeps its promise of at most one call per request and both lookups see the same caller ([#146](https://github.com/getloopscale/loopzero/issues/146)).
