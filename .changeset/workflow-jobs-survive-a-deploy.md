---
"loopzero": minor
---

Jobs and workflows survive a deploy (#117). `defineWorkflowJob(name, { workflow })` in `loopzero/server/jobs` runs a `loopzero-sdk` workflow with the job id as run id: the first attempt starts the run and a later one continues it after the last completed step, on any worker that shares the workflow's store. `defineJob` takes `handOffOnShutdown: true`: when the worker stops, `ctx.signal` aborts with a `JobWorkerStoppingError`, and if the handler then throws, another worker can take the job at once and the attempt is not counted. `JobContext` gains `jobId`, and `JobBackend` an optional `release`, which both first-party backends implement.

A worker that stops now gives back the jobs it had leased and not started. It used to run all of them before `stop()` resolved.
