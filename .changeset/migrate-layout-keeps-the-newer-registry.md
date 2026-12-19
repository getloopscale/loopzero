---
"loopzero": patch
---

`loopzero migrate layout` no longer stops on the agent registry when the project already ran on `loopzero-sdk` 0.15 before it migrated. That SDK rewrites `agents/registry.json` at the state root on every run, so the copy left in `.loopzero/agents/` is older and nothing reads it. When the one at the state root is at least as new, it stays, the project copy moves beside it as `registry.json.stale`, and the command says so. A registry in the project that is newer, and any other file whose destination exists, is still refused. (#152)
