---
'@getloopscale/loopzero-http': patch
---

The `AgentRuntime.generateAgentRoutes` input type declares `compiledOptions` optional, matching `@getloopscale/loopzero-agents`, which never reads it.
