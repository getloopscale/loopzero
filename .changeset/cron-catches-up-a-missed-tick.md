---
"loopzero": minor
---

A cron can catch up the tick it missed (#38). With `catchUp: 'latest'`, when the scheduler starts it fires the most recent tick that passed while no process ran the cron, such as during a deploy, once across replicas. Older missed ticks are not replayed, and a cron that never fired has nothing to catch up. The cron lock records which ticks fired; `CronLock` gains an optional `lastFired(name)`, which the Postgres lock implements. Without such a lock the scheduler logs a warning and fires nothing extra.
