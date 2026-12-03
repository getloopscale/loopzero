---
'loopzero-agents': minor
---

`OpenShellSandbox` takes `mirrorFrom`, OpenClaw's `mirror` workspace mode: the local directory stays the source of truth, is copied into the sandbox before each command and reconciled back after it against what was uploaded. A path only the sandbox changed takes the sandbox version, a path only the host changed keeps the host version, and a path both changed keeps the host version and throws `WorkspaceMirrorConflictError` with the command's result and a saved copy of the sandbox file, or, with `mirrorConflicts: 'report'`, returns that result with the conflict appended to `stderr`. `.git` at every depth and the root `hooks` and `git-hooks` never cross, links and special files are never created, and each direction is capped by `mirrorMaxBytes` (256 MiB by default). `WorkspaceMirror` does the same over any `RemoteShellChannel`.
