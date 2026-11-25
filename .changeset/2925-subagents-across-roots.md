---
'@getloopscale/loopzero-agents': minor
---

`discoverSubagentsAcrossRoots` (`@getloopscale/loopzero-agents/config`) returns the operator's `~/.loopzero/agents/` merged with the project's `.loopzero/agents/` as parsed definitions labelled `origin: 'operator' | 'project'`. The project root is read only under a `projectSettings` posture and wins a name clash; roots it did not read come back in `withheld`.
