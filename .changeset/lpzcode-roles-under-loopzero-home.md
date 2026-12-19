---
"lpzcode": patch
---

LoopCode runs on `loopzero-sdk` 0.17.0 and `loopzero-acp` 0.1.17. With `LOOPZERO_HOME` set, the subagents in `$LOOPZERO_HOME/agents/` are now LoopCode roles too, with the notes their `memory:` declares; the ones in `~/.loopzero/agents/` still load, and a role in `$LOOPZERO_HOME/agents/` wins over one of the same name there. Since `loopzero-sdk` 0.16.0 the SDK loads `$LOOPZERO_HOME/agents/` by itself, so without this those roles reached the agent without their memory.
