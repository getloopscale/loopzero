---
"loopzero": patch
---

`loopzero build` no longer deletes the agent context in `.loopzero/`. It emptied the whole directory before writing its output there, so the first build of a fresh scaffold removed `LOOPZERO.md`, `rules/` and `personalities/`. The build now keeps `LOOPZERO.md`, `rules/`, `personalities/`, `skills/`, `agents/`, `commands/` and `hooks.json`, plus local agent state such as `memory/`, `LOOPZERO.local.md` and `mcp-tokens.json`. (#1079)
