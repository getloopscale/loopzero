---
"loopzero-agents": minor
---

`loopzero-agents` needs `loopzero-sdk` 0.4.1. The `post_assistant_reply` and `on_session_end` hooks of an agent carry the run's `usage` and `cost`, once per run, and `usageFromRun` reads that context as it reads a run result (#25).
