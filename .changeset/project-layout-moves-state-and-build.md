---
"loopzero": minor
"create-loopzero": minor
---

A project's `.loopzero/` now holds only what you write: `LOOPZERO.md`, `rules/`, `personalities/`, `skills/`, `agents/`, `commands/`, `hooks.json` and `config.json`. `config.local.json` and `LOOPZERO.local.md` stay personal.

`loopzero build`, `loopzero types` and `loopzero check` write the build output and the generated declarations to `node_modules/.loopzero/`, the default `distDir`, with a `package.json` there that makes the generated files ES modules. `loopzero start` and the services manifest still read a build left in `.loopzero/` and print one warning that names `loopzero migrate layout`. Agent session transcripts move from `.data/agent-sessions/` to the state root: `LOOPZERO_STATE_DIR` when set, else `~/.loopzero/projects/<encoded project path>/`.

`loopzero.config.ts` takes `state.dir` and `auth.dir`, which set `LOOPZERO_STATE_DIR` and `LOOPZERO_AUTH_HOME` for the process. A value already in the environment wins over the config.

New commands:

- `loopzero migrate layout` prints every move from the old layout to the new one, and `--apply` performs them. It moves the runtime state, deletes only the build files the framework generated, and updates the old template's `.gitignore` lines. With a `loopzero-sdk` older than 0.15.0, which still reads its registry, memory, credential pool, personality and MCP tokens from `.loopzero/`, those stay there and stay ignored; run the command again after upgrading the SDK. It never overwrites a file: a conflict is reported, the other moves still happen, and the command exits 1. A second run says there is nothing to migrate.
- `loopzero auth login openai` signs in with the device flow. `loopzero auth status` prints the provider and the expiry, never a token, and `loopzero auth logout` removes the stored credential.

New `create-loopzero` projects start in this layout: `tsconfig.json` includes `node_modules/.loopzero/**/*.d.ts`, and `.gitignore` lists only `.loopzero/*.local.*` for `.loopzero/`.
