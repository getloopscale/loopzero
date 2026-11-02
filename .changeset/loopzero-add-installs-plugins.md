---
"loopzero": patch
---

`loopzero add` installs the first-party plugins, by scoped name (`loopzero add @getloopscale/loopzero-plugin-db-drizzle`) or short name (`loopzero add plugin-db-drizzle`): canvas, copilot, db-drizzle, email, forms, payments, realtime and voice. The help text and the Plugins page documented `loopzero add @getloopscale/loopzero-plugin-payments`, but the whitelist held only the five bundled build targets and the name check refused every scoped name. Other scopes are still refused. (#1076)
