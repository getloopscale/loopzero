---
"loopzero-agents": minor
---

`loopzero-agents` needs `loopzero-sdk` 0.7.1. `loopzero-agents/sandbox` also exports `SandboxReattachError` and the types `E2BConnectOptions`, `E2BSandboxClass` and `SandboxStartResult`, and the package root exports `SessionForkError`, which `forkBeforeUserTurn` lets through when the store refuses the destination.
