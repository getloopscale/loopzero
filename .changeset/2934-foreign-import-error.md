---
'@getloopscale/loopzero-agents': patch
---

`ForeignImportError` extends `LoopZeroAgentError` with a stable `code` and a declared `isRetryable` (only `locked` is retryable).
