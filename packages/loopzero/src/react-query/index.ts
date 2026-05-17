/**
 * `loopzero/react-query` — React Query adapter primitives for LoopZero.
 *
 * Same shape as `loopzero/server`, `loopzero/client`, `loopzero/vite-plugin`:
 * a subpath of the canonical `loopzero` package, not a separate npm package.
 *
 * Use when you want to drive LoopZero-typed routes through `@tanstack/react-query`.
 * The peer dep `@tanstack/react-query` is intentionally NOT a hard import here
 * so this subpath can be loaded in projects that don't have the peer yet.
 *
 * Example:
 *
 *   import { useQuery } from '@tanstack/react-query'
 *   import { buildUseLoopZeroQueryConfig } from 'loopzero/react-query'
 *   import { loopZeroFetch } from 'loopzero/client'
 *   import type { GET } from '../../server/routes/users'
 *
 *   function useUsers(search: string) {
 *     return useQuery(
 *       buildUseLoopZeroQueryConfig(
 *         '/api/users',
 *         { query: { search } },
 *         (path, opts) => loopZeroFetch<typeof GET>(path, opts as never),
 *       ),
 *     )
 *   }
 */

// Canonical implementation lives in `client/react-query-adapter.ts`.
// Re-export so consumers can import from a dedicated subpath.
export {
  stableQueryKey,
  buildUseLoopZeroQueryConfig,
} from '../client/react-query-adapter.js'

export type {
  Fetcher,
  FetchOptionsLike,
  QueryKey,
  UseLoopZeroQueryConfig,
} from '../client/react-query-adapter.js'

// Aliases — preserve the names the (never-published) standalone package used,
// so anyone who tried the pre-release surface can keep their imports.
export {
  buildUseLoopZeroQueryConfig as buildUseLoopZeroQueryInternals,
} from '../client/react-query-adapter.js'

export type {
  Fetcher as FetcherFn,
  UseLoopZeroQueryConfig as UseLoopZeroQueryInternals,
} from '../client/react-query-adapter.js'
