---
'@getloopscale/loopzero-tauri': patch
---

Raise the `loopzero` peer floor to `>=0.65.0`. `@getloopscale/loopzero-tauri/sidecar` imports `AgentModule` from `loopzero/server/agent`, which `0.65.0-next.0` does not export, so the declared floor could not build.
