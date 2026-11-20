---
'@getloopscale/loopzero-agents': minor
---

`bindToolScope` accepts `protectedPaths`, and `@getloopscale/loopzero-agents/tool-scope` exports `createPathVetoPlugin` and `vetoPathCall`, a symlink-safe `pre_tool_call` veto for those paths, with `resolveRealPath`, `isWithin` and `SymlinkLoopError`.
