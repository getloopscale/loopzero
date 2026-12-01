import { readdirSync, statSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { WebSearchResult } from 'loopzero-sdk-tools'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'

import type { ScheduleTarget } from '../../src/schedule/job-store.js'
import type { DeliveryResult } from '../../src/schedule/scheduler.js'
import { createResearchJobTools } from '../../src/research/research-job-tools.js'
import {
  createResearchJobs,
  listResearchJobs,
  ResearchJobNotFoundError,
  ResearchJobStateError,
  ResearchJobStoreError,
  type CreateResearchJobsOptions,
  type ResearchJobEvent,
  type ResearchJobs,
} from '../../src/research/research-jobs.js'
import { PassagesSchema, PlanSchema } from '../../src/research/research-report.js'
import type { ResearchPage } from '../../src/research/research-types.js'

const QUESTION = 'When was the Varnholt lighthouse first lit?'
const PAGE: ResearchPage = {
  title: 'Varnholt',
  text: 'The Varnholt lighthouse was first lit on 3 March 1874.',
}
const QUOTE = 'The Varnholt lighthouse was first lit on 3 March 1874.'

let dir: string
const opened: ResearchJobs[] = []

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'research-jobs-'))
})

afterEach(async () => {
  for (const jobs of opened.splice(0)) await jobs.stop()
  await rm(dir, { recursive: true, force: true })
})

/** Ports that count every call; `readGate`, when given, holds each page read until it resolves. */
function ports(readGate?: Promise<void>) {
  const calls = { search: 0, read: 0, generate: 0 }
  const search = (_query: string): Promise<WebSearchResult[]> => {
    calls.search += 1
    return Promise.resolve([
      { title: 'Varnholt', url: 'https://history.example.org/varnholt', snippet: '' },
    ])
  }
  const readSource = async (): Promise<ResearchPage> => {
    calls.read += 1
    await readGate
    return PAGE
  }
  const generate = (_prompt: string, schema: z.ZodType): Promise<unknown> => {
    calls.generate += 1
    if (schema === PlanSchema)
      return Promise.resolve({ subQuestions: ['Varnholt lighthouse first lit'] })
    if (schema === PassagesSchema)
      return Promise.resolve({ passages: [{ quote: QUOTE, subQuestion: 1 }] })
    return Promise.resolve({
      summary: [{ text: 'It was first lit on 3 March 1874.', passages: [1] }],
      sections: [],
      gaps: [],
    })
  }
  return { calls, search, readSource, generate }
}

function open(overrides: Partial<CreateResearchJobsOptions> = {}, base = ports()): ResearchJobs {
  const jobs = createResearchJobs({
    directory: dir,
    search: base.search,
    readSource: base.readSource,
    generate: base.generate,
    write: () => undefined,
    ...overrides,
  })
  opened.push(jobs)
  return jobs
}

function recorder() {
  const sent: { target: ScheduleTarget; text: string }[] = []
  const deliver = (target: ScheduleTarget, text: string): Promise<DeliveryResult> => {
    sent.push({ target, text })
    return Promise.resolve({ ok: true })
  }
  return { sent, deliver }
}

const CHAT: ScheduleTarget = { platform: 'telegram', channelId: '42' }

