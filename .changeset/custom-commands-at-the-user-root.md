---
"loopzero-agents": minor
---

`loadCustomCommands` takes `userDir`, the root of the user level (`userRoot()` from `loopzero-sdk/persistence`: `LOOPZERO_HOME` when set, `~/.loopzero` otherwise), and reads the user's commands from its `commands/`. Without it, the user's commands still come from `<homeDir>/.loopzero/commands/`. With `userDir`, a profile that sets `LOOPZERO_HOME` gets its own commands, from the same root `loopzero-sdk` 0.16 reads the user's `LOOPZERO.md`, `rules/` and `agents/` from. (#157)
