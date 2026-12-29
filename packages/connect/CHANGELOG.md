# loopzero-connect

## 0.3.0

### Minor Changes

- 41e3f18: `mcpProvider` connects an account at a remote MCP server from its address alone: it finds where the server's accounts sign in and registers the app there. `githubAppForm` and `createGitHubApp` let the person who installs an app create its GitHub App with one click.

### Patch Changes

- 41e3f18: Connecting an account works in an app whose session cookie is `SameSite=Strict`: the browser came back from the provider without the cookie, and the answer was a 401.

## 0.2.0

### Minor Changes

- 363cb5d: An app on one server keeps this in a file, with no database to run: `createSqliteAgentStorage`, `createSqliteBoardStore`, `createSqliteConnectionStore` and `createSqliteTeamStore`, each from the `/sqlite` entry of its package and on Node's own `node:sqlite`.

## 0.1.0

### Minor Changes

- 451fede: New package: each user connects their own accounts with OAuth or through Composio, and the agent's MCP tools run with the access of the user who is asking (#129). A user who has not connected gets an error that names the provider.
