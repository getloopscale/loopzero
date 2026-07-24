---
'@getloopscale/loopzero-agents': minor
---

Pass-through barrels for the 5 already-OO / pure SDK domains (M58).

The layered boundary `SDK → LoopZero → AgentBuilder`: `@getloopscale/loopzero-agents` now re-exports the SDK domains
that are already object-oriented or pure helpers, so a consumer imports them from the LoopZero layer
instead of `@getloopscale/loopzero-sdk*` directly. Re-export, never a wrapper (parsimony Rung 9) — wrapping
`Agent.create()` or a pure `transcriptPath()` would be ceremony without value.

- **core** (main barrel): `Agent`, `Squad`, `Tool`, `Provider` + `SDKAgent` / `CustomTool` /
  `SessionRecord` types.
- **`@getloopscale/loopzero-agents/sandbox`**: `LocalSandbox`, `SandboxBackend`, `SandboxConfig`.
- **`@getloopscale/loopzero-agents/persistence`**: `transcriptPath`, `encodeProjectDir`, `atomicWriteText`,
  `SessionRecord`.
- **`@getloopscale/loopzero-agents/interactive`**: `InteractiveBackend`, `StartInteractiveOptions`,
  `StartInteractiveResult`.
- **`@getloopscale/loopzero-agents/pty`**: `PtyInteractiveBackend` (optional peer `@getloopscale/loopzero-sdk-pty` — only consumers
  of this subpath need it installed).

A surface test locks each barrel's symbols so a dropped re-export fails loudly. The `@getloopscale/loopzero-sdk`
peer range moves to `^4.19.0` — the `/interactive` and `/sandbox` subpaths this layer re-exports live
there. Consumers already on SDK 4.19+ are unaffected.
