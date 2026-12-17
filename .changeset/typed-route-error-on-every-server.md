---
"loopzero": patch
---

A `LoopZeroError` thrown in a route answers with its own status and code under `loopzero dev`, `loopzero start` and the deploy adapters. Their route pipeline sent every error that was not an auth error as a 500 `INTERNAL_ERROR`; it now shares the mapping the other request pipelines use, so `CONFLICT` answers 409 and `NOT_FOUND` 404. (#140)
