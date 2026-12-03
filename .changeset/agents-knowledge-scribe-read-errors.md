---
'loopzero-agents': patch
---

`createMeetingNotesScribe` skips a transcript deleted between the folder listing and its read, and reports a transcript it cannot read or a state file it cannot write as `KnowledgeDocumentScribeError`, as documented, instead of the raw file system error.
