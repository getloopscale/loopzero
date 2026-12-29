# loopzero-board

## 0.4.0

### Minor Changes

- 8d69c24: The `options` of a phase's runner can be a function, asked each time the work starts, so the judge model or a limit can change while the app runs.
- fe719e8: A phase can do its work in code with a `handler`, where no model or judge is needed.

## 0.3.0

### Minor Changes

- baa0c29: `engine.resume()` goes on with the cards a stopped process left queued or half done, for an app without a job queue. A card can carry `details` of the app, such as who works on it.

## 0.2.0

### Minor Changes

- 363cb5d: An app on one server keeps this in a file, with no database to run: `createSqliteAgentStorage`, `createSqliteBoardStore`, `createSqliteConnectionStore` and `createSqliteTeamStore`, each from the `/sqlite` entry of its package and on Node's own `node:sqlite`.

## 0.1.0

### Minor Changes

- f10e6ed: New package: a board where agents work on cards, phase by phase (#130). A phase has an agent with instructions, a goal and tools, and a card goes only where its phase allows. Cards enter by hand or from a webhook such as GitHub's, once for each issue, and are kept in memory or in PostgreSQL.
