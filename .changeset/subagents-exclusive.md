---
"loopzero-agents": minor
"loopzero": minor
---

`AgentBuilder.subagents(map, { exclusive: true })` makes `map` the whole set of subagents: the runtime reads no `agents/*.md` from disk (`local.subagentSources: []`), so an app that discovers its own roles and refuses one does not see the runtime load it anyway. Without the option the runtime still discovers role files from the roots `settingSources` grants. `loopzero-agents` now needs `loopzero-sdk` 0.18.0, and `loopzero` raises its `loopzero-sdk` peer and the version `loopzero start` accepts to match: 0.17.0 ignores the option without a word and reads the files anyway. (#159)
