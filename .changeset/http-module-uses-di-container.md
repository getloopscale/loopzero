---
'@getloopscale/loopzero-http': minor
---

`LoopZeroApp.create({ module })` now resolves providers and controllers through an `@getloopscale/loopzero-di` `Container` instead of a private map built with `new`, so constructor dependencies, scopes and `@PreDestroy` work. New `container` option; `@getloopscale/loopzero-di` is an optional peer dependency, required for `module`.
