import { randomUUID } from 'node:crypto'

import { fn, Workflow } from 'loopzero-sdk/workflow'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { JobLeaseLostError } from '../../packages/loopzero/src/server/jobs/job-backend.js'
import type { JobBackend } from '../../packages/loopzero/src/server/jobs/job-backend.js'
import { InMemoryJobBackend } from '../../packages/loopzero/src/server/jobs/job-backend-memory.js'
import { PostgresJobBackend } from '../../packages/loopzero/src/server/jobs/job-backend-postgres.js'
import { createJobRunner } from '../../packages/loopzero/src/server/jobs/job-runner.js'
import type { JobDefinition } from '../../packages/loopzero/src/server/jobs/job-types.js'
import { createJobWorker } from '../../packages/loopzero/src/server/jobs/job-worker.js'
import { defineWorkflowJob } from '../../packages/loopzero/src/server/jobs/workflow-job.js'

/**
 * A deploy stops one worker in the middle of a workflow step and another worker finishes the run.
 * The workers share a job table; the lock of 60 seconds is longer than the test, so the second
 * worker can only get the job because the first one gave it back.
 */

const POSTGRES_URL = process.env.POSTGRES_URL
const LOCK_SECONDS = 60
const WAIT = { timeout: 10_000 }

interface Pool {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the shape `PoolLike` declares
  query<R>(sql: string, params?: unknown[]): Promise<{ rows: R[] }>
  connect(): Promise<never>
  end(): Promise<void>
}

interface Shared {
  /** The backend as one more worker process opens it. */
  connect(): Promise<JobBackend>
  close(): Promise<void>
}

function memory(): Shared {
  const backend = new InMemoryJobBackend()
  return {
    connect: () => Promise.resolve(backend),
    close: () => Promise.resolve(backend.destroy()),
  }
}

function postgres(): Shared {
  const tableName = `jobs_handoff_${randomUUID().slice(0, 8)}`
  const pools: Pool[] = []
  return {
    async connect() {
      const pg = (await import('pg' as string)) as {
        default: { Pool: new (opts: { connectionString?: string }) => Pool }
      }
      const pool = new pg.default.Pool({ connectionString: POSTGRES_URL })
      pools.push(pool)
      const backend = new PostgresJobBackend({ pool, tableName })
      await backend.migrate()
      return backend
    },
    async close() {
      await pools[0]?.query(`DROP TABLE IF EXISTS ${tableName}`)
      await Promise.all(pools.map((pool) => pool.end()))
    },
  }
}

const backends = [
  { name: 'memory', open: memory, skip: false },
  { name: 'postgres', open: postgres, skip: !POSTGRES_URL },
]

for (const { name, open, skip } of backends) {
  describe.skipIf(skip)(`a workflow job on the ${name} backend`, () => {
    let shared: Shared
    beforeEach(() => {
      shared = open()
    })
    afterEach(() => shared.close())

    it('a workflow step interrupted by shutdown completes on another worker exactly once', async () => {
      const [first, second] = [await shared.connect(), await shared.connect()]
      const calls: string[] = []
      const job = (worker: string) =>
        defineWorkflowJob<string>('deploy', {
          workflow: Workflow.create<string, string>({
            name: 'deploy',
            persistence: { backend: 'memory', durability: 'step' },
          })
            .then<string>(
              fn<string, string>('build', (input) => {
                calls.push(`${worker}:build`)
                return `${input}>build`
              }),
            )
            .then<string>(
              fn<string, string>('ship', async (input, ctx) => {
                calls.push(`${worker}:ship`)
                if (worker === 'a') {
                  await new Promise((_, reject) => {
                    ctx.signal.addEventListener('abort', () => {
                      reject(new Error('stopped before shipping'))
                    })
                  })
                }
                calls.push(`shipped ${input}`)
                return input
              }),
            )
            .commit(),
          maxAttempts: 1,
        }) as JobDefinition
      const stopping = createJobWorker(createJobRunner(first, [job('a')]), {
        pollIntervalMs: 10,
        lockSeconds: LOCK_SECONDS,
      })
      stopping.start()
      await first.enqueue({ name: 'deploy', input: 'v1' })
      await vi.waitFor(() => {
        expect(calls).toEqual(['a:build', 'a:ship'])
      }, WAIT)

      await stopping.stop()
      const taking = createJobWorker(createJobRunner(second, [job('b')]), {
        pollIntervalMs: 10,
        lockSeconds: LOCK_SECONDS,
      })
      taking.start()
      await vi.waitFor(() => {
        expect(calls).toContain('shipped v1>build')
      }, WAIT)
      await taking.stop()

      expect(calls).toEqual(['a:build', 'a:ship', 'b:ship', 'shipped v1>build'])
      expect(await second.dequeue({ lockSeconds: 1 })).toEqual([])
    })

    it('gives a released job to the next worker without counting the attempt', async () => {
      const backend = await shared.connect()
      await backend.enqueue({ name: 'plain', input: {}, maxAttempts: 1 })
      const [held] = await backend.dequeue({ lockSeconds: LOCK_SECONDS })

      await backend.release?.(held.jobId, { leaseToken: held.leaseToken })
      const [again] = await backend.dequeue({ lockSeconds: LOCK_SECONDS })

      expect([again.jobId, again.attempts]).toEqual([held.jobId, 1])
      await expect(
        backend.release?.(held.jobId, { leaseToken: held.leaseToken }),
      ).rejects.toBeInstanceOf(JobLeaseLostError)
      await backend.ack(again.jobId, { leaseToken: again.leaseToken })
    })
  })
}
