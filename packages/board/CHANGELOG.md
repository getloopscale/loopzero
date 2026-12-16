# loopzero-board

## 0.1.0

### Minor Changes

- f10e6ed: New package: a board where agents work on cards, phase by phase (#130). A phase has an agent with instructions, a goal and tools, and a card goes only where its phase allows. Cards enter by hand or from a webhook such as GitHub's, once for each issue, and are kept in memory or in PostgreSQL.
