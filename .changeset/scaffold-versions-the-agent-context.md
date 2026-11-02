---
"create-loopzero": patch
---

The scaffold's `.gitignore` versions the agent context in `.loopzero/` (`LOOPZERO.md`, `rules/`, `personalities/`, `skills/`, `agents/`, `commands/`, `hooks.json`) and ignores everything else there: build output, agent memory, local overrides and MCP tokens. It ignored all of `.loopzero/`, so the files the scaffold writes and the docs tell you to edit never reached git. (#1075)