describe('createResearchJobs', () => {
  it('returns a queued job at once and completes it in the background with a cited report', async () => {
    const jobs = open()

    const job = await jobs.start({ question: QUESTION })
    const ended = await jobs.wait(job.id)

    expect(job.status).toBe('queued')
    expect(ended.status).toBe('completed')
    expect(ended.report?.markdown).toContain('[1]')
    expect(ended.report?.sources.map((s) => s.url)).toEqual([
      'https://history.example.org/varnholt',
    ])
    expect(ended.attempts).toBe(1)
  })

  it('emits the job events in order, with the run progress in between', async () => {
    const events: ResearchJobEvent[] = []
    const jobs = open({ onEvent: (event) => events.push(event) })

    const job = await jobs.start({ question: QUESTION })
    await jobs.wait(job.id)

    const types = events.map((e) =>
      e.type === 'progress' ? `progress:${e.progress.type}` : e.type,
    )
    expect(types).toEqual([
      'queued',
      'started',
      'progress:planned',
      'progress:searched',
      'progress:searched',
      'progress:read',
      'progress:writing',
      'completed',
    ])
  })

  it('persists the job with mode 0600 so another process can read its report', async () => {
    const jobs = open()

    const job = await jobs.start({ question: QUESTION })
    await jobs.wait(job.id)

    const [kept] = listResearchJobs(dir)
    expect(kept?.id).toBe(job.id)
    expect(kept?.report?.markdown).toContain('3 March 1874')
    expect(kept?.progress.map((p) => p.event.type)).toContain('read')
    expect(statSync(join(dir, `${job.id}.json`)).mode & 0o777).toBe(0o600)
  })

  it('delivers the finished report to the job target and records that it arrived', async () => {
    const { sent, deliver } = recorder()
    const jobs = open({ deliver })

    const job = await jobs.start({ question: QUESTION, target: CHAT })
    const ended = await jobs.wait(job.id)

    expect(sent).toHaveLength(1)
    expect(sent[0]?.target).toEqual(CHAT)
    expect(sent[0]?.text).toContain(`Research finished (${job.id})`)
    expect(sent[0]?.text).toContain('3 March 1874')
    expect(ended.delivery).toMatchObject({ status: 'delivered' })
  })

  it('records an undelivered report with the deliver port code', async () => {
    const jobs = open({
      deliver: () => Promise.resolve({ ok: false, error: { code: 'not_connected' } }),
    })

    const job = await jobs.start({ question: QUESTION, target: CHAT })

    await expect(jobs.wait(job.id)).resolves.toMatchObject({
      delivery: { status: 'failed', code: 'not_connected' },
    })
  })

  it('resumes a job a stop interrupted, answering the calls it already made from its receipts', async () => {
    let release!: () => void
    const first = ports(new Promise<void>((resolve) => (release = resolve)))
    const jobs = open({}, first)
    const job = await jobs.start({ question: QUESTION })
    await vitestWaitFor(() => first.calls.read === 1)

    await jobs.stop()
    release()

    expect(listResearchJobs(dir)[0]?.status).toBe('running')
    const second = ports()
    const { sent, deliver } = recorder()
    const restarted = open({ deliver }, second)
    await expect(restarted.resume()).resolves.toBe(1)
    const ended = await restarted.wait(job.id)

    expect(ended.status).toBe('completed')
    expect(ended.attempts).toBe(2)
    // The plan and the search were receipts; only the read that was cut short runs again.
    expect(second.calls).toEqual({ search: 0, read: 1, generate: 2 })
    expect(sent).toEqual([])
  })

  it('fails a job that was interrupted maxAttempts times instead of running it again', async () => {
    const jobs = open()
    const job = await jobs.start({ question: QUESTION })
    await jobs.wait(job.id)
    const file = join(dir, `${job.id}.json`)
    const { readFile } = await import('node:fs/promises')
    const held = JSON.parse(await readFile(file, 'utf8')) as { job: Record<string, unknown> }
    await writeFile(
      file,
      JSON.stringify({
        ...held,
        job: { ...held.job, status: 'running', attempts: 3, report: undefined },
      }),
    )

    const restarted = open({ maxAttempts: 3 })
    await expect(restarted.resume()).resolves.toBe(0)

    expect(restarted.get(job.id)).toMatchObject({
      status: 'failed',
      error: { code: 'RESEARCH_JOB_INTERRUPTED' },
    })
  })

  it('sends again on resume a report whose delivery the previous process did not record', async () => {
    const jobs = open({ deliver: recorder().deliver })
    const job = await jobs.start({ question: QUESTION, target: CHAT })
    await jobs.wait(job.id)
    const file = join(dir, `${job.id}.json`)
    const { readFile } = await import('node:fs/promises')
    const held = JSON.parse(await readFile(file, 'utf8')) as { job: Record<string, unknown> }
    await writeFile(
      file,
      JSON.stringify({ ...held, job: { ...held.job, delivery: { status: 'pending' } } }),
    )
    const { sent, deliver } = recorder()

    const restarted = open({ deliver })
    await restarted.resume()

    expect(sent).toHaveLength(1)
    expect(restarted.get(job.id)?.delivery?.status).toBe('delivered')
  })

  it('cancels a running job, which then ends cancelled with nothing delivered', async () => {
    const { sent, deliver } = recorder()
    const gated = ports(new Promise<void>(() => undefined))
    const jobs = open({ deliver }, gated)
    const job = await jobs.start({ question: QUESTION, target: CHAT })
    await vitestWaitFor(() => gated.calls.read === 1)

    const cancelled = await jobs.cancel(job.id)

    expect(cancelled.status).toBe('cancelled')
    expect(sent).toEqual([])
    await expect(jobs.cancel(job.id)).rejects.toBeInstanceOf(ResearchJobStateError)
    await expect(jobs.cancel('research-00000000')).rejects.toBeInstanceOf(ResearchJobNotFoundError)
  })

  it('queues a job beyond maxConcurrentRuns and runs it when the first ends', async () => {
    const jobs = open({ maxConcurrentRuns: 1 })

    const a = await jobs.start({ question: QUESTION })
    const b = await jobs.start({ question: `${QUESTION} And who kept it?` })

    expect(jobs.get(b.id)?.status).toBe('queued')
    expect((await jobs.wait(a.id)).status).toBe('completed')
    expect((await jobs.wait(b.id)).status).toBe('completed')
  })

  it('returns the same job for a repeated idempotency key and refuses the key for another question', async () => {
    const jobs = open()

    const first = await jobs.start({ question: QUESTION, idempotencyKey: 'k-1' })
    const again = await jobs.start({ question: QUESTION, idempotencyKey: 'k-1' })

    expect(again.id).toBe(first.id)
    await expect(
      jobs.start({ question: 'Another question?', idempotencyKey: 'k-1' }),
    ).rejects.toBeInstanceOf(ResearchJobStateError)
  })

  it('refuses a budget above its ceiling and a target without a deliver port', async () => {
    const jobs = open({ budget: { maxSources: 2 } })

    await expect(jobs.start({ question: QUESTION, budget: { maxSources: 3 } })).rejects.toThrow(
      'above the limit 2',
    )
    await expect(jobs.start({ question: QUESTION, target: CHAT })).rejects.toThrow(
      'no deliver port',
    )
  })

  it('refuses to open a directory holding a job file that cannot be read, naming the file', async () => {
    await writeFile(join(dir, 'research-0000abcd.json'), '{broken')

    expect(() => open()).toThrow(ResearchJobStoreError)
    expect(() => open()).toThrow('research-0000abcd.json: not JSON')
  })

  it('removes the oldest ended jobs past maxJobs', async () => {
    const jobs = open({ maxJobs: 1 })

    const a = await jobs.start({ question: QUESTION })
    await jobs.wait(a.id)
    const b = await jobs.start({ question: `${QUESTION}?` })
    await jobs.wait(b.id)

    expect(jobs.list().map((j) => j.id)).toEqual([b.id])
    expect(readdirSync(dir).filter((name) => name.endsWith('.json'))).toEqual([`${b.id}.json`])
  })
})

