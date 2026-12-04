---
'loopzero-host': minor
---

`loopzero-host/operator-console` adds `openExtensionSwitches`, a file of the skills, plugins and MCP servers an operator turned off, and three admin RPC methods named as OpenClaw names them: `skills.update` (`{ skillKey, enabled }`), `plugins.setEnabled` (`{ pluginId, enabled }`) and `mcp.servers.setEnabled` (`{ server, enabled }`). They switch only a name the app's `extensions` source lists and answer `NOT_FOUND` for any other. With switches given, `extensions.list` reports `enabled` on every entry.
