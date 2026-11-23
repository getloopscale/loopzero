---
'@getloopscale/loopzero-agents': minor
'@getloopscale/loopzero-host': minor
'loopzero': minor
---

Admit `@getloopscale/loopzero-sdk` 6 through 9: the ranges are now `>=5.32.0 <10`, so npm installs these packages next to the current SDK without `--legacy-peer-deps`. The boot-time SDK compatibility check reads the bounded range, accepting 9 and refusing 10.
