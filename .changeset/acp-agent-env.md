---
'loopzero': minor
---

`loopzero/server/agent` exports `acpAgentEnv`, an environment to pass as `createACPTool({ env })`. It holds the SDK sandbox allowlist plus `LOGNAME`, `TZ`, `LC_MESSAGES` and the XDG base directories, each copied only when set, and a `PATH` cut to its absolute entries. The model key, channel tokens and every other host variable stay out of what the agent and its children inherit.
