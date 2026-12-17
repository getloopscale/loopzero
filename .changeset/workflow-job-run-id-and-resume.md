---
"loopzero": minor
---

`defineWorkflowJob` takes a `runId` option that reads the run id from the job input, so a route can pick the id, enqueue the job and answer with it. `defineWorkflowResumeJob` continues a run suspended at an approval gate in a worker: enqueue it with `{ runId, stepId, payload }`, and a redelivery does not apply the decision twice ([#138](https://github.com/getloopscale/loopzero/issues/138)).
