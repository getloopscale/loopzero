# @getloopscale/loopzero-react-query

React Query adapter primitives for LoopZero. Stable `queryKey` derivation + `useQuery` config builder. Apache-2.0.

## Install

```bash
pnpm add @getloopscale/loopzero-react-query @tanstack/react-query
```

## Use

```typescript
import { useQuery } from '@tanstack/react-query'
import { buildUseLoopZeroQueryConfig } from '@getloopscale/loopzero-react-query'
import { loopZeroFetch } from 'loopzero/client'
import type { GET } from '../../server/routes/users'

function useUsers(search: string) {
  return useQuery(
    buildUseLoopZeroQueryConfig(
      '/api/users',
      { query: { search } },
      (path, opts) => loopZeroFetch<typeof GET>(path, opts as never),
    ),
  )
}
```

The `queryKey` derived from `(path, options)` is **stable** — re-renders with the same logical query/body content do **not** trigger refetches even when the options object is created inline (EC-10 from the LoopZero cross-domain-uplift plan).

```typescript
// Same key — no refetch:
stableQueryKey('/api/users', { query: { a: 1, b: 2 } })
stableQueryKey('/api/users', { query: { b: 2, a: 1 } })
```
