import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  formatScheduleDuration,
  IntervalScheduleError,
  parseScheduleDuration,
  readEveryInterval,
  readNextRunChoice,
  resolvePacedDelay,
} from '../../src/schedule/interval-schedule.js'
import {
  createJobStore,
  ScheduleStoreError,
  type JobStore,
  type ScheduledJob,
  type ScheduleTarget,
} from '../../src/schedule/job-store.js'
import { createPostgresJobStore, type SqlPool } from '../../src/schedule/postgres-job-store.js'
import { createScheduleTools } from '../../src/schedule/schedule-tools.js'
import { createScheduler, type RunPort, type Scheduler } from '../../src/schedule/scheduler.js'

const SECOND = 1000
const MINUTE = 60 * SECOND
const T0 = Date.UTC(2026, 11, 2, 12, 0, 0)

let dir: string
let file: string
let store: JobStore
let scheduler: Scheduler | undefined
let sends: { target: ScheduleTarget; text: string }[]
let lines: string[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'schedule-interval-'))
  file = join(dir, 'schedules.json')
  store = createJobStore(file)
  sends = []
  lines = []
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: T0 })
})

afterEach(async () => {
  await scheduler?.stop()
  scheduler = undefined
  vi.useRealTimers()
  await rm(dir, { recursive: true, force: true })
})

function job(id: string, extra: Partial<ScheduledJob> = {}): ScheduledJob {
  return {
    id,
    name: `name ${id}`,
    cron: '@every 30s',
    prompt: `task ${id}`,
    target: { platform: 'telegram', channelId: '42' },
    createdAt: T0,
    ...extra,
  }
}

function make(run: RunPort, over: JobStore = store): Scheduler {
  scheduler = createScheduler({
    store: over,
    run,
    deliver: (target, text) => {
      sends.push({ target, text })
      return Promise.resolve({ ok: true })
    },
    write: (line) => lines.push(line),
  })
  return scheduler
}

/** `make`, then `start()`, so `@every` timers run as they do in a host. */
async function started(run: RunPort, over: JobStore = store): Promise<Scheduler> {
  const scheduler = make(run, over)
  await scheduler.start()
  return scheduler
}

/** A run port that answers `texts` in order, then the last one again, and records each prompt. */
function answering(...texts: string[]): { run: RunPort; prompts: string[] } {
  const prompts: string[] = []
  const run: RunPort = (prompt) => {
    prompts.push(prompt)
    return Promise.resolve({
      ok: true,
      text: texts[Math.min(prompts.length, texts.length) - 1] ?? '',
    })
  }
  return { run, prompts }
}

/**
 * Wait for `condition` on the real event loop: the file store writes through real I/O, which fake
 * timers do not advance.
 */
async function until(condition: () => boolean, what: string): Promise<void> {
  // `performance.now()` is not faked here, so this is a real five-second budget for the file writes.
  const deadline = performance.now() + 5000
  while (performance.now() < deadline) {
    if (condition()) return
    await new Promise((resolve) => setImmediate(resolve))
  }
  throw new Error(
    `never happened: ${what} (lines: ${JSON.stringify(lines)}, sends: ${JSON.stringify(sends.map((s) => s.text))})`,
  )
}

/** Advance the fake clock by `ms`, then wait until `condition` holds. */
async function advance(ms: number, condition: () => boolean, what: string): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await until(condition, what)
}

