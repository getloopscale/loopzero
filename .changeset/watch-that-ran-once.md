---
"loopzero-agents": patch
---

`schedule_job` refuses `untilDone` together with `at` or `after`. Such a job looked one time and was gone, while the agent had told its owner that it would keep watching.
