---
'loopzero-agents': minor
---

The scheduler in `loopzero-agents/tools` runs `@every <duration>` jobs on its own timer, from one second up: fixed steps a cron expression cannot express (`@every 30s`, `@every 7m`), and self-paced jobs. A job with `pacing: { minMs, maxMs }` lets each run pick the delay before the next one by ending its answer with `[NEXT <duration>]`. The choice is clamped to the bounds, and the `@every` delay applies when a run picks none or an unreadable one. The token never reaches the chat, and the next run is kept in the store (`setNextRunAt` on both built-in stores), so a restart resumes it. An unusable `@every`, a pacing without one, or a timezone on one raises `IntervalScheduleError`. `schedule_job` still takes cron expressions only.
