import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  createDaemonRunner,
  type DaemonRunner,
  type DaemonTimers,
} from '../../packages/loopzero/src/server/daemon/daemon-runner.js'
import { defineDaemon } from '../../packages/loopzero/src/server/daemon/define-daemon.js'
import {
  createLogger,
  type StructuredLog,
} from '../../packages/loopzero/src/server/observability/logger.js'

/**
 * The supervisor `loopzero start` uses for daemons: each one is started on its own, a failing
 * `start` is retried with a doubling wait capped at 60 s, and `stop()` closes what the daemons opened.
 */
let runner: DaemonRunner | undefined
let lines: StructuredLog[]
const logger = () => createLogger({ output: (entry) => lines.push(entry) })

beforeEach(() => {
  lines = []
  vi.useFakeTimers()
})

afterEach(async () => {
  await runner?.stop()
  runner = undefined
  vi.useRealTimers()
})

describe('createDaemonRunner', () => {
  it('starts every daemon with an open signal and a logger named after it', async () => {
    const seen: { name: string; aborted: boolean }[] = []
    runner = createDaemonRunner(
      ['one', 'two'].map((name) =>
        defineDaemon(name, {
          start: ({ signal, log }) => {
            log.info('up')
            seen.push({ name, aborted: signal.aborted })
          },
        }),
      ),
      { logger: logger() },
    )

    runner.start()
    await vi.advanceTimersByTimeAsync(0)

    expect(seen).toEqual([
      { name: 'one', aborted: false },
      { name: 'two', aborted: false },
    ])
    expect(lines.map((l) => [l.msg, l.daemon])).toEqual([
      ['up', 'one'],
      ['up', 'two'],
    ])
  })

  it('retries a failing start after 1 s, 2 s and 4 s, then stops retrying once it resolves', async () => {
    const attempts: number[] = []
    let failuresLeft = 3
    runner = createDaemonRunner(
      [
        defineDaemon('flaky', {
          start: () => {
            attempts.push(Date.now())
            if (failuresLeft-- > 0) throw new Error('gateway refused')
          },
        }),
      ],
      { logger: logger() },
    )
    const t0 = Date.now()

    runner.start()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(attempts.map((t) => t - t0)).toEqual([0, 1_000, 3_000, 7_000])
    expect(lines.map((l) => l.msg)).toEqual([
      'daemon "flaky" failed to start: gateway refused. Retrying in 1s.',
      'daemon "flaky" failed to start: gateway refused. Retrying in 2s.',
      'daemon "flaky" failed to start: gateway refused. Retrying in 4s.',
    ])
    expect(lines.every((l) => l.level === 'error' && l.daemon === 'flaky')).toBe(true)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(attempts).toHaveLength(4)
  })

  it('caps the wait between attempts at 60 s', async () => {
    runner = createDaemonRunner(
      [
        defineDaemon('down', {
          start: () => Promise.reject(new Error('no network')),
        }),
      ],
      { logger: logger() },
    )

    runner.start()
    await vi.advanceTimersByTimeAsync(300_000)

    const waits = lines.map((l) => l.retryInMs)
    expect(waits.slice(0, 8)).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000])
  })

  it('keeps the other daemons running when one fails', async () => {
    const started: string[] = []
    runner = createDaemonRunner(
      [
        defineDaemon('broken', {
          start: () => {
            throw new Error('bad token')
          },
        }),
        defineDaemon('healthy', {
          start: () => {
            started.push('healthy')
          },
        }),
      ],
      { logger: logger() },
    )

    expect(() => runner?.start()).not.toThrow()
    await vi.advanceTimersByTimeAsync(0)

    expect(started).toEqual(['healthy'])
    expect(lines.map((l) => l.daemon)).toEqual(['broken'])
  })

  it('stop aborts the signal and awaits every stop function', async () => {
    let signal: AbortSignal | undefined
    const stopped: string[] = []
    runner = createDaemonRunner(
      [
        defineDaemon('sync-stop', {
          start: (ctx) => {
            signal = ctx.signal
            return () => {
              stopped.push('sync-stop')
            }
          },
        }),
        defineDaemon('async-stop', {
          start: async () => async () => {
            await new Promise((resolve) => setTimeout(resolve, 500))
            stopped.push('async-stop')
          },
        }),
      ],
      { logger: logger() },
    )
    runner.start()
    await vi.advanceTimersByTimeAsync(0)

    const stopping = runner.stop()
    await vi.advanceTimersByTimeAsync(500)
    await stopping

    expect(signal?.aborted).toBe(true)
    expect(new Set(stopped)).toEqual(new Set(['async-stop', 'sync-stop']))
  })

  it('stops a daemon whose start was still in progress when stop was called', async () => {
    const stopped: string[] = []
    runner = createDaemonRunner(
      [
        defineDaemon('slow', {
          start: async () => {
            await new Promise((resolve) => setTimeout(resolve, 1_000))
            return () => {
              stopped.push('slow')
            }
          },
        }),
      ],
      { logger: logger() },
    )
    runner.start()

    const stopping = runner.stop()
    await vi.advanceTimersByTimeAsync(1_000)
    await stopping

    expect(stopped).toEqual(['slow'])
  })

  it('stop cancels a pending retry', async () => {
    let attempts = 0
    runner = createDaemonRunner(
      [
        defineDaemon('flaky', {
          start: () => {
            attempts++
            throw new Error('down')
          },
        }),
      ],
      { logger: logger() },
    )
    runner.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(attempts).toBe(1)

    await runner.stop()
    await vi.advanceTimersByTimeAsync(120_000)

    expect(attempts).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stop resolves after stopTimeoutMs when a stop function never settles', async () => {
    runner = createDaemonRunner(
      [defineDaemon('stuck', { start: () => () => new Promise<void>(() => {}) })],
      { logger: logger(), stopTimeoutMs: 5_000 },
    )
    runner.start()
    await vi.advanceTimersByTimeAsync(0)

    let resolved = false
    void runner.stop().then(() => {
      resolved = true
    })
    await vi.advanceTimersByTimeAsync(4_999)
    expect(resolved).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(resolved).toBe(true)
  })

  it('logs a stop function that throws and still stops the others', async () => {
    const stopped: string[] = []
    runner = createDaemonRunner(
      [
        defineDaemon('bad-stop', {
          start: () => () => {
            throw new Error('already closed')
          },
        }),
        defineDaemon('good-stop', {
          start: () => () => {
            stopped.push('good-stop')
          },
        }),
      ],
      { logger: logger() },
    )
    runner.start()
    await vi.advanceTimersByTimeAsync(0)

    await runner.stop()

    expect(stopped).toEqual(['good-stop'])
    expect(lines.map((l) => l.msg)).toEqual(['daemon "bad-stop" failed to stop: already closed'])
  })

  it('schedules retries on the timers it is given', async () => {
    const scheduled: number[] = []
    const timers: DaemonTimers = {
      setTimeout: (callback, ms) => {
        scheduled.push(ms)
        return setTimeout(callback, ms)
      },
      clearTimeout: (handle) => {
        clearTimeout(handle)
      },
    }
    runner = createDaemonRunner(
      [
        defineDaemon('flaky', {
          start: () => {
            throw new Error('down')
          },
        }),
      ],
      { logger: logger(), timers },
    )

    runner.start()
    await vi.advanceTimersByTimeAsync(0)

    expect(scheduled).toEqual([1_000])
  })
})
