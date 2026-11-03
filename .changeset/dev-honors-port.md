---
'loopzero': patch
---

`loopzero dev` reads `PORT`, with the same precedence `loopzero start` has: `--port`, then `PORT`, then `port` in `loopzero.config.ts`. It listened on `config.port` whatever `PORT` said, so a script or container that set `PORT` for both commands got it from only one of them. Both commands now resolve the port through one function (#1134).
