---
'loopzero-agent-store': minor
'loopzero-board': minor
'loopzero-connect': minor
'loopzero-team': minor
---

An app on one server keeps this in a file, with no database to run: `createSqliteAgentStorage`, `createSqliteBoardStore`, `createSqliteConnectionStore` and `createSqliteTeamStore`, each from the `/sqlite` entry of its package and on Node's own `node:sqlite`.
