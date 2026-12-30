import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { defineJob } from '../../packages/loopzero/src/server/jobs/define-job.js'
import {
  InvalidSettleError,
  type JobEnqueueInput,
  JobLeaseLostError,
} from '../../packages/loopzero/src/server/jobs/job-backend.js'
import { InMemoryJobBackend } from '../../packages/loopzero/src/server/jobs/job-backend-memory.js'
import { createJobRunner } from '../../packages/loopzero/src/server/jobs/job-runner.js'

/**
 * A database that drops one statement must not change what is recorded about a job
 * (getloopscale/loopzero#222) nor lose the jobs its handler enqueued (getloopscale/loopzero#223).
 */

const dropped = (): Error => new Error('Connection terminated unexpectedly')

let backend: InMemoryJobBackend

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  backend = new InMemoryJobBackend()
})

afterEach(() => {
  backend.destroy()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Runs one poll with the clock moving, and reports whether it resolved. */
async function poll(run: Promise<unknown>, ms = 60_000): Promise<'resolved' | Error> {
  const settled = run.then(
    () => 'resolved' as const,
    (err: unknown) => err as Error,
  )
  await vi.advanceTimersByTimeAsync(ms)
  return settled
}

describe('the outcome of a job is written again after a database error', () => {
  it('a job that finished is not reported failed when its ack fails once', async () => {
    const onFailed = vi.fn()
    const job = defineJob('send', { handler: () => {}, onFailed })
    vi.spyOn(backend, 'ack').mockRejectedValueOnce(dropped())
    const runner = createJobRunner(backend, [job])
    await backend.enqueue({ name: 'send', input: {} })

    expect(await poll(runner.tick({ lockSeconds: 10 }))).toBe('resolved')
    await poll(runner.tick({ lockSeconds: 10 }))

    expect(onFailed).not.toHaveBeenCalled()
  })

  it('a job that failed reports its own error when its nack fails once', async () => {
    const onFailed = vi.fn()
    const job = defineJob('send', {
      handler: () => {
        throw new Error('no such address')
      },
      onFailed,
    })
    vi.spyOn(backend, 'nack').mockRejectedValueOnce(dropped())
    await backend.enqueue({ name: 'send', input: {} })

    await poll(createJobRunner(backend, [job]).tick({ lockSeconds: 10 }))

    expect(onFailed).toHaveBeenCalledTimes(1)
    expect(onFailed).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'attempts_exhausted', error: 'no such address' }),
    )
  })

  it('gives up when the lease ends, with the database error', async () => {
    const job = defineJob('send', { handler: () => {} })
    const ack = vi.spyOn(backend, 'ack').mockRejectedValue(dropped())
    await backend.enqueue({ name: 'send', input: {} })
    let settledAt = 0
    const startedAt = Date.now()
    const run = createJobRunner(backend, [job])
      .tick({ lockSeconds: 10 })
      .finally(() => {
        settledAt = Date.now()
      })

    expect(await poll(run)).toMatchObject({ message: 'Connection terminated unexpectedly' })
    expect(ack.mock.calls.length).toBeGreaterThan(1)
    expect(settledAt - startedAt).toBeLessThanOrEqual(10_000)
  })

  it('does not repeat an ack refused because another worker holds the job', async () => {
    const job = defineJob('send', { handler: () => {} })
    const ack = vi.spyOn(backend, 'ack').mockRejectedValue(new JobLeaseLostError('j', 'ack'))
    await backend.enqueue({ name: 'send', input: {} })

    expect(await poll(createJobRunner(backend, [job]).tick({ lockSeconds: 10 }))).toBe('resolved')
    expect(ack).toHaveBeenCalledTimes(1)
  })
})

describe('the jobs a handler enqueued are not lost to a database error', () => {
  /** A parent with its two children, and what ran. */
  function family(maxAttempts = 1) {
    const ran: string[] = []
    const onFailed = vi.fn()
    const parent = defineJob('parent', {
      maxAttempts,
      handler: (ctx) => {
        ran.push('parent')
        ctx.queue.enqueue('child' as never, { n: 1 } as never)
        ctx.queue.enqueue('child' as never, { n: 2 } as never)
      },
      onFailed,
    })
    const child = defineJob('child', {
      handler: (ctx) => {
        ran.push(`child ${String((ctx.input as { n: number }).n)}`)
      },
    })
    return { ran, onFailed, runner: createJobRunner(backend, [parent, child]) }
  }

  it('writes a child again when its insert fails once', async () => {
    const { ran, runner } = family()
    await backend.enqueue({ name: 'parent', input: {} })
    vi.spyOn(backend, 'enqueue').mockRejectedValueOnce(dropped())

    await poll(runner.tick({ lockSeconds: 10 }))
    await poll(runner.tick({ lockSeconds: 10 }))

    expect(ran).toEqual(['parent', 'child 1', 'child 2'])
  })

  it('does not create a child twice when the insert was committed and only its reply was lost', async () => {
    const { ran, runner } = family()
    await backend.enqueue({ name: 'parent', input: {} })
    const enqueue = backend.enqueue.bind(backend)
    vi.spyOn(backend, 'enqueue').mockImplementationOnce(async (input: JobEnqueueInput) => {
      await enqueue(input)
      throw dropped()
    })

    await poll(runner.tick({ lockSeconds: 10 }))
    await poll(runner.tick({ lockSeconds: 10 }))

    expect(ran).toEqual(['parent', 'child 1', 'child 2'])
  })

  it('fails the parent when a child cannot be written before the lease ends', async () => {
    const { onFailed, runner } = family()
    await backend.enqueue({ name: 'parent', input: {} })
    vi.spyOn(backend, 'enqueue').mockRejectedValue(dropped())
    const ack = vi.spyOn(backend, 'ack')

    await poll(runner.tick({ lockSeconds: 10 }))

    expect(ack).not.toHaveBeenCalled()
    expect(onFailed).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'parent', reason: 'attempts_exhausted' }),
    )
    expect(onFailed.mock.calls[0]?.[0].error).toMatch(/child.*Connection terminated unexpectedly/)
  })

  it('retries the parent under its own maxAttempts', async () => {
    const { ran, runner } = family(2)
    await backend.enqueue({ name: 'parent', input: {}, maxAttempts: 2 })
    const enqueue = vi.spyOn(backend, 'enqueue').mockRejectedValue(dropped())
    await poll(runner.tick({ lockSeconds: 10 }))
    enqueue.mockRestore()

    await poll(runner.tick({ lockSeconds: 10 }))
    await poll(runner.tick({ lockSeconds: 10 }))

    expect(ran).toEqual(['parent', 'parent', 'child 1', 'child 2'])
  })

  it('does not wait out the lease for a child no backend can accept', async () => {
    const { onFailed, runner } = family()
    await backend.enqueue({ name: 'parent', input: {} })
    const enqueue = vi
      .spyOn(backend, 'enqueue')
      .mockRejectedValue(new InvalidSettleError('child', 'needs a concurrencyKey'))

    await poll(runner.tick({ lockSeconds: 10 }))

    expect(enqueue).toHaveBeenCalledTimes(1)
    expect(onFailed).toHaveBeenCalledTimes(1)
  })
})
