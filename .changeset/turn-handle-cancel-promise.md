---
"loopzero-agents": patch
---

`SdkTurnHandle.cancel` returns `Promise<void>`, as the SDK's `Run.cancel` does, so an agent from `toAgentFactory` can be passed to the goal loop of `loopzero-sdk` 0.8.0. A handle of your own whose `cancel` returns something else needs `async cancel() {}`.
