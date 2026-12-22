---
'loopzero': patch
---

Stores set at startup (`setTraceStore`, `setFeedbackStore`, `setRunEventStore`, `setThreadRunStore`, `setMcpTaskStore`, `configureA2A`) reach `loopzero start`; the trace listing counts only a run's own spans and retention drops a run's record with its spans; the run and thread routes refuse the session ids of A2A contexts.
