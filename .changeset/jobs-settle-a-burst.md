---
"loopzero": minor
---

A burst of messages to one conversation can be answered as one batch (#38). `settle: { seconds, maxSeconds }` on enqueue, with a `concurrencyKey`, makes the job available `seconds` after it was enqueued and moves the pending jobs of the same name and key, which no worker has leased yet, to that same time. Three messages typed a second apart then reach a `batch` job together once the person stops typing, instead of the first being answered alone and the other two after it. No job waits longer than `maxSeconds` after its own enqueue (four times `seconds` by default), so a chat that never pauses is still answered. `ctx.queue.enqueue` and the `enqueue` mode of `handleChannelWebhook` forward it; there, a message without a `concurrencyKey` is queued at once. `settle` without a `concurrencyKey`, a non-positive `seconds` or a `maxSeconds` below `seconds` throw `InvalidSettleError`. Both `InMemoryJobBackend` and `PostgresJobBackend` support it.
