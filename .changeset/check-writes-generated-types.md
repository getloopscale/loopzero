---
"loopzero": minor
"create-loopzero": patch
---

`loopzero check` now writes the generated declarations in `.loopzero/` (`client.d.ts`, `actions.d.ts`, `agents.d.ts`, and the services clients when the config declares services) before it runs `tsc`, and reports that as its own `types` step. A fresh checkout no longer fails the typecheck with TS2307 for `@loopzero/client`. If writing them fails, the typecheck still runs, so you see both results.

The new `loopzero types` command only writes those files and prints their paths, for a CI job or an editor that typechecks without running `dev` or `build`. The default `create-loopzero` template's `typecheck` script runs it before `tsc` ([#149](https://github.com/getloopscale/loopzero/issues/149)).
