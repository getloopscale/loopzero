---
"loopzero-agents": patch
---

`AuthProvider.ensureFresh` no longer hangs when it renews an OAuth credential on `loopzero-sdk` 0.13.0 or later. It took the file lock next to `auth.json` and then called `ensureFreshCredential`, which takes the same lock since that release, so the refresh waited on itself until the lock gave up. The lock is the SDK's alone now, and a renewal that only `refreshBeforeMs` makes due still happens.
