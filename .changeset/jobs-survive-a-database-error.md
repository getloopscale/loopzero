---
'loopzero': patch
---

A dropped database statement no longer changes what is recorded about a background job. The worker writes a job's outcome again until its lease runs out, so a job that finished is not reported failed. A follow-up job that cannot be written now fails its parent with `FollowUpJobNotWrittenError`, which follows `maxAttempts`, instead of being lost. (#222, #223)
