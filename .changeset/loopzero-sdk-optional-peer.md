---
"loopzero": patch
---

Declare `@getloopscale/loopzero-sdk` as an **optional** `peerDependency` (`>=2.9.0`). Apps using the agent layer (`@getloopscale/loopzero-agents`, which loopzero depends on) need `@getloopscale/loopzero-sdk >=2.9.0`; previously that requirement was only carried transitively via `@getloopscale/loopzero-agents@0.8.0`'s peer. Now loopzero signals it directly so consumers get a clear install-time message. Optional — apps that don't use the agent layer are unaffected (mirrors the `@getloopscale/loopzero-ui` optional-peer pattern).
