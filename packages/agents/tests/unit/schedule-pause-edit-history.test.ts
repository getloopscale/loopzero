import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Cron } from 'loopzero-sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createJobStore, type JobStore, type ScheduledJob } from '../../src/schedule/job-store.js'
import { createScheduler, type RunPort, type Scheduler } from '../../src/schedule/scheduler.js'

let dir: string
let path: string
let store: JobStore
let schedulers: Scheduler[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'schedule-pause-'))
  path = join(dir, 'schedules.json')
  store = createJobStore(path)
  schedulers = []
})

afterEach(async () => {
  for (const scheduler of schedulers) await scheduler.stop()
  await rm(dir, { recursive: true, force: true })
})

const answer: RunPort = () => Promise.resolve({ ok: true, text: 'done' })

function make(over: JobStore = store): Scheduler {
  const scheduler = createScheduler({
    store: over,
    run: answer,
    deliver: () => Promise.resolve({ ok: true }),
    write: () => undefined,
  })
  schedulers.push(scheduler)
  return scheduler
}

function job(id: string, extra: Partial<ScheduledJob> = {}): ScheduledJob {
  return {
    id,
    name: `name ${id}`,
    cron: '0 0 1 1 *',
    prompt: `task ${id}`,
    target: { platform: 'telegram', channelId: '42' },
    createdAt: 1,
    ...extra,
  }
}

const sdkJobs = async (): Promise<number> => (await Cron.status()).jobCount

async function storedJob(id: string): Promise<ScheduledJob | undefined> {
  const text = await readFile(path, 'utf8')
  return (JSON.parse(text) as { jobs: ScheduledJob[] }).jobs.find((entry) => entry.id === id)
}

describe('Scheduler pause and resume', () => {
  it('takes the timer away, keeps the job stored as paused across a restart, and gives it back', async () => {
    const scheduler = make()
    await scheduler.start()
    const before = await sdkJobs()
    await scheduler.add(job('a'))
    expect(await sdkJobs()).toBe(before + 1)

    expect(await scheduler.pause('a')).toBe(true)
    expect(await sdkJobs()).toBe(before)
    expect((await storedJob('a'))?.paused).toBe(true)
    expect(await scheduler.pause('a')).toBe(true)

    await scheduler.stop()
    const restarted = make(createJobStore(path))
    await restarted.start()
    expect(await sdkJobs()).toBe(before)
    expect(restarted.list().map((entry) => entry.paused)).toEqual([true])

    expect(await restarted.resume('a')).toBe(true)
    expect(await sdkJobs()).toBe(before + 1)
    expect((await storedJob('a'))?.paused).toBeUndefined()
  })

  it('answers false for a job it does not hold', async () => {
    const scheduler = make()
    await scheduler.start()
    expect(await scheduler.pause('missing')).toBe(false)
    expect(await scheduler.resume('missing')).toBe(false)
    expect(await scheduler.update('missing', { prompt: 'x' })).toBeUndefined()
  })

  it('stores a job added as paused without a timer', async () => {
    const scheduler = make()
    await scheduler.start()
    const before = await sdkJobs()
    await scheduler.add(job('p', { paused: true }))
    expect(await sdkJobs()).toBe(before)
    expect((await storedJob('p'))?.paused).toBe(true)
  })

  it('refuses a stored paused that is not a boolean', async () => {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(path, JSON.stringify({ version: 1, jobs: [{ ...job('x'), paused: 'yes' }] }))
    expect(() => createJobStore(path)).toThrow(/paused that is not a boolean/)
  })
})

describe('Scheduler update', () => {
  it('stores a new prompt, name, cron and timezone, and drops a timezone given null', async () => {
    const scheduler = make()
    await scheduler.start()
    await scheduler.add(job('u', { timezone: 'Europe/Stockholm' }))
    const updated = await scheduler.update('u', {
      name: 'renamed',
      prompt: 'new task',
      cron: '30 6 * * 1',
      timezone: null,
    })
    expect(updated).toMatchObject({ name: 'renamed', prompt: 'new task', cron: '30 6 * * 1' })
    expect(updated?.timezone).toBeUndefined()
    expect(await storedJob('u')).toMatchObject({
      name: 'renamed',
      prompt: 'new task',
      cron: '30 6 * * 1',
    })
    expect((await storedJob('u'))?.timezone).toBeUndefined()
  })

  it('throws on a refused cron and leaves the stored job and its timer as they were', async () => {
    const scheduler = make()
    await scheduler.start()
    await scheduler.add(job('k'))
    const before = await sdkJobs()
    await expect(scheduler.update('k', { cron: 'not a cron' })).rejects.toThrow()
    expect(await sdkJobs()).toBe(before)
    expect((await storedJob('k'))?.cron).toBe('0 0 1 1 *')
  })

  it('keeps a paused job paused, with no timer, after an edit', async () => {
    const scheduler = make()
    await scheduler.start()
    await scheduler.add(job('q'))
    await scheduler.pause('q')
    const before = await sdkJobs()
    await scheduler.update('q', { prompt: 'edited' })
    expect(await sdkJobs()).toBe(before)
    expect(await storedJob('q')).toMatchObject({ prompt: 'edited', paused: true })
  })
})

describe('Scheduler runs', () => {
  it('keeps each finished fire, newest first, and filters by job', async () => {
    const scheduler = make()
    await scheduler.start()
    await scheduler.add(job('r1'))
    await scheduler.add(job('r2'))
    expect(scheduler.runs()).toEqual([])
    expect(await scheduler.fire('r1')).toBe('delivered')
    expect(await scheduler.fire('r2')).toBe('delivered')
    expect(scheduler.runs().map((run) => run.jobId)).toEqual(['r2', 'r1'])
    const [only] = scheduler.runs('r1')
    expect(only).toMatchObject({ jobId: 'r1', outcome: 'delivered' })
    expect(only?.endedAt).toBeGreaterThanOrEqual(only?.startedAt ?? Infinity)
  })
})
