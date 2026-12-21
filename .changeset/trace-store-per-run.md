---
'loopzero': patch
---

Traces: a run record belongs to its run span, so a run under another run's `traceparent` no longer replaces it; a run whose stream reported an error is kept and exported as failed; a store that throws no longer cuts a run's answer off.
