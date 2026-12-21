import { afterEach, describe, expect, it, vi } from 'vitest'

import { defineJob } from '../../packages/loopzero/src/server/jobs/define-job.js'
import { InMemoryJobBackend } from '../../packages/loopzero/src/server/jobs/job-backend-memory.js'
import { createJobRunner } from '../../packages/loopzero/src/server/jobs/job-runner.js'
import {
  createJobWorker,
  type JobWorker,
} from '../../packages/loopzero/src/server/jobs/job-worker.js'

/**
 * The worker ran one lease at a time, so a job that took an hour held the only slot for an hour
 * and a job a person was waiting on sat unleased behind it (getloopscale/loopzero#137).
 * `concurrency` is how many leases run at once; the worker leases only what it can start.
 */

const backends: InMemoryJobBackend[] = []
let worker: JobWorker | undefined

afterEach(async () => {
  await worker?.stop()
  worker = undefined
  for (const backend of backends.splice(0)) backend.destroy()
  vi.restoreAllMocks()
})

function memoryBackend(): InMemoryJobBackend {
  const backend = new InMemoryJobBackend()
  backends.push(backend)
  return backend
}

/** A job whose runs block until the test releases them, counting how many run at once. */
function gatedJob(name: string) {
  const gates: (() => void)[] = []
  const finished: unknown[] = []
  const state = { running: 0, maxRunning: 0 }
  const job = defineJob(name, {
    handler: async ({ input }) => {
      state.running++
      state.maxRunning = Math.max(state.maxRunning, state.running)
      await new Promise<void>((resolve) => gates.push(resolve))
      state.running--
      finished.push(input)
    },
  })
  return { job, gates, finished, state }
}

describe('createJobWorker with concurrency', () => {
  it('runs a short job while a long one holds a slot', async () => {
    const backend = memoryBackend()
    const slow = gatedJob('slow')
    const fastRan: unknown[] = []
    const fast = defineJob('fast', {
      handler: ({ input }) => {
        fastRan.push(input)
      },
    })
    worker = createJobWorker(createJobRunner(backend, [slow.job, fast]), {
      pollIntervalMs: 5,
      concurrency: 2,
    })
    worker.start()

    await backend.enqueue({ name: 'slow', input: { film: 1 } })
    await vi.waitFor(() => {
      expect(slow.gates).toHaveLength(1)
    })
    await backend.enqueue({ name: 'fast', input: { post: 1 } })

    await vi.waitFor(() => {
      expect(fastRan).toEqual([{ post: 1 }])
    })
    expect(slow.finished).toEqual([])
    slow.gates[0]()
    await vi.waitFor(() => {
      expect(slow.finished).toEqual([{ film: 1 }])
    })
  })

  it('never runs more jobs at once than concurrency, and leases no more than it can start', async () => {
    const backend = memoryBackend()
    const dequeue = vi.spyOn(backend, 'dequeue')
    const gated = gatedJob('work')
    for (let n = 0; n < 5; n++) await backend.enqueue({ name: 'work', input: n })
    worker = createJobWorker(createJobRunner(backend, [gated.job]), {
      pollIntervalMs: 5,
      batchSize: 10,
      concurrency: 2,
    })
    worker.start()

    for (let released = 0; released < 5; released++) {
      await vi.waitFor(() => {
        expect(gated.gates.length).toBeGreaterThan(released)
      })
      gated.gates[released]()
    }
    await vi.waitFor(() => {
      expect(gated.finished).toHaveLength(5)
    })

    expect(gated.state.maxRunning).toBe(2)
    for (const [opts] of dequeue.mock.calls) expect(opts.batchSize).toBeLessThanOrEqual(2)
  })

  it('runs one job at a time unless the app asks for more', async () => {
    const backend = memoryBackend()
    const gated = gatedJob('work')
    for (let n = 0; n < 3; n++) await backend.enqueue({ name: 'work', input: n })
    worker = createJobWorker(createJobRunner(backend, [gated.job]), { pollIntervalMs: 5 })
    worker.start()

    for (let released = 0; released < 3; released++) {
      await vi.waitFor(() => {
        expect(gated.gates.length).toBeGreaterThan(released)
      })
      gated.gates[released]()
    }
    await vi.waitFor(() => {
      expect(gated.finished).toHaveLength(3)
    })
    expect(gated.state.maxRunning).toBe(1)
  })

  it('stop waits for every job in flight and acks each one', async () => {
    const backend = memoryBackend()
    const gated = gatedJob('work')
    await backend.enqueue({ name: 'work', input: 'a' })
    await backend.enqueue({ name: 'work', input: 'b' })
    worker = createJobWorker(createJobRunner(backend, [gated.job]), {
      pollIntervalMs: 5,
      concurrency: 2,
    })
    worker.start()
    await vi.waitFor(() => {
      expect(gated.gates).toHaveLength(2)
    })

    let stopped = false
    const stopping = worker.stop().then(() => (stopped = true))
    gated.gates[0]()
    await vi.waitFor(() => {
      expect(gated.finished).toHaveLength(1)
    })
    expect(stopped).toBe(false)
    gated.gates[1]()
    await stopping
    worker = undefined

    expect(gated.finished).toHaveLength(2)
    expect(await backend.dequeue({})).toEqual([])
  })

  it('rejects a concurrency that is not a positive integer', () => {
    const runner = createJobRunner(memoryBackend(), [])
    expect(() => createJobWorker(runner, { concurrency: 0 })).toThrow(/concurrency/)
    expect(() => createJobWorker(runner, { concurrency: 1.5 })).toThrow(/concurrency/)
  })
})
