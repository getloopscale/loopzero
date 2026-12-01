---
'loopzero-agents': minor
---

`loopzero-agents/tools` adds the rest of the knowledge store and of deep research.

Knowledge:

- `createKnowledgeExtractor({ store, generate })` reads a finished conversation through an injected model call and records the facts and commitments the user stated. Each record carries the conversation and the excerpt it came from. It skips what is already stored and replaces a fact the new one contradicts.
- `createKnowledgeCheckpoints(file)` commits the knowledge file to a Git repository of its own beside it after every change. `store.restore(commit)` puts the file back as it was. A missing `git` is a `KnowledgeCheckpointError` with code `KNOWLEDGE_GIT_MISSING`, and the change itself is kept.
- `store.timeline(entityId)` and the `knowledge_timeline` tool list an entity's facts and commitments in time order, replaced facts included.

Deep research:

- `createWebSourceReader` reads PDF sources through the `read_pdf` extraction of `loopzero-sdk-tools`.
- `createResearchJobs` runs research as background jobs, one file per job. A job reports its progress, survives a restart (`resume()` repeats no search, read or model call it already made) and sends its report through a `DeliverPort`.
- `createResearchJobTools` gives an agent `deep_research_start`, `deep_research_status`, `deep_research_result` and `deep_research_cancel`.
