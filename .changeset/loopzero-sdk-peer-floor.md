---
'loopzero': patch
---

`loopzero` now requires `@getloopscale/loopzero-sdk@^4.52.1` as a peer (was `^4.49.0`).

The old floor was already unreachable: `@getloopscale/loopzero-agents` depends on `^4.52.1` and `loopzero` depends
on `agents`, so no real install tree ever resolved 4.49.x. The manifest advertised a combination
nobody tested — the exact divergence the peer-range suite exists to catch.
