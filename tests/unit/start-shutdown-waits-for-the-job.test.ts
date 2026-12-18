import type { Server } from 'node:http'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { installGracefulShutdown } from '../../packages/loopzero/src/cli/commands/start/graceful-shutdown'

// After the wait, shutdown evicts agents, drains storage and flushes telemetry. The real ones touch
// the disk, and on a loaded machine that outlasts the event loop turns the test gives each fake
// second, so the clock ran out before the exit. This test measures the wait, so those steps do
// nothing here. The SDK is mocked at the copy `packages/loopzero` resolves: pnpm gives the root
// another copy of `loopzero-sdk` (other peers), and a mock or preload of that one never reaches the
// shutdown's own import.
vi.mock('../../packages/loopzero/node_modules/loopzero-sdk', () => ({
  Agent: { registry: { evictAll: async () => {} } },
}))
vi.mock('../../packages/loopzero/src/server/storage/storage-manager', () => ({
  getStorageManager: () => ({ dispose: async () => {} }),
}))
vi.mock('../../packages/loopzero/src/server/observability-bootstrap', () => ({
  getObservabilityAdapter: () => undefined,
}))

// getloopscale/loopzero#1292: how long SIGTERM waits for the job in progress is the app's to say.
describe('loopzero start on SIGTERM, with a job in progress', () => {
  let exit: ReturnType<typeof vi.spyOn>
  const server = { close: (done: () => void) => done() } as unknown as Server

  beforeEach(() => {
    // Only the clock is fake: shutdown's dynamic imports need the real event loop to settle.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
  })
  afterEach(() => {
    process.removeAllListeners('SIGTERM')
    process.removeAllListeners('SIGINT')
    exit.mockRestore()
    vi.useRealTimers()
  })

  /** A background stop that resolves once the job, which runs for `ms`, has finished. */
  const jobRunningFor = (ms: number) => {
    const state = { finished: false }
    const stop = () =>
      new Promise<void>((resolve) =>
        setTimeout(() => {
          state.finished = true
          resolve()
        }, ms),
      )
    return { state, stop }
  }

  /** Whether the job had finished at the moment the process exited. */
  const finishedAtExit = async (job: { state: { finished: boolean } }) => {
    const seen: boolean[] = []
    exit.mockImplementation((() => {
      seen.push(job.state.finished)
    }) as never)
    process.emit('SIGTERM', 'SIGTERM')
    // A second of the clock per turn, then a real turn of the event loop for the imports.
    for (let second = 0; second < 120 && seen.length === 0; second++) {
      await vi.advanceTimersByTimeAsync(1_000)
      for (let turn = 0; turn < 20 && seen.length === 0; turn++) {
        await new Promise((resolve) => setImmediate(resolve))
      }
    }
    expect(seen).not.toHaveLength(0)
    return seen[0]
  }

  it('waits for the job as long as the app allows, then exits', async () => {
    const job = jobRunningFor(60_000)
    installGracefulShutdown(server, job.stop, { backgroundStopTimeoutMs: 90_000 })

    expect(await finishedAtExit(job)).toBe(true)
  })

  it('moves on after 20 seconds when the app says nothing, as before', async () => {
    const job = jobRunningFor(60_000)
    installGracefulShutdown(server, job.stop)

    expect(await finishedAtExit(job)).toBe(false)
  })
})
