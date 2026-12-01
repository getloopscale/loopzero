---
'loopzero-agents': minor
---

`loopzero-agents/templates` reads an agent template, a directory with an `AGENT.md` manifest carrying instructions, files, skills, plugins, MCP servers and automations. `loadAgentTemplate()` checks every file it names and throws `AgentTemplateError` naming the file and the field. `materializeAgentTemplate()` writes a new, ordinary agent workspace from it; bundled plugins are installed only when the caller accepts them, and MCP server credentials must be `${VAR}` references.
