---
'@getloopscale/loopzero-agents': patch
---

`@getloopscale/loopzero-agents` now declares `@getloopscale/loopzero-sdk` `^5.8.0`, the first version whose root exports `ToolContext`, which the A2A client imports. The `^5.3.0` it declared let a package manager resolve 5.3 to 5.7, where building or type-checking `@getloopscale/loopzero-agents` fails with `Module '"@getloopscale/loopzero-sdk"' has no exported member 'ToolContext'` (#977)