describe('interval durations', () => {
  it('reads seconds, minutes, hours and days, with long unit names', () => {
    expect(parseScheduleDuration('30s')).toBe(30 * SECOND)
    expect(parseScheduleDuration('45 seconds')).toBe(45 * SECOND)
    expect(parseScheduleDuration('7m')).toBe(7 * MINUTE)
    expect(parseScheduleDuration('2hours')).toBe(120 * MINUTE)
    expect(parseScheduleDuration('1d')).toBe(1440 * MINUTE)
  })

  it('refuses a duration without a unit, with zero, or with an unknown unit, as IntervalScheduleError', () => {
    for (const text of ['30', '0m', '5x', 'soon', '']) {
      expect(() => parseScheduleDuration(text), text).toThrow(IntervalScheduleError)
    }
  })

  it('writes a duration in the largest unit that holds it exactly', () => {
    expect(formatScheduleDuration(30 * SECOND)).toBe('30s')
    expect(formatScheduleDuration(90 * SECOND)).toBe('90s')
    expect(formatScheduleDuration(7 * MINUTE)).toBe('7m')
    expect(formatScheduleDuration(60 * MINUTE)).toBe('1h')
    expect(formatScheduleDuration(1440 * MINUTE)).toBe('1d')
  })

  it('reads an @every shorthand, leaves a cron expression alone, and refuses one under a second', () => {
    expect(readEveryInterval('@every 30s')).toBe(30 * SECOND)
    expect(readEveryInterval('*/5 * * * *')).toBeUndefined()
    expect(readEveryInterval('@hourly')).toBeUndefined()
    expect(() => readEveryInterval('@every now')).toThrow(IntervalScheduleError)
  })
})

describe('a self-paced run picks its next delay', () => {
  const pacing = { minMs: MINUTE, maxMs: 60 * MINUTE }

  it('takes the last [NEXT ...] token as the choice and removes every token from the answer', () => {
    expect(readNextRunChoice('All quiet. [NEXT 5m] then [next 20m]')).toEqual({
      text: 'All quiet.  then',
      choice: { kind: 'delay', ms: 20 * MINUTE },
    })
    expect(readNextRunChoice('Nothing here')).toEqual({
      text: 'Nothing here',
      choice: { kind: 'none' },
    })
    expect(readNextRunChoice('Hm [NEXT soon]')).toEqual({
      text: 'Hm',
      choice: { kind: 'invalid', text: 'soon' },
    })
  })

  it('clamps a choice to the pacing and falls back to the default when there is none or it is unreadable', () => {
    expect(resolvePacedDelay({ kind: 'delay', ms: 5 * MINUTE }, pacing, 15 * MINUTE)).toEqual({
      ms: 5 * MINUTE,
      reason: 'chosen',
    })
    expect(resolvePacedDelay({ kind: 'delay', ms: 10 * SECOND }, pacing, 15 * MINUTE)).toEqual({
      ms: MINUTE,
      reason: 'raised-to-min',
    })
    expect(resolvePacedDelay({ kind: 'delay', ms: 3 * 60 * MINUTE }, pacing, 15 * MINUTE)).toEqual({
      ms: 60 * MINUTE,
      reason: 'lowered-to-max',
    })
    expect(resolvePacedDelay({ kind: 'none' }, pacing, 15 * MINUTE)).toEqual({
      ms: 15 * MINUTE,
      reason: 'default-none',
    })
    expect(resolvePacedDelay({ kind: 'invalid', text: 'soon' }, pacing, 15 * MINUTE)).toEqual({
      ms: 15 * MINUTE,
      reason: 'default-invalid',
    })
  })
})

