---
'loopzero-agents': minor
---

`loopzero-agents/bridge` exports `createToolLoopGuard()`, a plugin that blocks a tool after repeated failed calls with changing arguments, and blocks every tool once a run keeps getting results it already had. Inside one parallel batch, a call past the limit waits for the running calls of its tool before it is decided, so a batch of guesses is stopped at the same call as one guess per step. `Toolset.without()` removes denied tools after a profile. `loopzero-agents/sandbox-backends` exports `openSshCheckout()`, a disposable git checkout on an ssh host, made from a bundle and bundled back; its `prepareEnvironment()` runs the repository's environment recipe on the host. `prepareWorkspace()` and `detectWorkspaceRecipe()` take a `files` reader, so detection can read a checkout on another machine.

`probeSshTarget()` no longer reports a reachable host as failed: it enters the remote directory without the kill-on-disconnect wrapper, which read the probe's closed stdin as a lost client and killed the check.
