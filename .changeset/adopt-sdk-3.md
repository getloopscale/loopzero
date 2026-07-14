---
"@getloopscale/loopzero-agents": minor
"loopzero": minor
"create-loopzero": patch
---

Adopt `@getloopscale/loopzero-sdk@3.x` (SE36 uniform `X.create()` API).

SDK v3.0 removed the standalone factory functions in favor of static `X.create()` namespace methods. The `@getloopscale/loopzero-agents` bridge now binds the new names — `Tool.create` (was `defineTool`), `SkillReadTool.create` (was `defineSkillReadTool`), `Retry.create` (was `withRetry`) — and the scaffold's code-defined skill uses `Skill.create` (was `createSkill`). While migrating, the tool-handler wrapper (`withRunContext`) was fixed to forward the **full** tool `ctx` — the SE12 `messages` transcript projection was being dropped, which would have silently broken a tool that reads the turn transcript; the handler types now track the SDK's canonical `CustomTool['handler']` instead of a hand-maintained duplicate.

**Breaking (peer requirement):** `loopzero` and `@getloopscale/loopzero-agents` now require `@getloopscale/loopzero-sdk >= 3.5.0` (and `@getloopscale/loopzero-sdk-tools >= 0.9.1`, the SE36-migrated build). Apps on `@getloopscale/loopzero-sdk@2.x` must upgrade — run `npx @getloopscale/loopzero-codemod-sdk-3-0 --write` to migrate app code that calls the old factories directly.
