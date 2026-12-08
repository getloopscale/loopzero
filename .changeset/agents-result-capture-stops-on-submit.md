---
"loopzero-agents": minor
---

`createResultCapture(schema, { stopOnSubmit: true })` ends the run on the first valid submission, through the SDK's `endsRun`, without another model call. A model that called `submit_result` again after each `ok` ran the iteration budget out, and the run rejected although `result()` held a valid answer. A submission that fails validation still goes back to the model (#28).
