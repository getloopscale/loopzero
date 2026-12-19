---
"lpzcode": patch
---

A role LoopCode refuses is no longer delegable. LoopCode refuses a role whose `memory:` scope it cannot honor and says so, but since `loopzero-sdk` 0.16.0 the runtime also read the same file from `~/.loopzero/agents/` (or `$LOOPZERO_HOME/agents/`) and ran the role without its notes. The agent and every delegated role now get only the roles LoopCode kept. LoopCode runs on `loopzero-sdk` 0.18.0 and `loopzero-acp` 0.1.18. (#159)
