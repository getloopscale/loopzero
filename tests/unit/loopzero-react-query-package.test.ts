import { describe, it, expect } from 'vitest'
import {
  stableQueryKey,
  buildUseLoopZeroQueryConfig,
  buildUseLoopZeroQueryInternals,
  type Fetcher,
  type FetcherFn,
  type UseLoopZeroQueryConfig,
  type UseLoopZeroQueryInternals,
} from '../../packages/loopzero/src/client/react-query.js'

/**
 * `loopzero/react-query` subpath — public surface.
 *
 * This used to be a separate npm package (`@getloopscale/loopzero-react-query`) but was
 * consolidated into a subpath of `loopzero` for consistency with
 * `loopzero/server`, `loopzero/client`, etc. The aliases
 * `buildUseLoopZeroQueryInternals` / `FetcherFn` / `UseLoopZeroQueryInternals`
 * preserve the names that the never-published standalone package
 * exposed during development.
 */

describe('loopzero/react-query subpath — canonical exports', () => {
  it('exposes stableQueryKey', () => {
    const k1 = stableQueryKey('/api/users', { query: { a: 1, b: 2 } })
    const k2 = stableQueryKey('/api/users', { query: { b: 2, a: 1 } })
    expect(k1).toEqual(k2)
  })

  it('exposes buildUseLoopZeroQueryConfig with the expected shape', () => {
    const cfg: UseLoopZeroQueryConfig<{ ok: boolean }> = buildUseLoopZeroQueryConfig(
      '/api/users',
      { query: { a: 1 } },
      async () => ({ ok: true }),
    )
    expect(Array.isArray(cfg.queryKey)).toBe(true)
    expect(typeof cfg.queryFn).toBe('function')
  })

  it('queryFn invokes the supplied fetcher', async () => {
    let calledWith: { path: string; opts: unknown } | null = null
    const fetcher: Fetcher<{ data: string }> = async (path, opts) => {
      calledWith = { path, opts }
      return { data: 'ok' }
    }
    const cfg = buildUseLoopZeroQueryConfig('/api/x', { query: { z: 1 } }, fetcher)
    const result = await cfg.queryFn()
    expect(calledWith!.path).toBe('/api/x')
    expect(calledWith!.opts).toEqual({ query: { z: 1 } })
    expect(result).toEqual({ data: 'ok' })
  })
})

describe('loopzero/react-query subpath — back-compat aliases', () => {
  it('buildUseLoopZeroQueryInternals is the same function as buildUseLoopZeroQueryConfig', () => {
    expect(buildUseLoopZeroQueryInternals).toBe(buildUseLoopZeroQueryConfig)
  })

  it('FetcherFn alias works structurally', () => {
    const fn: FetcherFn<string> = async (path, _opts) => `done:${path}`
    expect(typeof fn).toBe('function')
  })

  it('UseLoopZeroQueryInternals alias works structurally', () => {
    const cfg: UseLoopZeroQueryInternals<number> = {
      queryKey: ['/x'],
      queryFn: async () => 42,
    }
    expect(cfg.queryKey).toEqual(['/x'])
  })
})
