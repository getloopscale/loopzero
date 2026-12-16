# loopzero-express

## 0.1.1

### Patch Changes

- 94a7ab1: `createLoopZeroHandler` and its types are imported from `loopzero/server/handler`, and the Express, Fastify and Next.js adapters import it from there. On `loopzero/server/agent` the handler put `tsx` and `esbuild` in the bundle of every app that uses the agent building blocks. `loopzero/server` still exports it.

## 0.1.0

### Minor Changes

- e5472f8: New package: the LoopZero agents of an app as an Express middleware (#126), over the same routes, CSRF check and policies as `loopzero start`.
