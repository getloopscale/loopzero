---
'loopzero': patch
---

Fix `loopzero build --target loopscale-cloud` rejecting the current manifest schema. The manifest builder emits `version: 2` whenever a project name is configured, but the LoopScaleCloud adapter hard-rejected anything other than `version === 1`, so the build failed the version gate before producing any artifact (getloopscale/loopzero#9). The adapter now accepts both v1 (deprecated) and v2 manifests and reports the consumed `schemaVersion`; truly unknown versions still throw the forward-compat guard.
