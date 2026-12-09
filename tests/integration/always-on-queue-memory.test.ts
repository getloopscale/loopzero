import { afterEach, beforeEach, describe, it } from 'vitest'

import { InMemoryJobBackend } from '../../packages/loopzero/src/server/jobs/job-backend-memory.js'
import {
  assertALongTurnKeepsItsLease,
  assertAHandlerCanAskToBeRetriedLater,
  assertAnErrorMarkedNonRetryableIsNotRetried,
  assertARetriedBatchComesBackWhole,
  assertRetryLaterErrorCarriesTheWait,
  assertATurnPastMaxRunSecondsIsAborted,
  assertBatchTakesThePendingJobsOfTheKeyTogether,
  assertSettleNeedsAConcurrencyKey,
  assertSettleNeverHoldsAJobPastItsMax,
  assertSettleWaitsForTheBurstToEnd,
  assertConcurrentWorkersNeverRunOneKeyTwice,
  assertKeptKeyDeduplicatesAfterTheJobFinished,
  assertOneRunAtATimePerConcurrencyKey,
  assertRunAtHoldsTheJobUntilThatTime,
  assertRunnerHandsTheBatchToTheHandler,
} from './helpers/always-on-queue-oracle.js'

// The same contracts run against a real Postgres in job-backend-postgres-real.test.ts.
describe('memory backend: the queue an always-on agent runs on', () => {
  let backend: InMemoryJobBackend

  beforeEach(() => {
    backend = new InMemoryJobBackend()
  })

  afterEach(() => {
    backend.destroy()
  })

  it('holds a job enqueued with runAt until that time', () =>
    assertRunAtHoldsTheJobUntilThatTime(backend))
  it('runs one job at a time per concurrency key', () =>
    assertOneRunAtATimePerConcurrencyKey(backend))
  it('never runs one key twice at once across workers', () =>
    assertConcurrentWorkersNeverRunOneKeyTwice(backend))
  it('keeps an idempotency key after the job finished when asked to', () =>
    assertKeptKeyDeduplicatesAfterTheJobFinished(backend))
  it('takes the pending jobs of one key together', () =>
    assertBatchTakesThePendingJobsOfTheKeyTogether(backend))
  it('waits for a burst of one key to end before leasing it', () =>
    assertSettleWaitsForTheBurstToEnd(backend))
  it('never holds a settling job past its max', () => assertSettleNeverHoldsAJobPastItsMax(backend))
  it('refuses settle without a concurrency key', () => assertSettleNeedsAConcurrencyKey(backend))
  it('brings a retried batch back whole', () => assertARetriedBatchComesBackWhole(backend), 10_000)
  it('hands the whole batch to the handler', () => assertRunnerHandsTheBatchToTheHandler(backend))
  it(
    'keeps the lease of a turn that runs longer than it',
    () => assertALongTurnKeepsItsLease(backend),
    10_000,
  )
  it(
    'aborts a turn that runs past maxRunSeconds',
    () => assertATurnPastMaxRunSecondsIsAborted(backend),
    10_000,
  )
  it(
    'retries a job after the wait its handler asked for',
    () => assertAHandlerCanAskToBeRetriedLater(backend),
    10_000,
  )
  it('reads the wait from RetryLaterError', () => assertRetryLaterErrorCarriesTheWait(backend))
  it(
    'does not retry an error marked nonRetryable',
    () => assertAnErrorMarkedNonRetryableIsNotRetried(backend),
    10_000,
  )
})
