import { describe, it, expect, vi } from 'vitest'
import { stableQueryKey } from '../../packages/loopzero-react-query/src/index.js'
import {
  buildUseLoopZeroQueryInternals,
  type FetcherFn,
} from '../../packages/loopzero-react-query/src/use-loopzero-query.js'

describe('useLoopZeroQuery internals (T4.1)', () => {
  it('exposes the queryKey via stableQueryKey', () => {
    const fetcher: FetcherFn = async () => ({ ok: true })
    const internals = buildUseLoopZeroQueryInternals('/api/users', { query: { search: 'a' } }, fetcher)
    expect(internals.queryKey).toEqual(stableQueryKey('/api/users', { query: { search: 'a' } }))
  })

  it('queryFn invokes the supplied fetcher with path + options', async () => {
    let receivedPath = ''
    let receivedOpts: unknown = null
    const fetcher: FetcherFn = async (path, opts) => {
      receivedPath = path
      receivedOpts = opts
      return { ok: true }
    }
    const internals = buildUseLoopZeroQueryInternals('/api/x', { query: { z: 1 } }, fetcher)
    const result = await internals.queryFn()
    expect(receivedPath).toBe('/api/x')
    expect(receivedOpts).toEqual({ query: { z: 1 } })
    expect(result).toEqual({ ok: true })
  })

  it('produces stable keys for re-renders with same logical query (EC-10)', () => {
    const fetcher: FetcherFn = async () => null
    const a = buildUseLoopZeroQueryInternals('/api/x', { query: { a: 1, b: 2 } }, fetcher)
    const b = buildUseLoopZeroQueryInternals('/api/x', { query: { b: 2, a: 1 } }, fetcher)
    expect(a.queryKey).toEqual(b.queryKey)
  })

  it('propagates fetcher errors', async () => {
    const fetcher: FetcherFn = async () => {
      throw new Error('boom')
    }
    const internals = buildUseLoopZeroQueryInternals('/api/x', {}, fetcher)
    await expect(internals.queryFn()).rejects.toThrow('boom')
  })

  it('handles options-less calls (no query/body)', () => {
    const fetcher: FetcherFn = async () => null
    const internals = buildUseLoopZeroQueryInternals('/api/me', {}, fetcher)
    expect(internals.queryKey[0]).toBe('/api/me')
  })
})
