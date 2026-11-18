---
'@getloopscale/loopzero-presenter': minor
---

Mark the `@getloopscale/loopzero-sdk` and `zod` peers optional so the UI kits can import the root entry, which loads neither at runtime. Only `@getloopscale/loopzero-presenter/wire` needs `zod`.