describe('createScheduler with @every jobs', () => {
  it('runs a fixed 30-second job every 30 seconds from its creation and delivers each answer', async () => {
    const { run, prompts } = answering('first', 'second')
    const scheduler = await started(run)

    const added = await scheduler.add(job('fixed'))

    expect(added.nextRunAt).toBe(T0 + 30 * SECOND)
    await vi.advanceTimersByTimeAsync(29 * SECOND)
    expect(prompts).toHaveLength(0)
    await advance(SECOND, () => sends.length === 1, 'the first answer')
    expect(sends.map((sent) => sent.text)).toEqual(['first'])
    await advance(30 * SECOND, () => sends.length === 2, 'the second answer')
    expect(sends.map((sent) => sent.text)).toEqual(['first', 'second'])
    expect(store.get('fixed')?.cron).toBe('@every 30s')
  })

  it('stops a fixed job on cancel: no run comes after it', async () => {
    const { run, prompts } = answering('tick')
    const scheduler = await started(run)
    await scheduler.add(job('fixed'))

    await advance(
      30 * SECOND,
      () => store.get('fixed')?.previousOutput === 'tick',
      'the first run kept',
    )
    expect(await scheduler.cancel('fixed')).toBe(true)
    await vi.advanceTimersByTimeAsync(5 * MINUTE)

    expect(prompts).toHaveLength(1)
    expect(store.list()).toEqual([])
  })

  it('counts a tick that finds the previous run still going as skipped, as a cron job does', async () => {
    let release: (() => void) | undefined
    const run: RunPort = () =>
      new Promise((resolve) => {
        release = () => {
          resolve({ ok: true, text: 'late' })
        }
      })
    const scheduler = await started(run)
    await scheduler.add(job('slow'))

    await vi.advanceTimersByTimeAsync(60 * SECOND)
    release?.()
    await vi.advanceTimersByTimeAsync(0)

    expect(scheduler.skipped('slow')).toBe(1)
  })

  it('waits the delay the run chose, strips the token from the answer, and keeps the next run in the store', async () => {
    const { run, prompts } = answering('Deploy at 40%. [NEXT 2m]', 'Deploy done. [NEXT 45m]')
    const scheduler = await started(run)

    const added = await scheduler.add(
      job('paced', { cron: '@every 15m', pacing: { minMs: MINUTE, maxMs: 60 * MINUTE } }),
    )

    // The first run comes after the pacing minimum.
    expect(added.nextRunAt).toBe(T0 + MINUTE)
    await advance(MINUTE, () => store.get('paced')?.nextRunAt !== undefined, 'the next run kept')
    expect(sends.map((sent) => sent.text)).toEqual(['Deploy at 40%.'])
    expect(prompts[0]).toContain('End your answer with [NEXT <delay>]')
    expect(prompts[0]).toContain('from 1m to 1h')
    expect(store.get('paced')?.nextRunAt).toBe(T0 + 3 * MINUTE)
    expect(lines).toContain('scheduler: job name paced: next run in 2m (chosen by the run)')

    await vi.advanceTimersByTimeAsync(2 * MINUTE - SECOND)
    expect(prompts).toHaveLength(1)
    await advance(
      SECOND,
      () => store.get('paced')?.nextRunAt === T0 + 48 * MINUTE,
      'the second next run kept',
    )
    expect(sends.map((sent) => sent.text)).toEqual(['Deploy at 40%.', 'Deploy done.'])
    expect(store.get('paced')?.nextRunAt).toBe(T0 + 48 * MINUTE)
    // The previous answer carried into the next prompt has no token left.
    expect(prompts[1]).toContain('Deploy at 40%.')
    expect(prompts[1]).not.toContain('[NEXT 2m]')
  })

  it('falls back to the default delay, and says so, when the run picks none or an unreadable one', async () => {
    const { run, prompts } = answering('no token', 'bad token [NEXT soon]', 'fine')
    const scheduler = await started(run)
    await scheduler.add(
      job('paced', { cron: '@every 15m', pacing: { minMs: MINUTE, maxMs: 60 * MINUTE } }),
    )

    await advance(MINUTE, () => lines.length === 1, 'the first next-run line')
    expect(lines.at(-1)).toBe(
      'scheduler: job name paced: next run in 15m (the run picked no delay, so the default delay)',
    )
    await advance(15 * MINUTE, () => lines.length === 2, 'the second next-run line')
    expect(prompts).toHaveLength(2)
    expect(lines.at(-1)).toBe(
      'scheduler: job name paced: next run in 15m (the run\'s choice "soon" is not a duration, so the default delay)',
    )
    await advance(15 * MINUTE, () => prompts.length === 3, 'the third run')
  })

  it('holds a choice outside the pacing to its bounds', async () => {
    const { run, prompts } = answering('[SILENT] [NEXT 5s]', 'ok [NEXT 3h]')
    const scheduler = await started(run)
    await scheduler.add(
      job('paced', { cron: '@every 15m', pacing: { minMs: MINUTE, maxMs: 60 * MINUTE } }),
    )

    await advance(MINUTE, () => lines.length === 1, 'the first next-run line')
    // `[SILENT]` with a token is still silent.
    expect(sends).toEqual([])
    expect(lines.at(-1)).toBe(
      'scheduler: job name paced: next run in 1m (the run asked for 5s, raised to the minimum)',
    )
    await advance(MINUTE, () => lines.length === 2, 'the second next-run line')
    expect(prompts).toHaveLength(2)
    expect(lines.at(-1)).toBe(
      'scheduler: job name paced: next run in 1h (the run asked for 3h, lowered to the maximum)',
    )
  })

  it('keeps a failed self-paced job going on its default delay', async () => {
    let calls = 0
    const run: RunPort = () => {
      calls += 1
      return Promise.resolve(
        calls === 1 ? { ok: false, error: 'provider 503' } : { ok: true, text: 'back' },
      )
    }
    const scheduler = await started(run)
    await scheduler.add(
      job('paced', { cron: '@every 15m', pacing: { minMs: MINUTE, maxMs: 60 * MINUTE } }),
    )

    await advance(MINUTE, () => lines.length === 1, 'the next-run line')
    expect(sends.map((sent) => sent.text)).toEqual([
      'Scheduled job name paced failed: provider 503',
    ])
    expect(lines.at(-1)).toBe(
      'scheduler: job name paced: next run in 15m (the run failed, so the default delay)',
    )
    await advance(15 * MINUTE, () => sends.length === 2, 'the answer after the failure')
    expect(sends.at(-1)?.text).toBe('back')
  })

  it('resumes a self-paced job at its kept next run after a restart', async () => {
    const first = answering('one [NEXT 10m]')
    await (
      await started(first.run)
    ).add(job('paced', { cron: '@every 15m', pacing: { minMs: MINUTE, maxMs: 60 * MINUTE } }))
    await advance(
      MINUTE,
      () => store.get('paced')?.nextRunAt === T0 + 11 * MINUTE,
      'the next run kept',
    )
    await scheduler?.stop()
    scheduler = undefined
    const kept = JSON.parse(await readFile(file, 'utf8')) as { jobs: ScheduledJob[] }
    expect(kept.jobs[0]?.nextRunAt).toBe(T0 + 11 * MINUTE)

    const second = answering('two [NEXT 10m]')
    await make(second.run, createJobStore(file)).start()

    await vi.advanceTimersByTimeAsync(10 * MINUTE - SECOND)
    expect(second.prompts).toHaveLength(0)
    await advance(SECOND, () => second.prompts.length === 1, 'the resumed run')
  })

  it('waits on stop for the next-run write of a run that just ended', async () => {
    const { run, prompts } = answering('done [NEXT 4m]')
    const scheduler = await started(run)
    await scheduler.add(
      job('paced', { cron: '@every 15m', pacing: { minMs: MINUTE, maxMs: 60 * MINUTE } }),
    )
    await vi.advanceTimersByTimeAsync(MINUTE)
    await until(() => prompts.length === 1, 'the run')

    await scheduler.stop()

    const kept = JSON.parse(await readFile(file, 'utf8')) as { jobs: ScheduledJob[] }
    expect(kept.jobs[0]?.nextRunAt).toBe(T0 + 5 * MINUTE)
  })

  it('fires no @every job before start, then runs it on its grid once started', async () => {
    const { run, prompts } = answering('tick')
    const scheduler = make(run)
    await scheduler.add(job('fixed'))

    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(prompts).toHaveLength(0)
    await scheduler.start()
    await advance(30 * SECOND, () => prompts.length === 1, 'the first run after start')
  })

  it('resumes a fixed job on the same grid after a restart', async () => {
    await store.put(job('fixed', { cron: '@every 7m', createdAt: T0 - 10 * MINUTE }))
    const { prompts, run } = answering('tick')

    const scheduler = make(run)
    await scheduler.start()

    // Created ten minutes ago, every seven: the next step is at 14 minutes, four from now.
    await vi.advanceTimersByTimeAsync(4 * MINUTE - SECOND)
    expect(prompts).toHaveLength(0)
    await advance(SECOND, () => prompts.length === 1, 'the run on the grid')
  })

  it('refuses an unreadable @every, a pacing without one, and a timezone on one, and stores nothing', async () => {
    const scheduler = make(answering('x').run)

    await expect(scheduler.add(job('a', { cron: '@every 0s' }))).rejects.toBeInstanceOf(
      IntervalScheduleError,
    )
    await expect(scheduler.add(job('b', { cron: '@every 500ms' }))).rejects.toBeInstanceOf(
      IntervalScheduleError,
    )
    await expect(
      scheduler.add(
        job('c', { cron: '*/5 * * * *', pacing: { minMs: MINUTE, maxMs: 60 * MINUTE } }),
      ),
    ).rejects.toBeInstanceOf(IntervalScheduleError)
    await expect(
      scheduler.add(job('d', { cron: '@every 5m', pacing: { minMs: 60 * MINUTE, maxMs: MINUTE } })),
    ).rejects.toBeInstanceOf(IntervalScheduleError)
    await expect(scheduler.add(job('e', { timezone: 'Europe/Lisbon' }))).rejects.toBeInstanceOf(
      IntervalScheduleError,
    )
    expect(store.list()).toEqual([])
  })

  it('refuses a stored job with an unusable @every or pacing when the store opens', async () => {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        jobs: [job('x', { cron: '@every 5m', pacing: { minMs: 0, maxMs: 1 } })],
      }),
    )

    expect(() => createJobStore(file)).toThrow(ScheduleStoreError)
  })

  it('does not let schedule_job create an @every job', async () => {
    const scheduler = make(answering('x').run)
    const [scheduleJob] = createScheduleTools({ scheduler, platforms: ['telegram'] })
    const handler = (input: Record<string, unknown>): Promise<string> =>
      Promise.resolve(scheduleJob!.handler(input)).then(String)

    const answer = await handler({
      cron: '@every 1s',
      prompt: 'spin',
      platform: 'telegram',
      channelId: '42',
    })

    expect(JSON.parse(answer)).toEqual({
      ok: false,
      error: 'use a cron expression; @every schedules are not available here',
    })
    expect(store.list()).toEqual([])
  })
})

