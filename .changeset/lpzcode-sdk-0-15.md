---
"lpzcode": patch
---

LoopCode runs on `loopzero-sdk` 0.15.0 and `loopzero-acp` 0.1.15. The SDK keeps memory in its state root (`~/.loopzero/projects/<encoded project path>/` by default); facts an earlier version stored in the project's `.loopzero/memory/` are still listed by `/memory`, and `/memory forget` cannot remove them until they are moved.
