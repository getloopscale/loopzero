---
'loopzero-agents': minor
---

`ScheduledJob` has an optional `agent` field, a `RunPort` receives the job that fired, and `agentTemplateJobs()` in `loopzero-agents/templates` turns a template workspace's automations into jobs for that agent, together with its MCP servers and accepted plugins. An automation whose MCP variable is unset, or whose accepted plugin is missing, comes back disabled with the reason.
