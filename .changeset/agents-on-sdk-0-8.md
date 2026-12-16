---
"loopzero-agents": minor
---

`loopzero-agents` needs `loopzero-sdk` 0.8.0. `loopzero-agents/sandbox` also exports `SandboxReattachError`, `HostedSandbox` and the types `E2BConnectOptions`, `E2BSandboxClass`, `SandboxStartResult`, `HostedCommandOptions`, `HostedCommandResult`, `HostedSandboxDriver` and `HostedSandboxOptions`, and the package root exports `SessionForkError`, which `forkBeforeUserTurn` lets through when the store refuses the destination.
