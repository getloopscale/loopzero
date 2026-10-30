---
"create-loopzero": patch
---

The scaffolded `loopzero-config` skill shows the `storage` format the schema accepts (`servers`, `databases` and `redis` records with `host`, `user` and `password` fields) and how route code gets a pool with `getStorageManager().usePostgres(...)`. It taught `storage: { postgres: [{ url }], redis: [{ url }] }` and the `DATABASE_URL`/`REDIS_URL` variables, none of which loopzero reads. The `loopzero-database` skill says up front that its examples are SQLite, adds a PostgreSQL section (schema, connection through the storage manager, awaited queries), follows `serverDir`, and lists `loopzero db generate`, `migrate`, `push` and `seed`. (#1023)
