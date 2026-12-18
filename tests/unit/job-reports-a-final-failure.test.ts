import { fn, Workflow } from 'loopzero-sdk/workflow'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { defineJob } from '../../packages/loopzero/src/server/jobs/define-job.js'
import { NonRetryableError } from '../../packages/loopzero/src/server/jobs/job-backend.js'
import { InMemoryJobBackend } from '../../packages/loopzero/src/server/jobs/job-backend-memory.js'
import { createJobRunner } from '../../packages/loopzero/src/server/jobs/job-runner.js'
import type {
  JobDefinition,
  JobFailure,
} from '../../packages/loopzero/src/server/jobs/job-types.js'
import {
  defineWorkflowJob,
  defineWorkflowResumeJob,
} from '../../packages/loopzero/src/server/jobs/workflow-job.js'

/**
 * `onFailed` runs once, when a job has failed for good: its attempts ran out, it threw
 * `NonRetryableError`, its input did not parse, or its worker stopped on the last attempt. A failure
 * that will be retried does not call it, so an app can tell "working" from "gave up".
 */

let backend: InMemoryJobBackend

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-18T12:00:00.000Z'))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  backend = new InMemoryJobBackend()
})

afterEach(() => {
  backend.destroy()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Runs the runner past any retry backoff, `times` times. */
async function tickPastBackoff(runner: ReturnType<typeof createJobRunner>, times: number) {
  for (let i = 0; i < times; i++) {
    vi.setSystemTime(Date.now() + 3_600_000)
    await runner.tick()
  }
}

describe('onFailed on a job', () => {
  it('runs once, after the last attempt, with the last error', async () => {
    const failures: JobFailure[] = []
    let calls = 0
    const job = defineJob('flaky', {
      maxAttempts: 2,
      handler() {
        calls++
        throw new Error(`boom ${String(calls)}`)
      },
      onFailed: (failure) => {
        failures.push(failure)
      },
    })
    const { jobId } = await backend.enqueue({ name: 'flaky', input: { n: 1 } })
    const runner = createJobRunner(backend, [job as JobDefinition])

    await runner.tick()
    expect(failures, 'a failure that will be retried does not call it').toEqual([])
    await tickPastBackoff(runner, 3)

    expect(failures).toEqual([
      {
        jobId,
        name: 'flaky',
        input: { n: 1 },
        attempt: 2,
        error: 'boom 2',
        reason: 'attempts_exhausted',
      },
    ])
  })

  it('runs on the first attempt when the handler throws NonRetryableError', async () => {
    const failures: JobFailure[] = []
    const job = defineJob('refused', {
      maxAttempts: 5,
      handler() {
        throw new NonRetryableError('bad request')
      },
      onFailed: (failure) => {
        failures.push(failure)
      },
    })
    await backend.enqueue({ name: 'refused', input: {} })

    await createJobRunner(backend, [job as JobDefinition]).tick()

    expect(failures.map((f) => [f.reason, f.attempt, f.error])).toEqual([
      ['non_retryable', 1, 'bad request'],
    ])
  })

  it('runs with the raw input when the input does not parse', async () => {
    const failures: JobFailure[] = []
    const job = defineJob('typed', {
      maxAttempts: 3,
      input: {
        parse: (value: unknown) => {
          if (typeof value !== 'string') throw new Error('expected a string')
          return value
        },
      },
      handler() {},
      onFailed: (failure) => {
        failures.push(failure)
      },
    })
    await backend.enqueue({ name: 'typed', input: 42 })

    await createJobRunner(backend, [job as JobDefinition]).tick()

    expect(failures.map((f) => [f.reason, f.input])).toEqual([['invalid_input', 42]])
    expect(failures[0].error).toMatch(/expected a string/)
  })

  it('runs when the worker stopped without ack or nack on the last attempt', async () => {
    const failures: JobFailure[] = []
    const job = defineJob('crashes', {
      maxAttempts: 1,
      handler() {},
      onFailed: (failure) => {
        failures.push(failure)
      },
    })
    const { jobId } = await backend.enqueue({ name: 'crashes', input: { id: 'v1' } })
    // A worker leases it and dies: nothing acks or nacks the lease.
    await backend.dequeue({ lockSeconds: 30 })
    vi.setSystemTime(Date.now() + 31_000)

    await createJobRunner(backend, [job as JobDefinition]).tick()

    expect(failures).toEqual([
      {
        jobId,
        name: 'crashes',
        input: { id: 'v1' },
        attempt: 1,
        error: expect.stringMatching(/lease expired on the last attempt/) as unknown as string,
        reason: 'lease_expired',
      },
    ])
  })

  it('does not run when the worker hands the job to another one at shutdown', async () => {
    const onFailed = vi.fn()
    const stopping = new AbortController()
    const job = defineJob('long', {
      maxAttempts: 1,
      handOffOnShutdown: true,
      async handler(ctx) {
        stopping.abort()
        await Promise.resolve()
        ctx.signal.throwIfAborted()
      },
      onFailed,
    })
    await backend.enqueue({ name: 'long', input: {} })

    await createJobRunner(backend, [job as JobDefinition]).tick({ stopping: stopping.signal })

    expect(onFailed).not.toHaveBeenCalled()
  })

  it('keeps the worker running when onFailed itself throws', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const ran: string[] = []
    const failing = defineJob('fails', {
      handler() {
        throw new Error('boom')
      },
      onFailed() {
        throw new Error('the alert service is down')
      },
    })
    const next = defineJob('next', {
      handler() {
        ran.push('next')
      },
    })
    await backend.enqueue({ name: 'fails', input: {} })
    await backend.enqueue({ name: 'next', input: {} })
    const runner = createJobRunner(backend, [failing, next] as JobDefinition[])

    await runner.tick()

    expect(ran).toEqual(['next'])
    expect(JSON.stringify(log.mock.calls)).toMatch(/the alert service is down/)
  })
})

describe('onFailed on a workflow job', () => {
  it('names the run that gave up, by the id taken from the input', async () => {
    const workflow = Workflow.create<{ videoId: string }, string>({
      name: 'make-video',
      persistence: { backend: 'memory', durability: 'step' },
    })
      .then<string>(
        fn<{ videoId: string }, string>('render', () => {
          throw new Error('renderer is down')
        }),
      )
      .commit()
    const failures: unknown[] = []
    const job = defineWorkflowJob<{ videoId: string }>('make-video', {
      workflow,
      maxAttempts: 2,
      runId: (input) => input.videoId,
      onFailed: (failure) => {
        failures.push(failure)
      },
    })
    await backend.enqueue({ name: 'make-video', input: { videoId: 'video-7' } })
    const runner = createJobRunner(backend, [job as JobDefinition])

    await runner.tick()
    expect(failures, 'the first failed attempt is retried, not reported').toEqual([])
    await tickPastBackoff(runner, 3)

    expect(failures).toEqual([
      expect.objectContaining({
        runId: 'video-7',
        attempt: 2,
        reason: 'attempts_exhausted',
        error: expect.stringMatching(/renderer is down/) as unknown as string,
      }),
    ])
  })

  it('names the run a resume job gave up on, from the run id in its input', async () => {
    // A stand-in for a workflow whose resume throws: the run is suspended at the gate, and
    // continuing it fails on every attempt. The job resumes through the workflow's class.
    class FailingResume {
      static resume(): Promise<never> {
        return Promise.reject(new Error('resume blew up'))
      }
      listRuns() {
        return Promise.resolve([{ runId: 'video-9', status: 'suspended', currentStepId: 'gate' }])
      }
      run(): Promise<never> {
        return Promise.reject(new Error('run is not called on a resume'))
      }
    }
    const workflow = new FailingResume() as unknown as Parameters<
      typeof defineWorkflowResumeJob
    >[1]['workflow']
    const failures: unknown[] = []
    const job = defineWorkflowResumeJob('approve-video', {
      workflow,
      maxAttempts: 1,
      onFailed: (failure) => {
        failures.push(failure)
      },
    })
    await backend.enqueue({ name: 'approve-video', input: { runId: 'video-9', stepId: 'gate' } })
    const runner = createJobRunner(backend, [job as JobDefinition])

    await runner.tick()

    expect(failures).toEqual([
      expect.objectContaining({
        runId: 'video-9',
        reason: 'attempts_exhausted',
        error: expect.stringMatching(/resume blew up/) as unknown as string,
      }),
    ])
  })
})
