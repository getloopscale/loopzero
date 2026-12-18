---
"loopzero": minor
---

`defineJob`, `defineWorkflowJob` and `defineWorkflowResumeJob` take an `onFailed` hook that runs once when a job has failed for good: its last attempt threw, it threw `NonRetryableError`, its input did not parse, or the worker of its last attempt died. It gets the job id, the stored input, the attempt, the last error and the reason; a workflow job adds the run id, and a resume job the run id from its input. A failure that will be retried does not call it. `JobDequeueOptions` takes `onExpiredLastLease`, which both bundled backends call for each job they fail on an expired last lease ([#142](https://github.com/getloopscale/loopzero/issues/142)).