describe('createResearchJobTools', () => {
  it('starts a job that reports to the fixed chat target and reads its report once it ends', async () => {
    const { sent, deliver } = recorder()
    const jobs = open({ deliver })
    const tools = createResearchJobTools({ jobs, target: CHAT })
    const tool = (name: string) => tools.find((t) => t.name === name)!

    const started = JSON.parse(
      String(
        await tool('deep_research_start').handler({ question: QUESTION }, { threadId: 'chat-7' }),
      ),
    ) as {
      ok: boolean
      run_id: string
      delivery: string
    }
    await jobs.wait(started.run_id)
    const status = JSON.parse(
      String(await tool('deep_research_status').handler({ run_id: started.run_id }, undefined)),
    ) as {
      run: { status: string; delivery: { status: string } }
    }
    const result = JSON.parse(
      String(await tool('deep_research_result').handler({ run_id: started.run_id }, undefined)),
    ) as {
      ok: boolean
      report: string
    }

    expect(started).toMatchObject({ ok: true, delivery: 'telegram:42' })
    expect(jobs.get(started.run_id)?.requestedBy).toBe('chat-7')
    expect(status.run).toMatchObject({ status: 'completed', delivery: { status: 'delivered' } })
    expect(result.ok).toBe(true)
    expect(result.report).toContain('3 March 1874')
    expect(sent).toHaveLength(1)
  })

  it('refuses a delivery platform the host did not configure', async () => {
    const jobs = open({ deliver: recorder().deliver })
    const start = createResearchJobTools({ jobs, platforms: ['inbox'] }).find(
      (t) => t.name === 'deep_research_start',
    )!

    const output = JSON.parse(
      String(
        await start.handler(
          { question: QUESTION, deliver_to_platform: 'slack', deliver_to_channel: 'c' },
          undefined,
        ),
      ),
    ) as { ok: boolean; error: string }

    expect(output).toMatchObject({ ok: false, error: 'bad_target' })
    expect(jobs.list()).toEqual([])
  })

  it('answers not_finished for the result of a job still running', async () => {
    const gated = ports(new Promise<void>(() => undefined))
    const jobs = open({}, gated)
    const tools = createResearchJobTools({ jobs })
    const job = await jobs.start({ question: QUESTION })

    const output = JSON.parse(
      String(
        await tools
          .find((t) => t.name === 'deep_research_result')!
          .handler({ run_id: job.id }, undefined),
      ),
    ) as {
      ok: boolean
      error: string
    }

    expect(output).toMatchObject({ ok: false, error: 'not_finished' })
  })
})

/** Polls `condition` on the event loop until it holds, for at most two seconds. */
async function vitestWaitFor(condition: () => boolean): Promise<void> {
  const until = Date.now() + 2_000
  while (!condition()) {
    if (Date.now() > until) throw new Error('condition not met in 2 s')
    await new Promise((resolve) => setImmediate(resolve))
  }
}
