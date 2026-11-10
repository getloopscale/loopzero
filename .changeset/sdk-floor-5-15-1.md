---
'@getloopscale/loopzero-agents': minor
'loopzero': patch
'create-loopzero': patch
---

The `@getloopscale/loopzero-sdk` floor is now 5.15.1, in `@getloopscale/loopzero-agents`, `loopzero` and the `create-loopzero` template. 5.15.1 recovers several Gemini `<ctrl42>call` calls under one marker and keeps that text out of `text_delta` while streaming. `@getloopscale/loopzero-agents/persistence` now re-exports `SqliteSessionStore` and `SqliteSessionStoreOptions`, and `@getloopscale/loopzero-agents/sandbox` re-exports `DockerSandbox`, `DockerRunner`, `DockerRunResult` and `DockerSandboxConfig`, which the SDK added in 5.15.0.
