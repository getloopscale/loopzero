---
'loopzero-agents': minor
---

The knowledge store in `loopzero-agents/tools` covers more of what an assistant needs to remember and find again.

- Claims can be beliefs, held by someone (`heldBy`), and every claim records who asserts it (`assertionOrigin`: `source`, `user_belief` or `agent_inference`). A fact or a connection can be withdrawn: it stays in the file and leaves every answer.
- Typed connections between entities (`recordRelationship`, `connections`), and merging two records of one entity (`merge`, `unmerge`).
- The entity types, their fields and the connection labels come from an ontology: the default one (`person`, `organization`, `project`, `place`, `concept`, `meeting`, `other`, and ten labels) or `vault/ontology.yaml` extending it. A bad file refuses to open with `KnowledgeOntologyError`.
- Hand edits of the vault's Markdown pages are read back into the store before every change and every tool call. An edited statement corrects the claim, a removed line withdraws it, a new line under a claim section adds one, and a changed name, alias or field updates the entity. A page whose edit conflicts with the store is left as written, copied to `vault/.conflicts/` and reported as `KnowledgeVaultConflictError`; nothing of it is applied.
- Changes take a lock file beside the store, so two processes on one store keep every write. The file format is now version 2; version 1 files are read and upgraded on the next change.
- `createKnowledgeIndex` adds full-text search (SQLite FTS5 through the optional peer dependency `better-sqlite3`; without it, `KnowledgeSearchUnavailableError`). Old wording of a replaced claim finds the claim that replaced it.
- `createKnowledgeRecallPlugin` brings the records that bear on a message into the turn through the SDK's `pre_user_send` hook, and only into the message sent to the model, never the session history. It recalls only for the owner's own conversation, only claims stated in a conversation or by the owner's hand edit (never a web page's or the assistant's inference), framed as data, within an item and character budget, with an optional reranker gate. Pins the owner approved come first.
- Nine new tools: `knowledge_search` (with an index), `knowledge_connections`, `knowledge_record_relationship`, `knowledge_withdraw`, `knowledge_merge`, `knowledge_unmerge`, `knowledge_ontology`, `knowledge_recall_pin` (refused unless `canApprove` allows it) and `knowledge_history`. `knowledge_timeline` filters by date and claim kind, and the extractor proposes beliefs.
- The explorer routes add `api/conflicts` and, with an index, `api/search`.
