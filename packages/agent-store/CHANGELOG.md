# loopzero-agent-store

## 0.2.0

### Minor Changes

- 2102c4e: A stored version can carry `details`, which the app reads and a run never does, so a name or a picture goes back with the instructions. `store.remove` forgets an agent, and `models: 'any'` lets it name every model. A storage of your own needs the new `deleteAgent`.
- 363cb5d: An app on one server keeps this in a file, with no database to run: `createSqliteAgentStorage`, `createSqliteBoardStore`, `createSqliteConnectionStore` and `createSqliteTeamStore`, each from the `/sqlite` entry of its package and on Node's own `node:sqlite`.

## 0.1.0

### Minor Changes

- cc5bae8: New package: agents whose instructions, model and tools are edited while the app runs (#128). Every change is a version, the next run gets the active one, and activating an earlier version is the rollback. Versions are kept in memory or in PostgreSQL.
