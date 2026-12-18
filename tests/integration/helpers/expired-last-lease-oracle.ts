import { expect } from 'vitest'

import type {
  JobBackend,
  JobExpiredOnLastLease,
} from '../../../packages/loopzero/src/server/jobs/job-backend.js'

/** Lets a clock with millisecond resolution move past a lease taken with `lockSeconds: 0`. */
export function afterTheLeaseExpires(): Promise<void> {
  return new Promise((done) => setTimeout(done, 5))
}

/** What a backend kept about a job, read by the caller in the backend's own terms. */
export interface FailedJobRecord {
  /** The job is recorded as failed (Postgres: `failed_at` set; memory: dropped with a warning). */
  failed: boolean
  /** The reason recorded with the failure, when the backend keeps one. */
  lastError?: string
}

export interface ExpiredLastLeaseOracleInput {
  backend: JobBackend
  /** Reads what the backend kept about `jobId` after the dequeue that found its lease expired. */
  readFailure: (jobId: string) => Promise<FailedJobRecord>
}

/**
 * The shared contract for a lease that expires on a job's last attempt: the worker that held it
 * stopped (a crash, an out-of-memory abort, a lease that lapsed) without `ack` or `nack`, so only
 * `dequeue` can see that no attempt is left. It must fail the job, not lease it again past
 * `maxAttempts` (getloopscale/loopzero#11, getloopscale/loopzero#24).
 *
 * A `lockSeconds` of 0 makes each lease expire at once; the oracle then waits a few milliseconds so
 * a clock with millisecond resolution has moved past it before the next `dequeue`.
 */
export async function assertExpiredLastLeaseFailsTheJob({
  backend,
  readFailure,
}: ExpiredLastLeaseOracleInput): Promise<void> {
  const { jobId } = await backend.enqueue({ name: 'crashes', input: {}, maxAttempts: 1 })

  const first = await backend.dequeue({ batchSize: 1, lockSeconds: 0 })
  expect(
    first.map((l) => [l.jobId, l.attempts]),
    'the first dequeue leases attempt 1',
  ).toEqual([[jobId, 1]])
  await afterTheLeaseExpires()

  const reported: JobExpiredOnLastLease[] = []
  const second = await backend.dequeue({
    batchSize: 10,
    lockSeconds: 0,
    onExpiredLastLease: (job) => reported.push(job),
  })
  expect(
    second.map((l) => l.attempts),
    'a job whose lease expired on its last attempt is not leased again',
  ).toEqual([])
  expect(
    reported.map((job) => [job.jobId, job.name, job.attempts]),
    'dequeue reports the job it failed, so the runner can call onFailed',
  ).toEqual([[jobId, 'crashes', 1]])
  expect(reported[0].error).toMatch(/lease expired/)

  const record = await readFailure(jobId)
  expect(record.failed, 'the job is recorded as failed').toBe(true)
  if (record.lastError !== undefined) expect(record.lastError).toMatch(/lease expired/)

  expect(
    await backend.dequeue({ batchSize: 10, lockSeconds: 0 }),
    'nor on a later dequeue',
  ).toEqual([])
}

/**
 * The ceiling `dequeue` applies is the definition's, passed by the runner in `maxAttemptsByName`,
 * over the value stored at enqueue (1 for every job the queue client writes,
 * getloopscale/loopzero#1013). With a ceiling of 2, the first expired lease is retried and the
 * second one fails the job.
 */
export async function assertExpiredLeaseIsRetriedUpToTheDefinitionCeiling({
  backend,
  readFailure,
}: ExpiredLastLeaseOracleInput): Promise<void> {
  const { jobId } = await backend.enqueue({ name: 'crashes', input: {} })
  const ceilings = { crashes: 2 }

  const first = await backend.dequeue({ batchSize: 1, lockSeconds: 0, maxAttemptsByName: ceilings })
  expect(
    first.map((l) => l.attempts),
    'attempt 1 is leased',
  ).toEqual([1])
  await afterTheLeaseExpires()

  const second = await backend.dequeue({
    batchSize: 1,
    lockSeconds: 0,
    maxAttemptsByName: ceilings,
  })
  expect(
    second.map((l) => l.attempts),
    'attempt 2 is leased: the definition allows two',
  ).toEqual([2])
  await afterTheLeaseExpires()

  const third = await backend.dequeue({ batchSize: 1, lockSeconds: 0, maxAttemptsByName: ceilings })
  expect(third, 'no third lease after the second one expired').toEqual([])
  expect((await readFailure(jobId)).failed, 'the job is recorded as failed').toBe(true)
}
