---
'create-loopzero': patch
---

A new project names the model the agent reports for the latest reply, read from the turn's `metadata.model`, on every surface: the chat page, the terminal banner and footer (`--surface tui`) and the desktop streaming indicator (`--surface desktop`). They showed the fixed label `gpt-4o-mini` from `shared/agent.ts`, so they named the wrong model whenever `LLM_MODEL` picked another one. Before the first reply the label is left out. `AGENT.model` is gone from `shared/agent.ts`; `shared/model-label.ts` reads the reported model. (#164)
