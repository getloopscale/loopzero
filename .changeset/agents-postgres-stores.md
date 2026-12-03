---
'loopzero-agents': minor
---

New subpath `loopzero-agents/postgres` with PostgreSQL backends behind the existing interfaces: `createPostgresJobStore` for scheduled jobs, `createPostgresApprovalLedger` for the approval gate's decision receipts and `createPostgresUsageStorage` for usage records. Each store keeps its own migration track in `<table>_migrations` and applies it in one transaction under an advisory lock, refusing a newer or edited schema with `PostgresSchemaTooNewError` or `PostgresSchemaDriftError`. `openPostgresPool(connectionString)` loads `pg`, now an optional peer dependency, on the first query. `createPostgresJobStore` now needs a pool with `connect` (a `pg` `Pool` has it) and accepts table names of at most 52 characters; `SqlPool` is deprecated in favour of `PostgresPool`.
