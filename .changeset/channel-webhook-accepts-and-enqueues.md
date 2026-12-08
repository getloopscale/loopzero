---
"loopzero": minor
---

`handleChannelWebhook` can accept and enqueue (#38). With `enqueue: { backend, job, eventId, concurrencyKey }` in place of `onMessage`, a delivery whose signature checked out is stored as a job holding the `ChannelMessage`, and the 200 is sent only after that. A process that stops right after answering loses no message, the platform's event id is kept as the idempotency key for a day after the job finished so a redelivery is one job, and the messages of one conversation run one at a time. A delivery that cannot be stored answers 503, which platforms deliver again. `onMessage` is now optional, and a config must pass exactly one of the two.
