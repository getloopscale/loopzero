---
"@getloopscale/loopzero-agents": patch
---

`ForeignImportError` extends `LoopZeroAgentError` with a stable `code` and `isRetryable: false`, so `isTransientError` sees it.
