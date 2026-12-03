---
'loopzero-host': minor
---

`loopzero-host/backup` exports the path checks its own `backup` and `restore` run: `realOrResolved` gives the real path of a directory that may not exist yet, `assertDisjoint` refuses directories that are equal or nested, and `isEmptyOrAbsent` tells whether a target can be written into. `restore` takes `legacyRoots`, which names the roots of a backup whose manifest records none, so an app restores a backup it wrote before it used this package without copying or editing it. `loopzero-host/browser` exports `resolvePlaywrightMcpCli`, the `@playwright/mcp` CLI that `browserMcpServer` runs. `loopzero-host/instance-config` exports `assertInstanceConfigWritable`, which refuses a value the configuration file cannot hold before anything is written. The error that check or `write` throws names the key in `variable`, and its message says which character it refused: a double quote, a backslash or a line break.
