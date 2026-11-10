---
'@getloopscale/loopzero-agents': patch
'loopzero': patch
'create-loopzero': patch
---

The `@getloopscale/loopzero-sdk` floor is now 5.15.3, in `@getloopscale/loopzero-agents`, `loopzero` and the `create-loopzero` template. 5.15.3 bounds the wait for a model response's headers (30 s by default), so a request whose response never starts fails with a retryable `NetworkError` and is retried, instead of holding the turn for up to 300 s.
