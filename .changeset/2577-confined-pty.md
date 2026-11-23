---
'@getloopscale/loopzero-agents-pty': patch
---

`@getloopscale/loopzero-agents-pty` requires `@getloopscale/loopzero-sdk-pty` 0.4.0 or later and re-exports `createConfinedPtyBackend` and `probeConfinement`, so an app takes the confined shell and its probe from one place.
