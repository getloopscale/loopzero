---
'@getloopscale/loopzero-agents': patch
---

`@getloopscale/loopzero-agents/config` adds `sdkHomeStep` (sets `LOOPZERO_HOME` and `LOOPZERO_AUTH_HOME` from a directory name or an SDK profile, with `onConflict: 'refuse' | 'env-wins'` and a typed `SdkHomeConflictError`) and `secretRefsStep` (resolves secret references in the environment) for `defineAppBootstrap`.
