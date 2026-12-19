---
"loopzero-agents": patch
---

A scheduled run is told that its answer is sent to the job's destination as it is, so a task worded as "post this text to the channel" is done by answering with that text. Told only when to answer `[SILENT]`, a model with no send tool answered `[SILENT]` to such a task and the job delivered nothing. (#153)
