import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { defineJob } from '../../packages/loopzero/src/server/jobs/define-job.js'
import { PostgresJobBackend } from '../../packages/loopzero/src/server/jobs/job-backend-postgres.js'
import { createJobRunner } from '../../packages/loopzero/src/server/jobs/job-runner.js'
import {
  createJobWorker,
  type JobWorker,
} from '../../packages/loopzero/src/server/jobs/job-worker.js'
import type { PoolLike } from '../../packages/loopzero/src/server/storage/storage-types.js'

/**
 * Concurrent leases against a real Postgres queue (getloopscale/loopzero#137). Two workers, each
 * with `concurrency: 2`, drain one table the way two processes of an app would: SKIP LOCKED decides
 * which worker gets which job. A long job holds a slot while the short ones run past it, no job
 * runs twice, and no worker runs more than its bound.
 */

const POSTGRES_URL = process.env.POSTGRES_URL
const TABLE = 'loopzero_jobs_worker_concurrency'
const SHORT_JOBS = 8
const CONCURRENCY = 2

const pgModule = await import(/* @vite-ignore */ 'pg' as string).then(
  (m) => m as { Pool?: unknown; default?: { Pool?: unknown } },
  () => undefined,
)
type Pool = PoolLike & { end(): Promise<void> }

/** A gate the test opens once; every wait on it, before or after, then resolves. */
function gate(): { opened: Promise<void>; open(): void } {
  let open!: () => void
  const opened = new Promise<void>((resolve) => (open = resolve))
  return { opened, open }
}

describe.skipIf(!POSTGRES_URL || pgModule === undefined)(
  'job workers with concurrency over a real Postgres queue',
  () => {
    const pools: Pool[] = []
    const workers: JobWorker[] = []

    const newPool = (): Pool => {
      const PoolCtor = (pgModule!.Pool ?? pgModule!.default?.Pool) as new (config: unknown) => Pool
      const pool = new PoolCtor({ connectionString: POSTGRES_URL, max: 5 })
      pools.push(pool)
      return pool
    }

    beforeAll(async () => {
      const setup = new PostgresJobBackend({ pool: newPool(), tableName: TABLE })
      await setup.migrate()
      await pools[0].query(`DELETE FROM ${TABLE}`)
    })

    afterAll(async () => {
      for (const worker of workers.splice(0)) await worker.stop()
      await pools[0]?.query(`DROP TABLE IF EXISTS ${TABLE}`)
      for (const pool of pools.splice(0)) await pool.end()
    })

    it('runs every job once, short ones past a long one, within each worker bound', async () => {
      const runsByJobId = new Map<string, number>()
      const longStarted = gate()
      const longReleased = gate()
      const shortsReleased = gate()
      const shortsFinished: string[] = []
      const running = [0, 0]
      const mostRunning = [0, 0]

      const record = (jobId: string): void => {
        runsByJobId.set(jobId, (runsByJobId.get(jobId) ?? 0) + 1)
      }
      const workerFor = (index: number): JobWorker => {
        const tracked =
          (body: (jobId: string) => Promise<void>) =>
          async ({ jobId }: { jobId: string }): Promise<void> => {
            record(jobId)
            running[index]++
            mostRunning[index] = Math.max(mostRunning[index], running[index])
            try {
              await body(jobId)
            } finally {
              running[index]--
            }
          }
        const long = defineJob('long', {
          handler: tracked(async () => {
            longStarted.open()
            await longReleased.opened
          }),
        })
        const short = defineJob('short', {
          handler: tracked(async (jobId) => {
            await shortsReleased.opened
            shortsFinished.push(jobId)
          }),
        })
        const backend = new PostgresJobBackend({ pool: newPool(), tableName: TABLE })
        const worker = createJobWorker(createJobRunner(backend, [long, short]), {
          pollIntervalMs: 20,
          concurrency: CONCURRENCY,
        })
        workers.push(worker)
        return worker
      }

      const producer = new PostgresJobBackend({ pool: pools[0], tableName: TABLE })
      const first = workerFor(0)
      const second = workerFor(1)
      first.start()
      second.start()

      await producer.enqueue({ name: 'long', input: {} })
      await longStarted.opened
      for (let n = 0; n < SHORT_JOBS; n++) await producer.enqueue({ name: 'short', input: { n } })

      // Every free slot fills while the long job holds one: 2 + 2 slots, minus the long job.
      await vi.waitFor(
        () => {
          expect(running[0] + running[1]).toBe(CONCURRENCY * 2)
        },
        { timeout: 10_000 },
      )
      shortsReleased.open()
      await vi.waitFor(
        () => {
          expect(shortsFinished).toHaveLength(SHORT_JOBS)
        },
        { timeout: 10_000 },
      )
      expect(running[0] + running[1]).toBe(1)

      longReleased.open()
      await Promise.all(workers.splice(0).map((worker) => worker.stop()))

      expect(runsByJobId.size).toBe(SHORT_JOBS + 1)
      expect([...runsByJobId.values()].every((runs) => runs === 1)).toBe(true)
      expect(Math.max(...mostRunning)).toBeLessThanOrEqual(CONCURRENCY)
      const { rows } = await pools[0].query<{ n: string }>(`SELECT count(*) AS n FROM ${TABLE}`)
      expect(Number(rows[0].n)).toBe(0)
    })
  },
)
