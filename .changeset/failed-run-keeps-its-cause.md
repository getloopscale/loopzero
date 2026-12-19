---
"loopzero-agents": patch
---

A failed run reaches the app and the delegating agent with its cause. The error event keeps the message the run reported, from the status message or from `wait()`, and the run's code. `retryable` follows the typed SDK error, so a rate limit or a 5xx can be retried, and the error event gains two optional fields, `statusCode` and `cause` (non-enumerable, kept off UI chunks). `Delegation to agent "x" failed` carries the real message, and its `cause` is a `LoopZeroAgentError` with the code, the retry verdict and the original error. A run that reported nothing names its status in place of "Agent error" or "run error". The event's `code` is now the run's own code (for example `rate_limit`) when it named one, and `AGENT_ERROR` only when it did not, so a handler that compared the code with `AGENT_ERROR` to detect any failure should check `type === 'error'` instead.
