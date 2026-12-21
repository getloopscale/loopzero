---
'loopzero': minor
---

The job worker can run several jobs at once: set `jobs.worker.concurrency` (or `concurrency` in `createJobWorker`) and a short job no longer waits behind a long one. It ran one lease at a time and awaited each lease of a poll in turn, so an hour-long job held the only slot and a job a person was waiting on stayed unleased. The default stays 1, one job at a time. The worker now leases only as many jobs as it has free slots, so a leased job no longer sits in memory while its lease runs out, and `stop()` waits for every job in flight. `JobRunner` gains `lease()` and `run()`, which the worker uses in place of `tick()`; a hand-written `JobRunner` has to add them. (#137)
