---
"loopzero": minor
---

`loopzero/testing` exports `createTestJobQueue({ pool, jobs })` for testing an app's jobs against a real Postgres (#38). It runs the same `PostgresJobBackend` and runner as production on a table of its own, so tests in parallel do not see each other's jobs. `drain()` runs every job available now and the jobs those queue, leaving a job held by `runAt` or a retry delay queued, and `close()` drops the table. The pool is yours; the kit adds no driver dependency.
