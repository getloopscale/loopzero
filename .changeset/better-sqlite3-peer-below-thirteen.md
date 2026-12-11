---
"loopzero-agents": minor
---

The optional `better-sqlite3` peer range is `>=11 <13`, down from `>=11` (getloopscale/loopzero-sdk#17). better-sqlite3 13 ships binaries that need N-API 10, and Node 22.12, the lowest Node this package supports, has N-API 9: opening a database there crashed the process with no error. Stay on better-sqlite3 12 until the Node floor rises.
