import { randomBytes } from 'node:crypto'

import { PostgresJobBackend } from '../server/jobs/job-backend-postgres.js'
import { createJobRunner } from '../server/jobs/job-runner.js'
import type { JobDefinition } from '../server/jobs/job-types.js'
import type { PoolLike } from '../server/storage/storage-types.js'

export interface CreateTestJobQueueOptions {
  /** Your own `pg` pool on a test database. The kit never ends it. */
  pool: PoolLike
  /** The jobs `drain()` runs. A queued job with no definition here fails, as in production. */
  jobs: readonly JobDefinition[]
}

export interface TestJobQueue {
  /** The backend on this queue's own table: enqueue here, or hand it to the code under test. */
  readonly backend: PostgresJobBackend
  /** The table this queue created, unique to it. */
  readonly tableName: string
  /**
   * Run every job available now, and the jobs those queue, until none is left. A job held by
   * `runAt` or a retry delay stays queued. Returns how many runs there were.
   */
  drain(opts?: { maxRuns?: number }): Promise<number>
  /** Drop the table. Call it in `afterEach` or a `finally`. */
  close(): Promise<void>
}

const DEFAULT_MAX_RUNS = 1000

/**
 * A job queue for testing an app's jobs against a real Postgres: the same `PostgresJobBackend` and
 * runner production uses, on a table of its own, so tests running in parallel do not see each
 * other's jobs.
 *
 * @example
 * ```ts
 * const jobs = await createTestJobQueue({ pool, jobs: [reply] })
 * await jobs.backend.enqueue({ name: 'reply', input: { text: 'hi' } })
 * expect(await jobs.drain()).toBe(1)
 * await jobs.close()
 * ```
 */
export async function createTestJobQueue(opts: CreateTestJobQueueOptions): Promise<TestJobQueue> {
  const tableName = `loopzero_jobs_test_${randomBytes(6).toString('hex')}`
  const backend = new PostgresJobBackend({ pool: opts.pool, tableName })
  await backend.migrate()
  const runner = createJobRunner(backend, opts.jobs)
  return {
    backend,
    tableName,
    async drain({ maxRuns = DEFAULT_MAX_RUNS } = {}) {
      let runs = 0
      for (;;) {
        const ran = await runner.tick()
        if (ran === 0) return runs
        runs += ran
        if (runs >= maxRuns) {
          throw new Error(
            `createTestJobQueue: drain() ran ${String(runs)} jobs and the queue is still not ` +
              'empty. A job probably queues itself every run; raise maxRuns if that is intended.',
          )
        }
      }
    },
    async close() {
      await opts.pool.query(`DROP TABLE IF EXISTS ${tableName}`)
    },
  }
}
