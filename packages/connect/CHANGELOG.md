# loopzero-connect

## 0.2.0

### Minor Changes

- 363cb5d: An app on one server keeps this in a file, with no database to run: `createSqliteAgentStorage`, `createSqliteBoardStore`, `createSqliteConnectionStore` and `createSqliteTeamStore`, each from the `/sqlite` entry of its package and on Node's own `node:sqlite`.

## 0.1.0

### Minor Changes

- 451fede: New package: each user connects their own accounts with OAuth or through Composio, and the agent's MCP tools run with the access of the user who is asking (#129). A user who has not connected gets an error that names the provider.
