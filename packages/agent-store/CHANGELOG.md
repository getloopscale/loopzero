# loopzero-agent-store

## 0.1.0

### Minor Changes

- cc5bae8: New package: agents whose instructions, model and tools are edited while the app runs (#128). Every change is a version, the next run gets the active one, and activating an earlier version is the rollback. Versions are kept in memory or in PostgreSQL.
