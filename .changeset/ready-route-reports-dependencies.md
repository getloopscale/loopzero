---
"loopzero": minor
---

`GET /__loopzero/ready` answers 503 when the app's dependencies are down. Under `loopzero start` and `loopzero dev` it pings the configured `jobs.backend` when the backend has `ping()` (`PostgresJobBackend` runs `SELECT 1`; `JobBackend` gains `ping` as an optional method) and calls the `ready` probe an app declares in `loopzero.config.ts`, a function resolving to a boolean. Before, `start` registered only the liveness route, so readiness answered 200 with Postgres stopped and nothing could register a probe. `loopzero dev` now serves `/__loopzero/health` and `/__loopzero/ready` too; both used to return the SPA's HTML. (#1071)
