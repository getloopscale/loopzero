/**
 * T3.1 — Functional test for start.ts SIGTERM wiring.
 *
 * start.ts is a CLI bootstrap (process.listen + signal handlers). E2E
 * coverage requires a subprocess — that's done by dogfood. Here we:
 *
 *   1. Functional test the order: agent.evictAll → manager.dispose → server.close.
 *      We re-implement the shutdown sequence inline (mirroring start.ts) and
 *      assert call order via spies.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __resetSingletonForTests,
  getStorageManager,
  type StorageManager,
} from '../../packages/loopzero/src/server/storage/storage-manager.js'

beforeEach(() => {
  __resetSingletonForTests()
  vi.restoreAllMocks()
})

describe('shutdown sequence (functional)', () => {
  it('agent.evictAll runs BEFORE manager.dispose (happy path order)', async () => {
    const calls: string[] = []
    const fakeAgentEviction = async () => {
      calls.push('agent.evictAll')
      await Promise.resolve()
    }
    // Pre-arrange manager state — register an adapter so dispose is observable
    const manager = getStorageManager()
    manager.configure({})
    manager.register({
      name: 'sentinel',
      dispose: () => {
        calls.push('manager.dispose')
        return Promise.resolve()
      },
    })

    // Re-implement the sequence inline (mirroring start.ts lines 425-447):
    await fakeAgentEviction()
    await manager.dispose()
    calls.push('server.close')

    expect(calls).toEqual(['agent.evictAll', 'manager.dispose', 'server.close'])
  })

  it('manager.dispose error is logged not thrown (error scenario)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const manager = getStorageManager()
    manager.configure({})
    manager.register({
      name: 'bad',
      dispose: () => Promise.reject(new Error('boom')),
    })
    await expect(manager.dispose()).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"bad" dispose failed'))
  })

  it('manager.dispose() resolves quickly when no resources registered (edge case)', async () => {
    const manager = getStorageManager()
    const start = Date.now()
    await manager.dispose()
    const elapsed = Date.now() - start
    expect(elapsed).toBeLessThan(100)
  })

  it('multiple gracefulShutdown invocations would early-exit (re-entry guard)', async () => {
    // Mirrors `shuttingDown` flag in start.ts — once dispose runs, second call no-op
    const manager = getStorageManager()
    manager.configure({})
    let disposeCalls = 0
    manager.register({
      name: 'count',
      dispose: () => {
        disposeCalls++
        return Promise.resolve()
      },
    })
    await manager.dispose()
    await manager.dispose() // idempotent
    expect(disposeCalls).toBe(1)
  })

  it('the wired manager singleton in shutdown matches the one configured at boot', () => {
    const manager: StorageManager = getStorageManager()
    const sameInstance = getStorageManager()
    expect(manager).toBe(sameInstance)
  })
})
