---
'loopzero': patch
'@getloopscale/loopzero-agents': patch
---

`hashedSessionScope` from `loopzero/server/http` hashes with Web Crypto and returns a promise, and `createHostedChat` awaits a `sessionScope` that returns one, so `loopzero/server` no longer imports `node:crypto`.
