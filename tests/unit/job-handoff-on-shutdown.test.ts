import { afterEach, describe, expect, it, vi } from 'vitest'

import { defineJob } from '../../packages/loopzero/src/server/jobs/define-job.js'
import { JobWorkerStoppingError } from '../../packages/loopzero/src/server/jobs/job-backend.js'
import type { JobBackend } from '../../packages/loopzero/src/server/jobs/job-backend.js'
import { InMemoryJobBackend } from '../../packages/loopzero/src/server/jobs/job-backend-memory.js'
import { createJobRunner } from '../../packages/loopzero/src/server/jobs/job-runner.js'
import type { JobContext } from '../../packages/loopzero/src/server/jobs/job-types.js'
import { createJobWorker } from '../../packages/loopzero/src/server/jobs/job-worker.js'

/** What a worker does with the jobs it holds when the process is told to stop. */

const backends: InMemoryJobBackend[] = []

function memoryBackend(): InMemoryJobBackend {
  const backend = new InMemoryJobBackend()
  backends.push(backend)
  return backend
}

afterEach(() => {
  for (const backend of backends.splice(0)) backend.destroy()
  vi.restoreAllMocks()
})

const untilAborted = (signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    signal.addEventListener('abort', () => {
      resolve()
    })
  })

async function started(
  backend: JobBackend,
  handler: (ctx: JobContext) => Promise<void>,
  handOffOnShutdown: boolean,
) {
  const runs: JobContext[] = []
  const job = defineJob('long', {
    handOffOnShutdown,
    handler: (ctx) => {
      runs.push(ctx)
      return handler(ctx)
    },
  })
  const worker = createJobWorker(createJobRunner(backend, [job]), { pollIntervalMs: 5 })
  worker.start()
  await vi.waitFor(() => {
    expect(runs).toHaveLength(1)
  })
  return { worker, runs }
}

describe('a worker that stops', () => {
  it('gives back a job its handler left unfinished', async () => {
    const backend = memoryBackend()
    const { jobId } = await backend.enqueue({ name: 'long', input: {} })
    const { worker, runs } = await started(
      backend,
      async ({ signal }) => {
        await untilAborted(signal)
        signal.throwIfAborted()
      },
      true,
    )

    await worker.stop()

    expect(runs[0].signal.reason).toBeInstanceOf(JobWorkerStoppingError)
    expect(await backend.dequeue({})).toMatchObject([{ jobId, attempts: 1 }])
  })

  it('finishes a job whose handler returned after the signal', async () => {
    const backend = memoryBackend()
    await backend.enqueue({ name: 'long', input: {} })
    const { worker } = await started(backend, ({ signal }) => untilAborted(signal), true)

    await worker.stop()

    expect(await backend.dequeue({})).toEqual([])
  })

  it('waits for a job that did not ask to be handed over', async () => {
    const backend = memoryBackend()
    await backend.enqueue({ name: 'long', input: {} })
    let finish = (): void => {}
    const { worker, runs } = await started(
      backend,
      () => new Promise<void>((resolve) => (finish = resolve)),
      false,
    )

    const stopped = worker.stop()
    expect(runs[0].signal.aborted).toBe(false)
    finish()
    await stopped

    expect(await backend.dequeue({})).toEqual([])
  })

  it('gives back the jobs it leased and had not started', async () => {
    const backend = memoryBackend()
    await backend.enqueue({ name: 'long', input: 1 })
    const next = await backend.enqueue({ name: 'long', input: 2 })
    let finish = (): void => {}
    const { worker, runs } = await started(
      backend,
      () => new Promise<void>((resolve) => (finish = resolve)),
      false,
    )

    const stopped = worker.stop()
    finish()
    await stopped

    expect(runs).toHaveLength(1)
    expect(await backend.dequeue({})).toMatchObject([{ jobId: next.jobId, attempts: 1 }])
  })

  it('retries through nack on a backend that cannot release', async () => {
    const backend = memoryBackend()
    const { jobId } = await backend.enqueue({ name: 'long', input: {} })
    Object.defineProperty(backend, 'release', { value: undefined })
    const nack = vi.spyOn(backend, 'nack')
    const { worker } = await started(
      backend,
      async ({ signal }) => {
        await untilAborted(signal)
        signal.throwIfAborted()
      },
      true,
    )
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    await worker.stop()

    expect(nack).toHaveBeenCalledWith(jobId, expect.objectContaining({ retryAfterSeconds: 0 }))
  })
})
