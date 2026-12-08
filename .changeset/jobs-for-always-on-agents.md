---
"loopzero": minor
---

Jobs can now hold, group and keep what an agent answering chat messages needs (#38). Every option is opt-in, and a job that uses none of them behaves as before; both `InMemoryJobBackend` and `PostgresJobBackend` implement them.

- `runAt` on enqueue makes the job available at that time, for a follow-up set for a given moment.
- `concurrencyKey` on enqueue runs the jobs of one name that share the key one at a time, oldest first. Pass the conversation id and two messages of one chat are never answered at once. In Postgres a unique index on the running key holds it even when two workers pick a job in the same instant, and a lease that ran out frees the key.
- `keepKeyForSeconds` on enqueue keeps the idempotency key that long after the job finished, so a webhook the platform delivers again returns the finished job instead of running it a second time.
- `batch: { max }` on `defineJob` takes the pending jobs that share a leased job's `concurrencyKey` into the same run; the handler reads them in `ctx.inputs`, and `ack` or `nack` finishes all of them.
- `maxRunSeconds` on `defineJob` makes the runner renew the lease while the handler runs, however short the worker's `lockSeconds`, and abort `ctx.signal` once that time has passed.

`PostgresJobBackend.migrate()` adds the columns and indexes these need to an existing table.
