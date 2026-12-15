---
'loopzero-agents': minor
---

`forkBeforeUserTurn` and `listUserTurns` take `{ store }` in place of `{ cwd, root }` and work on sessions kept in a `SessionStore`, such as `PostgresSessionStore`. The store copies the records before the chosen turn, refuses a destination that already has records, and the result reports how many it copied. The store needs `forkRecords`, which the SDK's own stores have. (getloopscale/loopzero-sdk#35)
