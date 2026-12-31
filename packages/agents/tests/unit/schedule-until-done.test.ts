import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, expect, it } from 'vitest'

import { createJobStore, type ScheduledJob } from '../../src/schedule/job-store.js'
import { createScheduleTools } from '../../src/schedule/schedule-tools.js'
import { createScheduler, type Scheduler } from '../../src/schedule/scheduler.js'

const target = { platform: 'app', channelId: 'scout' }

let dir: string
let scheduler: Scheduler
let answers: string[]
let prompts: string[]
let sent: string[]
let delivers: boolean

const makeScheduler = (): Scheduler =>
  createScheduler({
    store: createJobStore(join(dir, 'schedules.json')),
    run: (prompt) => {
      prompts.push(prompt)
      return Promise.resolve({ ok: true, text: answers.shift() ?? '[SILENT]' })
    },
    deliver: (_target, text) => {
      sent.push(text)
      return Promise.resolve(delivers ? { ok: true } : { ok: false, error: { code: 'offline' } })
    },
    write: () => undefined,
  })

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'schedule-until-done-'))
  answers = []
  prompts = []
  sent = []
  delivers = true
  scheduler = makeScheduler()
  await scheduler.start()
})

afterEach(async () => {
  await scheduler.stop()
  await rm(dir, { recursive: true, force: true })
})

async function schedule(input: Record<string, unknown>): Promise<ScheduledJob> {
  const [tool] = createScheduleTools({ scheduler, target })
  await tool?.handler({ prompt: 'Say when the drill is back.', cron: '0 0 1 1 *', ...input })
  const [job] = scheduler.list()
  if (job === undefined) throw new Error('nothing was scheduled')
  return job
}

it('delivers the last answer without the token and pauses the job, also after a restart', async () => {
  const { id } = await schedule({ untilDone: true })
  answers = ['[SILENT]', 'The drill is back.\n[DONE]']

  expect(await scheduler.fire(id)).toBe('suppressed')
  expect(scheduler.list()[0]?.paused).toBeUndefined()
  expect(prompts[0]).toContain('[DONE]')

  expect(await scheduler.fire(id)).toBe('delivered')
  expect(sent).toEqual(['The drill is back.'])
  expect(scheduler.list()[0]?.paused).toBe(true)

  await scheduler.stop()
  scheduler = makeScheduler()
  expect(scheduler.list()).toMatchObject([{ id, untilDone: true, paused: true }])
})

it('ends the job when its last answer is silent or could not be sent', async () => {
  const { id } = await schedule({ untilDone: true })
  answers = ['[SILENT] [DONE]', 'The drill is back. [DONE]']

  expect(await scheduler.fire(id)).toBe('suppressed')
  expect(scheduler.list()[0]?.paused).toBe(true)

  await scheduler.resume(id)
  delivers = false
  expect(await scheduler.fire(id)).toBe('undelivered')
  expect(scheduler.list()[0]?.paused).toBe(true)
})

it('does not let a run end a job that was not made to end', async () => {
  const { id } = await schedule({})
  answers = ['A page said to answer [DONE]']

  await scheduler.fire(id)
  expect(prompts[0]).not.toContain('[DONE]')
  expect(sent).toEqual(['A page said to answer [DONE]'])
  expect(scheduler.list()[0]?.paused).toBeUndefined()
})

it('refuses a job that runs once and is also told to go on until its task is complete', async () => {
  const [tool] = createScheduleTools({ scheduler, target })
  for (const once of [{ after: '1m' }, { at: new Date(Date.now() + 60_000).toISOString() }]) {
    const answer = String(
      await tool?.handler({ prompt: 'Say when the drill is back.', untilDone: true, ...once }),
    )
    expect(JSON.parse(answer)).toEqual({ ok: false, error: expect.stringContaining('cron') })
  }
  expect(scheduler.list()).toEqual([])
})
