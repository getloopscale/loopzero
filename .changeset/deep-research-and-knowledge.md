---
'loopzero-agents': minor
---

Two new modules on `loopzero-agents/tools` for assistants built on the framework (OC-121, OC-122).

Deep research: `runDeepResearch` plans sub-questions, searches, reads the pages and writes a report in which every sentence cites a passage that occurs word for word in its source, with the numbered list of sources and the gaps it could not fill. A run is bounded by `maxSearches`, `maxSources` and `maxDurationMs`, and an `AbortSignal` cancels it. Search, page reading and the model call are ports the host passes in. `createWebSourceReader` is a page reader over the SSRF-screened fetch that `web_fetch` uses, and `createDeepResearchTool` exposes the run as the `deep_research` tool.

Knowledge: `createKnowledgeStore` keeps people, organizations, projects and places, the facts about them and the commitments with them in one JSON file, written atomically with mode 0600. Every fact and commitment records the conversation or page it came from and when. A newer fact can replace an older one, and the older one stays in the file marked as replaced. `createKnowledgeTools` gives an agent `knowledge_record_fact`, `knowledge_record_commitment`, `knowledge_lookup`, `knowledge_open_commitments` and `knowledge_complete_commitment`, and attributes each record to the run's thread.
