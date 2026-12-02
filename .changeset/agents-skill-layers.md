---
'loopzero-agents': minor
---

New subpath `loopzero-agents/skills`. `createSkillLayers` reads skill roots in precedence order (the first root to hold a name wins), optionally followed by the project roots and plugin skill folders the SDK's `resolveSkillRoots` reports. It returns `settings`, a `resolve()` to hand the SDK as a function-valued `skills` so a skill installed mid-session is offered on the next turn, `readable()`, and `skillRead()`, a `skill_read` that serves only what the model is offered. A folder skill wins over an inline skill of the same name. `createLegacySkillBinaries` keeps the binary gate for skills that name their binaries under the old `requires:` key or under another harness's `metadata`, and reports each old key once per file through `onWarning`. A skill whose file cannot be read is withheld and reported with a `SkillFileReadError`, where before it was offered without its gate. The body of such a skill now comes from the SDK's `loadSkillInstructions`, so a CRLF file yields LF line endings. `discoverSkillsInOrder` and `isSkillDisclosed` are exported too.

Changed: `skillsRead: 'advertised'` now checks binaries only with the SDK's `binaryOnPath`. The local PATH lookup it fell back to, for an SDK too old to export it, is gone; every `loopzero-sdk` in the supported range exports it.
