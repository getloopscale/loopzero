---
"loopzero-agents": minor
---

A scheduled job can run once. The scheduler reads a cron of `@at <ISO 8601 instant with its offset>` as one run at that instant, then removes the job from the store; an instant that passed while the host was down runs at start. `schedule_job` takes `at` (an instant) or `after` (a delay such as `2m`) beside `cron`, exactly one of the three, and refuses an instant in the past. `createScheduleTools({ target })` binds the tools to one chat: the model names no platform or channel, and the list and cancel tools see only that chat's jobs. `readRunAt`, `atShorthand` and `AT_PREFIX` are exported from `loopzero-agents/tools`. (#53)
