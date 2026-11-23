---
'@getloopscale/loopzero-host': patch
---

`@getloopscale/loopzero-host` exports `teeOutput` from its root: it mirrors stdout and stderr to a bounded file and returns an uninstall function.
