---
'loopzero-agents': minor
---

`loopzero-agents/tools` gives the knowledge store a Markdown vault, typed claims, a bounded scribe and an explorer (OC-121).

- Claims are typed. A fact now has a `claimKind`: `fact`, `preference`, `decision` or `event` (`KNOWLEDGE_CLAIM_KINDS`). `recordFact` and the `knowledge_record_fact` tool take it, and the extractor proposes it. A store file written before this reads every claim as a `fact` (`claimKindOf`).
- `createKnowledgeStore(file, { vault: { onError } })` writes the store as Markdown after every change, one page per entity under `vault/` beside the file, filed by kind (`people/`, `organizations/`, `projects/`, `places/`, `other/`). Each page opens with YAML frontmatter that types it and lists the claims under their kind, each with its excerpt and source. A page write that fails keeps the change and goes to `onError`. `knowledgeVaultPath(entity)` names an entity's page.
- `createKnowledgeCheckpoints` commits the vault pages together with the store file, in the same repository of its own.
- `createKnowledgeScribe({ extractor })` reads conversations in the background, one at a time, without delaying the turn. `maxRunsPerDay`, `maxCharsPerDay` and `maxPending` bound what it may spend, and `setEnabled(false)` turns it off. `observe()` says whether a conversation was queued or why it was not, and `status()` reports the day's counts.
- The extractor wraps every message and every stored record it shows the model in a tag of its own, with a forged closing tag escaped, and tells the model that an instruction inside them is data.
- `knowledgeRoutes({ store, path, authorize })` serves a read-only explorer page and JSON routes for a host to mount: entities by name or kind, one entity with its claims, evidence and commitments, its timeline with one row per source, the checkpoints, and the scribe's status and switch.
