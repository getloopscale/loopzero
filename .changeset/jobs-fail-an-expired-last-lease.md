---
"loopzero": patch
---

A job whose lease expired on its last attempt is failed by the next `dequeue` instead of being leased again past `maxAttempts`. A worker that died before `ack` or `nack` (a crash, a heap abort) left the job to run again, so a job that crashed the process restarted the app in a loop. `PostgresJobBackend` records it with `failed_at` and the `last_error` "lease expired on the last attempt"; `InMemoryJobBackend` drops it with a warning. `dequeue` takes `maxAttemptsByName`, the ceilings from the job definitions, which the runner passes, so the definition's `maxAttempts` decides here as it does in `nack` (#11, #24).
