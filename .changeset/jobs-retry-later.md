---
"loopzero": minor
---

A job handler can say when to retry and when not to, without importing loopzero (#38). An error with a finite `retryAfterSeconds` is retried after that wait instead of the backend's backoff, such as a send a platform answered with 429 and a `Retry-After`; `RetryLaterError(message, seconds)` is the ready-made one. An error with `nonRetryable: true` is not retried, like `NonRetryableError`. The structural check is what lets a gateway package throw its own errors and have the runner honor them.
