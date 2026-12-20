---
'create-loopzero': patch
---

The chat page of a new project names the model the server reports for the latest reply, read from the turn's `metadata.model`. It showed the fixed label `gpt-4o-mini` from `shared/agent.ts`, so the page named the wrong model whenever `LLM_MODEL` picked another one. Before the first reply of a conversation the label is left out. (#164)
