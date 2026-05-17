---
'loopzero': patch
---

Consolidate `loopzero/react-query` as a subpath of the canonical `loopzero` package.

Previously the React Query bridge lived in two places:
- `loopzero/client` (canonical implementation)
- A separate `packages/loopzero-react-query/` package that was set to publish as `@getloopscale/loopzero-react-query@0.2.0` but never made it to the registry (scope didn't exist).

The split duplicated code and forced consumers to manage an extra npm dependency for what is naturally a subpath of LoopZero. The standalone package has been removed from the monorepo.

**New surface:**

```ts
import {
  stableQueryKey,
  buildUseLoopZeroQueryConfig,
} from 'loopzero/react-query'
```

Aliases `buildUseLoopZeroQueryInternals`, `FetcherFn`, and `UseLoopZeroQueryInternals` are re-exported under the same subpath to preserve the names that pre-release builds of the standalone package exposed.

This is a purely additive change — `loopzero/client` continues to expose the same primitives. No code needs to change for existing users.
