---
"loopzero-agents": minor
---

Deliver an event from outside into the session that owns the conversation (#114). `createNotificationCenter({ sessions })` in `loopzero-agents/control` records a notification and puts it in front of that session's agent: into the running turn when there is one, else as a turn of its own, so the owner's next message finds it in the history. A repeated `idempotencyKey` returns the first record. `notBefore` holds a notification back. A delivery that fails stays `pending` for `deliverDue()`, or for a job running `deliver(id)`, until `maxAttempts`. Each attempt holds a lease that is renewed while the turn runs, so two workers do not deliver the same notification at once; a worker that dies before writing the result leaves it to be delivered again. Stores: `createInMemoryNotificationStore` and, in `loopzero-agents/postgres`, `createPostgresNotificationStore`.