describe('the job stores keep a self-paced next run', () => {
  it('writes the next run through the PostgreSQL store and answers false for a job it no longer holds', async () => {
    const writes: unknown[] = []
    // The migration runs on a client of its own; it answers every statement with no rows.
    const migrationClient = {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- mirrors SqlPool
      query: async <R>() => Promise.resolve({ rows: [] as R[] }),
      release: () => undefined,
    }
    const pool: SqlPool = {
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- mirrors SqlPool
      query: async <R>(sql: string, params?: readonly unknown[]) => {
        if (sql.startsWith('INSERT')) writes.push(JSON.parse(String(params?.[1])))
        return Promise.resolve({ rows: [] as R[] })
      },
      connect: () => Promise.resolve(migrationClient),
    }
    const postgres = await createPostgresJobStore(pool)
    await postgres.put(
      job('paced', { cron: '@every 15m', pacing: { minMs: MINUTE, maxMs: 60 * MINUTE } }),
    )

    expect(await postgres.setNextRunAt?.('paced', T0 + 7 * MINUTE)).toBe(true)
    expect(await postgres.setNextRunAt?.('gone', T0)).toBe(false)

    expect(postgres.get('paced')?.nextRunAt).toBe(T0 + 7 * MINUTE)
    expect(writes.at(-1)).toMatchObject({ id: 'paced', nextRunAt: T0 + 7 * MINUTE })
  })
})
