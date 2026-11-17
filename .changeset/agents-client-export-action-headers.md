---
'@getloopscale/loopzero-agents': minor
---

`@getloopscale/loopzero-agents/client` exports `AGENT_ACTION_HEADERS` and `agentRequestHeaders`, so a plain `fetch` to an agent route can send the `X-LoopZero-Action` header its CSRF gate requires.
