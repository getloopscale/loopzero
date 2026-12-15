---
'loopzero-agents': minor
---

The knowledge store can be shared ([#122](https://github.com/getloopscale/loopzero/issues/122)). `createSharedKnowledge` gives each principal a role per scope, with an access per kind of record. A write that passes the `version` of an entity's profile as `expectedVersion` rejects with `KnowledgeConflictError` when the store moved on. `store.activity` lists what happened, in order. A search hit has a `snippet` around the match, and the `knowledge_search` tool answers with it instead of the whole body. `createKnowledgeSemanticIndex` searches the records by meaning in a vector store, and `createKnowledgeTools({ index, semantic })` gives `knowledge_search` both searches.
