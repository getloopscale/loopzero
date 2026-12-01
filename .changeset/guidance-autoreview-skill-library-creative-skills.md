---
'loopzero-agents': minor
---

Four additions for agent hosts:

- `loopzero-agents/config`: `loadAgentGuidance` reads shared instruction files from one directory and adds them before or after the system prompt of the agents you list by id, without editing their own persona files.
- `loopzero-agents/tools`: `createAutoReviewTool` adds `autoreview`, which captures local changes, a branch or one commit through the session sandbox and has a separate reviewer model, given no tools, report findings by priority.
- `loopzero-agents/tools`: `createSkillLibrary` and `createSkillLibraryTool` give each person their own skill library with revisions, and add the `skill_library` tool (list, read, create, update, remove, rollback).
- The package now ships a `skills/` folder with `create-blobster`, `create-template` and `creative-project`; `creativeSkillsDir()` returns its path. `renderBlobsterSvg` turns a Blobster design into an SVG and gives the same bytes for the same design.
