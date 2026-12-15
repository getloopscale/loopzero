---
"loopzero-agent-store": minor
---

New package: agents whose instructions, model and tools are edited while the app runs (#128). Every change is a version, the next run gets the active one, and activating an earlier version is the rollback. Versions are kept in memory or in PostgreSQL.
