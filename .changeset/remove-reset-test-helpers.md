---
'loopzero': minor
---

Breaking: remove the test-only reset helpers from every published entry. They stay in their source modules for this repository's tests.

- `loopzero/server`: `_resetMiddlewareCacheForTests`, `_resetUninvocableWarningsForTests`, `_resetRouteScanCacheForTests`, `_resetKeyCacheForTests`, `_resetWarnOnceForTests`, `_resetCacheEngine`, `_resetEnvCache`
- `loopzero/server/auth`: `_resetKeyCacheForTests`
- `loopzero/server/http`: `_resetMiddlewareCacheForTests`, `_resetUninvocableWarningsForTests`
- `loopzero/server/observability`: `_resetWarnOnceForTests`
- `loopzero/server/scan`: `_resetRouteScanCacheForTests`
