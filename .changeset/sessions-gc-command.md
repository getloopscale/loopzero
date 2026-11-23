---
'@getloopscale/loopzero-agents': minor
'loopzero': patch
---

`@getloopscale/loopzero-agents/commands` exports `sessionsGcCommand`, `parseSessionsGcArgs`, `formatGcPlan` and `formatGcJson`: the `sessions gc` command with a dry-run default, `--apply`, age and keep bounds, and a JSON or human report. `loopzero agent sessions gc` now uses it.
