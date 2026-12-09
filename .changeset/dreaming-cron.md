---
"loopzero": minor
---

`defineDreamingCron(name, { schedule, agents })` in `loopzero/server/cron` runs the nightly memory consolidation as a framework cron (#38). At each tick it calls each agent's `reflect`, then its dreaming's `run({ trigger: 'schedule' })`, one agent after the other; under the shared cron lock the tick runs once across replicas, which a dreaming's own timer cannot promise. An agent that fails does not stop the others, and the tick then rejects naming each agent that failed.
