---
'@getloopscale/loopzero-agents': minor
---

`RefreshFailure` now extends `LoopZeroAgentError` (code `oauth_refresh_failed`, `isRetryable` mirrors `.transient`, `cause` is the original error), so `isTransientError` works on a refresh failure. It is exported from `@getloopscale/loopzero-agents/auth`.
