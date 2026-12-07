---
"loopzero": patch
---

`loopzero` accepts `loopzero-ui` 0.2 as its optional peer. The range was `^0.1.0`, which under npm's rules for 0.x excludes 0.2.0, so `npm ci` of the latest of both failed with ERESOLVE. It is now `^0.1.0 || ^0.2.0` (#33).
