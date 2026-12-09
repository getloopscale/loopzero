import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CustomTool } from 'loopzero-sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  atShorthand,
  IntervalScheduleError,
  readRunAt,
} from '../../src/schedule/interval-schedule.js'
import { createJobStore, type JobStore, type ScheduleTarget } from '../../src/schedule/job-store.js'
import { createScheduleTools } from '../../src/schedule/schedule-tools.js'
import { createScheduler, type Scheduler } from '../../src/schedule/scheduler.js'

/**
 * Jobs that run once (getloopscale/loopzero#53): "in 2 minutes, send me X here" from an owner's chat.
 * On 2026-12-09 a job could only repeat on a cron or an interval, and a chat agent held no schedule tool.
 */

const SECOND = 1000
const MINUTE = 60 * SECOND
const T0 = Date.UTC(2026, 11, 9, 12, 0, 0)

let dir: string
let store: JobStore
let scheduler: Scheduler | undefined
let sends: { target: ScheduleTarget; text: string }[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'schedule-once-'))
  store = createJobStore(join(dir, 'schedules.json'))
  sends = []
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: T0 })
})

afterEach(async () => {
  await scheduler?.stop()
  scheduler = undefined
  vi.useRealTimers()
  await rm(dir, { recursive: true, force: true })
})

function make(over: JobStore = store): Scheduler {
  scheduler = createScheduler({
    store: over,
    run: (prompt) =>
      Promise.resolve({ ok: true, text: `done: ${prompt.includes('say hi') ? 'hi' : '?'}` }),
    deliver: (target, text) => {
      sends.push({ target, text })
      return Promise.resolve({ ok: true })
    },
    write: () => undefined,
  })
  return scheduler
}

const target = { platform: 'telegram', channelId: '42' }

describe('the @at shorthand', () => {
  it('reads an instant with its offset', () => {
    expect(readRunAt('@at 2026-12-09T12:02:00Z')).toBe(T0 + 2 * MINUTE)
    expect(readRunAt('@at 2026-12-09T09:02:00-03:00')).toBe(T0 + 2 * MINUTE)
  })

  it('leaves a cron and an interval alone', () => {
    expect(readRunAt('0 9 * * *')).toBeUndefined()
    expect(readRunAt('@every 5m')).toBeUndefined()
  })

  it('refuses an instant with no offset, which would depend on the host zone', () => {
    expect(() => readRunAt('@at 2026-12-09T12:02:00')).toThrow(IntervalScheduleError)
    expect(() => readRunAt('@at tomorrow')).toThrow(IntervalScheduleError)
  })

  it('writes the shorthand in UTC', () => {
    expect(atShorthand(T0)).toBe('@at 2026-12-09T12:00:00.000Z')
  })
})

describe('a job that runs once', () => {
  it('runs at its instant, delivers, and leaves the store', async () => {
    const running = make()
    await running.start()
    const { nextRunAt } = await running.add({
      id: 'once',
      cron: atShorthand(T0 + 2 * MINUTE),
      prompt: 'say hi',
      target,
      createdAt: T0,
    })

    await vi.advanceTimersByTimeAsync(2 * MINUTE - SECOND)
    expect(sends).toEqual([])
    await vi.advanceTimersByTimeAsync(SECOND)

    expect(nextRunAt).toBe(T0 + 2 * MINUTE)
    await vi.waitFor(() => expect(sends).toEqual([{ target, text: 'done: hi' }]))
    await vi.waitFor(() => expect(store.list()).toEqual([]))
  })

  it('never runs a second time', async () => {
    const running = make()
    await running.start()
    await running.add({
      id: 'once',
      cron: atShorthand(T0 + MINUTE),
      prompt: 'say hi',
      target,
      createdAt: T0,
    })

    await vi.advanceTimersByTimeAsync(MINUTE)
    await vi.waitFor(() => expect(store.list()).toEqual([]))
    await vi.advanceTimersByTimeAsync(10 * MINUTE)

    expect(sends).toHaveLength(1)
  })

  it('runs at start when its instant passed while the host was down', async () => {
    await store.put({
      id: 'missed',
      cron: atShorthand(T0 - MINUTE),
      prompt: 'say hi',
      target,
      createdAt: T0 - 2 * MINUTE,
    })

    await make().start()
    await vi.advanceTimersByTimeAsync(0)

    await vi.waitFor(() => expect(sends).toEqual([{ target, text: 'done: hi' }]))
  })

  it('does not run once cancelled', async () => {
    const running = make()
    await running.start()
    await running.add({
      id: 'once',
      cron: atShorthand(T0 + MINUTE),
      prompt: 'say hi',
      target,
      createdAt: T0,
    })

    await running.cancel('once')
    await vi.advanceTimersByTimeAsync(2 * MINUTE)

    expect(sends).toEqual([])
  })
})

