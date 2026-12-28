/**
 * A tab opened before a deploy asks for a page chunk the new build no longer has. The page loader
 * tells that case from every other failed import by comparing the entry script the server sends now
 * with the ones this document loaded.
 */
import { describe, expect, it, vi } from 'vitest'

import {
  createPageLoader,
  type PageHost,
} from '../../packages/loopzero/src/router/stale-build-recovery.js'

const OLD = '/assets/index-old.js'
const NEW = '/assets/index-new.js'
const missingChunk = new TypeError('Failed to fetch dynamically imported module')

/** A browser whose clock only moves when the loader waits. */
function fakeHost(served: (string[] | 'unavailable')[]) {
  let clock = 0
  let reloadedFor: string | null = null
  const host = {
    loadedScripts: () => [OLD],
    servedScripts: vi.fn(() => {
      const next = served.length > 1 ? served.shift() : served[0]
      return Promise.resolve(next === 'unavailable' || next === undefined ? undefined : next)
    }),
    reload: vi.fn(),
    lastReload: () => reloadedFor,
    rememberReload: (build: string) => {
      reloadedFor = build
      return true
    },
    now: () => clock,
    wait: (ms: number) => {
      clock += ms
      return Promise.resolve()
    },
  } satisfies PageHost
  return host
}

/** Whether the promise is still pending after every microtask queued so far has run. */
async function isPending(promise: Promise<unknown>): Promise<boolean> {
  const pending = Symbol('pending')
  const later = new Promise((resolve) => setTimeout(() => resolve(pending), 20))
  return (await Promise.race([promise.catch(() => 'failed'), later])) === pending
}

describe('loading a page whose chunk is gone', () => {
  it('returns the page and asks the server nothing when the import works', async () => {
    const host = fakeHost([[NEW]])
    const page = { default: 'page' }

    expect(await createPageLoader(host)(() => Promise.resolve(page))).toBe(page)
    expect(host.servedScripts).not.toHaveBeenCalled()
  })

  it('reloads once when the server has a new build, and shows no error meanwhile', async () => {
    const host = fakeHost([[NEW]])
    const loadPage = createPageLoader(host)

    const first = loadPage(() => Promise.reject(missingChunk))
    const second = loadPage(() => Promise.reject(missingChunk))

    expect(await isPending(first)).toBe(true)
    expect(await isPending(second)).toBe(true)
    expect(host.reload).toHaveBeenCalledTimes(1)
  })

  it('fails with the original error, without a reload, when the build is the same', async () => {
    const host = fakeHost([[OLD]])

    await expect(createPageLoader(host)(() => Promise.reject(missingChunk))).rejects.toBe(
      missingChunk,
    )
    expect(host.reload).not.toHaveBeenCalled()
  })

  it('imports again when the build is the same, since the server may only have been restarting', async () => {
    const host = fakeHost(['unavailable', [OLD]])
    const page = { default: 'page' }
    const load = vi.fn().mockRejectedValueOnce(missingChunk).mockResolvedValue(page)

    expect(await createPageLoader(host)(load)).toBe(page)
    expect(host.reload).not.toHaveBeenCalled()
  })

  it('waits for a restarting server, then reloads onto the new build', async () => {
    const host = fakeHost(['unavailable', 'unavailable', [NEW]])

    expect(await isPending(createPageLoader(host)(() => Promise.reject(missingChunk)))).toBe(true)
    expect(host.reload).toHaveBeenCalledTimes(1)
  })

  it('gives up on a server that stays down for 15 seconds', async () => {
    const host = fakeHost(['unavailable'])

    await expect(createPageLoader(host)(() => Promise.reject(missingChunk))).rejects.toBe(
      missingChunk,
    )
    expect(host.now()).toBeGreaterThanOrEqual(15_000)
    expect(host.now()).toBeLessThan(17_000)
    expect(host.reload).not.toHaveBeenCalled()
  })

  it('does not reload twice for one build, so a stale cache cannot loop', async () => {
    const host = fakeHost([[NEW]])
    host.rememberReload(NEW)

    await expect(createPageLoader(host)(() => Promise.reject(missingChunk))).rejects.toBe(
      missingChunk,
    )
    expect(host.reload).not.toHaveBeenCalled()
  })

  it('does not reload when the browser cannot remember that it did', async () => {
    const host = { ...fakeHost([[NEW]]), rememberReload: () => false }

    await expect(createPageLoader(host)(() => Promise.reject(missingChunk))).rejects.toBe(
      missingChunk,
    )
    expect(host.reload).not.toHaveBeenCalled()
  })
})
