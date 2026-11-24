---
'@getloopscale/loopzero-agents': patch
'@getloopscale/loopzero-host': patch
---

`ForeignImportError` and `SettingsFileError` extend `LoopZeroAgentError` with a stable `code` and an explicit `isRetryable`, so `isTransientError` sees them. `@getloopscale/loopzero-host` now declares `@getloopscale/loopzero-sdk` `>=12.0.0`: the channel assistant uses the `agent` form of `Agent.sessionPool` and the mask handle's `flush()`, which SDK 12 added.