describe('schedule tools bound to one chat', () => {
  let tools: CustomTool[]
  const call = async (name: string, input: Record<string, unknown>) =>
    JSON.parse(String(await tools.find((entry) => entry.name === name)!.handler(input))) as Record<
      string,
      unknown
    >

  beforeEach(async () => {
    const running = make()
    await running.start()
    tools = createScheduleTools({ scheduler: running, target })
  })

  it('asks the model for no platform or channel', () => {
    const schema = JSON.stringify(tools.find((entry) => entry.name === 'schedule_job')!.inputSchema)
    expect(schema).not.toContain('channelId')
  })

  it('schedules "in 2 minutes" into the chat with `after`', async () => {
    const answer = await call('schedule_job', { after: '2m', prompt: 'say hi' })

    expect(answer).toMatchObject({ ok: true, nextRunAt: T0 + 2 * MINUTE })
    expect(store.list()[0]).toMatchObject({ target, cron: atShorthand(T0 + 2 * MINUTE) })
    await vi.advanceTimersByTimeAsync(2 * MINUTE)
    await vi.waitFor(() => expect(sends).toEqual([{ target, text: 'done: hi' }]))
  })

  it('schedules at an instant with `at`', async () => {
    expect(
      await call('schedule_job', { at: '2026-12-09T13:00:00Z', prompt: 'say hi' }),
    ).toMatchObject({ ok: true, nextRunAt: T0 + 60 * MINUTE })
  })

  it('still takes a cron for a repeating job', async () => {
    expect(await call('schedule_job', { cron: '0 9 * * *', prompt: 'news' })).toMatchObject({
      ok: true,
    })
    expect(store.list()[0]?.target).toEqual(target)
  })

  it('refuses two schedules at once, none, and an instant in the past', async () => {
    expect(
      await call('schedule_job', { cron: '0 9 * * *', after: '2m', prompt: 'x' }),
    ).toMatchObject({ ok: false })
    expect(await call('schedule_job', { prompt: 'x' })).toMatchObject({ ok: false })
    expect(await call('schedule_job', { at: '2026-12-09T11:00:00Z', prompt: 'x' })).toMatchObject({
      ok: false,
      error: expect.stringContaining('past'),
    })
    expect(store.list()).toEqual([])
  })

  it('lists and cancels only the jobs of this chat', async () => {
    await store.put({
      id: 'other',
      cron: '0 9 * * *',
      prompt: 'x',
      target: { platform: 'slack', channelId: 'C1' },
      createdAt: T0,
    })
    await scheduler!.stop()
    const running = make()
    await running.start()
    tools = createScheduleTools({ scheduler: running, target })
    await call('schedule_job', { after: '5m', prompt: 'mine' })

    const listed = (await call('list_scheduled_jobs', {})) as { jobs: { id: string }[] }

    expect(listed.jobs.map((job) => job.id)).not.toContain('other')
    expect(listed.jobs).toHaveLength(1)
    expect(await call('cancel_scheduled_job', { id: 'other' })).toMatchObject({ ok: false })
  })
})
