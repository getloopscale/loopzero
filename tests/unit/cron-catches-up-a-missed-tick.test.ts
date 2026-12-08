import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CronLock } from '../../packages/loopzero/src/server/cron/cron-lock.js'
import { createCronScheduler } from '../../packages/loopzero/src/server/cron/cron-runtime-node.js'
import type { CronOptions } from '../../packages/loopzero/src/server/cron/cron-types.js'
import { defineCron } from '../../packages/loopzero/src/server/cron/define-cron.js'

/**
 * A cron that declares `catchUp: 'latest'` fires the most recent tick it missed while no process
 * ran it (a deploy, an outage), once, when the scheduler starts. The lock is what remembers which
 * ticks fired.
 */

/** A lock shared by "replicas" in one test, remembering every tick it handed out. */
function memoryLock(fired: Record<string, string[]> = {}): CronLock & { fired: typeof fired } {
  return {
    fired,
    acquire(name, scheduledAt) {
      const ticks = (fired[name] ??= [])
      const at = scheduledAt.toISOString()
      if (ticks.includes(at)) return Promise.resolve(false)
      ticks.push(at)
      return Promise.resolve(true)
    },
    lastFired(name) {
      const ticks = fired[name] ?? []
      const last = ticks
        .slice()
        .sort((a, b) => a.localeCompare(b))
        .at(-1)
      return Promise.resolve(last === undefined ? null : new Date(last))
    },
  }
}

function hourly(seen: Date[], extra: Partial<CronOptions> = {}) {
  return defineCron('hourly-report', {
    schedule: '0 * * * *',
    handler: ({ scheduledAt }) => {
      seen.push(scheduledAt)
    },
    ...extra,
  })
}

describe('a cron that catches up the tick it missed', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    // 10:30 UTC: the 08:00, 09:00 and 10:00 ticks passed while nothing ran.
    vi.setSystemTime(new Date('2026-12-08T10:30:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('fires the latest missed tick once when the scheduler starts', async () => {
    const seen: Date[] = []
    const lock = memoryLock({ 'hourly-report': ['2026-12-08T07:00:00.000Z'] })
    const scheduler = createCronScheduler([hourly(seen, { catchUp: 'latest' })], { lock })
    scheduler.start()
    await vi.advanceTimersByTimeAsync(0)
    scheduler.stop()
    expect(seen.map((d) => d.toISOString())).toEqual(['2026-12-08T10:00:00.000Z'])
  })

  it('fires it once across replicas sharing the lock', async () => {
    const seen: Date[] = []
    const lock = memoryLock({ 'hourly-report': ['2026-12-08T07:00:00.000Z'] })
    const a = createCronScheduler([hourly(seen, { catchUp: 'latest' })], { lock })
    const b = createCronScheduler([hourly(seen, { catchUp: 'latest' })], { lock })
    a.start()
    b.start()
    await vi.advanceTimersByTimeAsync(0)
    a.stop()
    b.stop()
    expect(seen).toHaveLength(1)
  })

  it('fires nothing when the latest tick already fired', async () => {
    const seen: Date[] = []
    const lock = memoryLock({ 'hourly-report': ['2026-12-08T10:00:00.000Z'] })
    const scheduler = createCronScheduler([hourly(seen, { catchUp: 'latest' })], { lock })
    scheduler.start()
    await vi.advanceTimersByTimeAsync(0)
    scheduler.stop()
    expect(seen).toHaveLength(0)
  })

  it('fires nothing for a cron that never fired, which has nothing to catch up', async () => {
    const seen: Date[] = []
    const scheduler = createCronScheduler([hourly(seen, { catchUp: 'latest' })], {
      lock: memoryLock(),
    })
    scheduler.start()
    await vi.advanceTimersByTimeAsync(0)
    scheduler.stop()
    expect(seen).toHaveLength(0)
  })

  it('leaves a cron without catchUp as it was', async () => {
    const seen: Date[] = []
    const lock = memoryLock({ 'hourly-report': ['2026-12-08T07:00:00.000Z'] })
    const scheduler = createCronScheduler([hourly(seen)], { lock })
    scheduler.start()
    await vi.advanceTimersByTimeAsync(0)
    scheduler.stop()
    expect(seen).toHaveLength(0)
  })

  it('says so when no lock can tell which ticks fired', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const scheduler = createCronScheduler([hourly([], { catchUp: 'latest' })])
    scheduler.start()
    await vi.advanceTimersByTimeAsync(0)
    scheduler.stop()
    expect(warn.mock.calls.flat().join(' ')).toMatch(/hourly-report.*catchUp.*lock/)
    warn.mockRestore()
  })
})

describe('a scheduler stopped after catching up', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-08T10:30:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // The next tick's timer must still be cleared by stop(): one left behind keeps the process
  // alive until it fires.
  it('leaves no timer behind', async () => {
    const lock = memoryLock({ 'hourly-report': ['2026-12-08T07:00:00.000Z'] })
    const scheduler = createCronScheduler([hourly([], { catchUp: 'latest' })], { lock })
    scheduler.start()
    await vi.advanceTimersByTimeAsync(0)
    scheduler.stop()
    expect(vi.getTimerCount()).toBe(0)
  })
})
