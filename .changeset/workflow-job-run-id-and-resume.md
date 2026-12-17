---
"loopzero": minor
---

`defineWorkflowJob` takes a `runId` option that reads the run id from the job input, so a route can pick the id, enqueue the job and answer with it. `defineWorkflowResumeJob` continues a run suspended at an approval gate in a worker: enqueue it with `{ runId, stepId, payload }`, and a redelivery does not apply the decision twice. Both take `onSuspended`, told the step a run stopped at so the app can ask for the decision ([#138](https://github.com/getloopscale/loopzero/issues/138)).
