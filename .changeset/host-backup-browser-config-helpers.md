---
'loopzero-host': minor
---

`loopzero-host/backup` exports the path checks its own `backup` and `restore` run: `realOrResolved` gives the real path of a directory that may not exist yet, `assertDisjoint` refuses directories that are equal or nested, and `isEmptyOrAbsent` tells whether a target can be written into. `loopzero-host/browser` exports `resolvePlaywrightMcpCli`, the `@playwright/mcp` CLI that `browserMcpServer` runs. `loopzero-host/instance-config` exports `assertInstanceConfigWritable`, which refuses a value the configuration file cannot hold before anything is written, and the error that check or `write` throws now names the key in `variable`.
