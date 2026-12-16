---
"loopzero": patch
"loopzero-express": patch
"loopzero-fastify": patch
"loopzero-next": patch
---

`createLoopZeroHandler` and its types are imported from `loopzero/server/handler`, and the Express, Fastify and Next.js adapters import it from there. On `loopzero/server/agent` the handler put `tsx` and `esbuild` in the bundle of every app that uses the agent building blocks. `loopzero/server` still exports it.
