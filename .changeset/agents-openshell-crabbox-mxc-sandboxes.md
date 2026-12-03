---
'loopzero-agents': minor
---

`loopzero-agents/sandbox-backends` adds three `SandboxBackend` implementations, chosen through `buildSandboxBackendFor` with the new kinds `openshell`, `crabbox` and `mxc`. `OpenShellSandbox` runs commands in an NVIDIA OpenShell sandbox through the `openshell` CLI: it creates the sandbox when it is missing, waits until it is ready and runs each command over the SSH configuration the CLI prints. `CrabboxSandbox` runs commands on a Crabbox lease that the repository claims, after checking that the provider supports it. `MxcSandbox` runs commands in a Windows MXC ProcessContainer through `wxc-exec.exe`, with the workspace writable or read-only and the network blocked by default. `assertSandboxBackendReachable` probes each of them at start (`probeOpenShell`, `probeCrabbox`, `probeMxcExecutor`). The two remote backends take only `workspace-write`, and `mxc` refuses `danger-full-access`. Errors are typed: `OpenShellCommandError`, `CrabboxCommandError` and `CrabboxLeaseRetiredError`.

`OpenShellSandbox` and `CrabboxSandbox` are also a `RemoteShellChannel`, and `SshFilesystem` now takes `{ channel }` in place of an ssh target, so the file tools act on the directory the remote shell runs in. Their `seedFrom` option copies a local directory into that remote directory on first use while it is still empty, leaving `.git` out (`seedRemoteWorkspace`, `RemoteWorkspaceSeedError`). The remote copy is then the workspace; nothing is copied back. `SshRunResult` is now exported.

`SshSandbox` now kills a timed-out or aborted command even where the remote shell is not allowed to signal its own process group: it falls back to the command's process tree.
