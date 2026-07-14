---
"@getloopscale/loopzero-agents": minor
"loopzero": minor
---

Opt into `.loopzero/` file-based config with `.settingSources([...])`.

A code-created agent can now discover its skills, subagents, hooks, MCP servers, context, and cron jobs from files under `.loopzero/` — config-as-git. Add `.settingSources(['project'])` to the `agent()` builder and the framework wires the SDK's `local.settingSources` + the app-root `cwd`, so the SDK discovers `<cwd>/.loopzero/` (and `~/.loopzero/` with `'user'`).

```ts
export default agent()
  .model('openai/gpt-4o-mini')
  .system(BASE_INSTRUCTIONS)
  .settingSources(['project']) // ← discover .loopzero/ from the app root
  .build()
```

- `.settingSources([...])` is an Axis-A "SWAP" value (per the `agent-dynamic-config` blueprint): an explicit, non-empty list wins; `[]` is treated as unset; an agent that declares inline `.skills()` still falls back to `['project']` (back-compat). Discovery is now **decoupled from inline skills** — an agent can use `.loopzero/hooks.json` / `mcp.json` / subagents / context with no inline skill.
- The app-root `cwd` is the **framework-resolved project root** threaded through `mountAgent`, NOT `process.cwd()` (which is not guaranteed to be the app root) — so discovery reliably points at `<app>/.loopzero/`.
- The SDK owns discovery + execution (skill loading, hook shell execution, MCP launch); loopzero only wires `local.settingSources` + `cwd` (G2 / ADR-0040 — no runtime reimplementation).
- **Security:** enabling `'project'` enables shell-executing hooks from `.loopzero/hooks.json`. This is opt-in because `.loopzero/` is your own repo (informed consent).

Verified end-to-end in a real browser: a showcase agent with `.settingSources(['project'])` discovered a `.loopzero/skills/` skill and listed it alongside its inline skill.
