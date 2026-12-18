---
"loopzero-agents": minor
---

An `AgentRunner` run without a `sessionId` no longer adds an entry to `<cwd>/.loopzero/agents/registry.json`: its fresh id can never be resumed, and each entry held the whole system prompt. A run that names its session is recorded as before, and the new `registry: false` run option keeps a named session out too ([#145](https://github.com/getloopscale/loopzero/issues/145)).
