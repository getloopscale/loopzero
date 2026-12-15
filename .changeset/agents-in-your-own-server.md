---
"loopzero": minor
---

`createLoopZeroHandler` in `loopzero/server/agent` serves the agents of a directory from a server that already exists (#126): one function from a Web `Request` to a `Response`, with the routes, the CSRF check, the policies and the streaming of `loopzero start`, under a prefix of your choice. `serveNode` does it over `node:http`.
