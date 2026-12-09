import { expect } from 'vitest'

import { defineJob } from '../../../packages/loopzero/src/server/jobs/define-job.js'
import {
  RetryLaterError,
  type JobBackend,
} from '../../../packages/loopzero/src/server/jobs/job-backend.js'
import { createJobRunner } from '../../../packages/loopzero/src/server/jobs/job-runner.js'

/**
 * Contracts an always-on agent needs from a job backend: a job that waits for a given time, one run
 * at a time per conversation, a platform event id that stays deduplicated after its job finished,
 * the pending messages of one conversation taken together, and a long turn that keeps its lease.
 * Each assertion runs against every first-party backend.
 */

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

const names = (leases: { input: unknown }[]): string[] =>
  leases.map((l) => (l.input as { text: string }).text).sort((a, b) => a.localeCompare(b))

export async function assertRunAtHoldsTheJobUntilThatTime(backend: JobBackend): Promise<void> {
  await backend.enqueue({
    name: 'remind',
    input: { text: 'check back' },
    runAt: new Date(Date.now() + 1500),
  })
  expect(await backend.dequeue({ batchSize: 10 })).toHaveLength(0)
  await sleep(1700)
  const leases = await backend.dequeue({ batchSize: 10 })
  expect(names(leases)).toEqual(['check back'])
}

export async function assertOneRunAtATimePerConcurrencyKey(backend: JobBackend): Promise<void> {
  await backend.enqueue({ name: 'reply', input: { text: 'a1' }, concurrencyKey: 'chat-a' })
  await backend.enqueue({ name: 'reply', input: { text: 'a2' }, concurrencyKey: 'chat-a' })
  await backend.enqueue({ name: 'reply', input: { text: 'b1' }, concurrencyKey: 'chat-b' })

  const first = await backend.dequeue({ batchSize: 10, lockSeconds: 60 })
  expect(names(first)).toEqual(['a1', 'b1'])
  // a2 waits while a1 runs, whatever the batch size.
  expect(await backend.dequeue({ batchSize: 10, lockSeconds: 60 })).toHaveLength(0)

  const a1 = first.find((l) => (l.input as { text: string }).text === 'a1')!
  await backend.ack(a1.jobId, { leaseToken: a1.leaseToken })
  expect(names(await backend.dequeue({ batchSize: 10, lockSeconds: 60 }))).toEqual(['a2'])
}

export async function assertConcurrentWorkersNeverRunOneKeyTwice(
  backend: JobBackend,
): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await backend.enqueue({ name: 'reply', input: { text: `m${String(i)}` }, concurrencyKey: 'k' })
  }
  let running = 0
  let most = 0
  let done = 0
  const worker = async (): Promise<void> => {
    while (done < 6) {
      const [lease] = await backend.dequeue({ batchSize: 1, lockSeconds: 60 })
      if (!lease) {
        await sleep(5)
        continue
      }
      running++
      most = Math.max(most, running)
      await sleep(20)
      running--
      await backend.ack(lease.jobId, { leaseToken: lease.leaseToken })
      done++
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()])
  expect(done).toBe(6)
  expect(most).toBe(1)
}

export async function assertKeptKeyDeduplicatesAfterTheJobFinished(
  backend: JobBackend,
): Promise<void> {
  const event = { name: 'reply', input: { text: 'hi' }, idempotencyKey: 'evt-1' }
  const { jobId } = await backend.enqueue({ ...event, keepKeyForSeconds: 3600 })
  const [lease] = await backend.dequeue({ batchSize: 1 })
  await backend.ack(lease.jobId, { leaseToken: lease.leaseToken })

  // The platform delivers the same event again after the job finished.
  const again = await backend.enqueue({ ...event, keepKeyForSeconds: 3600 })
  expect(again.jobId).toBe(jobId)
  expect(await backend.dequeue({ batchSize: 10 })).toHaveLength(0)
}

export async function assertBatchTakesThePendingJobsOfTheKeyTogether(
  backend: JobBackend,
): Promise<void> {
  for (const text of ['one', 'two', 'three']) {
    await backend.enqueue({ name: 'reply', input: { text }, concurrencyKey: 'chat' })
  }
  await backend.enqueue({ name: 'reply', input: { text: 'other' }, concurrencyKey: 'elsewhere' })

  const leases = await backend.dequeue({ batchSize: 10, batchByName: { reply: 10 } })
  const chat = leases.find((l) => (l.input as { text: string }).text === 'one')!
  expect(chat.batch?.map((b) => (b.input as { text: string }).text)).toEqual([
    'one',
    'two',
    'three',
  ])
  expect(leases).toHaveLength(2)

  await backend.ack(chat.jobId, { leaseToken: chat.leaseToken })
  const rest = await backend.dequeue({ batchSize: 10, batchByName: { reply: 10 } })
  expect(rest).toHaveLength(0)
}

export async function assertSettleWaitsForTheBurstToEnd(backend: JobBackend): Promise<void> {
  const settle = { seconds: 1 }
  await backend.enqueue({ name: 'reply', input: { text: 'one' }, concurrencyKey: 'chat', settle })
  await sleep(600)
  await backend.enqueue({ name: 'reply', input: { text: 'two' }, concurrencyKey: 'chat', settle })
  await sleep(600)

  // 1.2 s after the first message: it would be due, but the second one moved the burst on.
  expect(await backend.dequeue({ batchSize: 10, batchByName: { reply: 10 } })).toHaveLength(0)
  await sleep(700)
  const leases = await backend.dequeue({ batchSize: 10, batchByName: { reply: 10 } })

  expect(leases).toHaveLength(1)
  expect(leases[0]!.batch?.map((b) => (b.input as { text: string }).text)).toEqual(['one', 'two'])
}

export async function assertSettleNeverHoldsAJobPastItsMax(backend: JobBackend): Promise<void> {
  const settle = { seconds: 1, maxSeconds: 1.5 }
  await backend.enqueue({ name: 'reply', input: { text: 'one' }, concurrencyKey: 'chat', settle })
  await sleep(800)
  await backend.enqueue({ name: 'reply', input: { text: 'two' }, concurrencyKey: 'chat', settle })
  await sleep(400)

  // 1.2 s in: the second message holds the first.
  expect(await backend.dequeue({ batchSize: 10, batchByName: { reply: 10 } })).toHaveLength(0)
  await sleep(500)
  // 1.7 s in: the second message would hold the first until 1.8 s, but 1.5 s is its limit.
  const leases = await backend.dequeue({ batchSize: 10, batchByName: { reply: 10 } })
  expect(names(leases)).toEqual(['one'])
}

export async function assertSettleNeedsAConcurrencyKey(backend: JobBackend): Promise<void> {
  await expect(
    backend.enqueue({ name: 'reply', input: { text: 'one' }, settle: { seconds: 1 } }),
  ).rejects.toThrow(/concurrencyKey/)
}

export async function assertARetriedBatchComesBackWhole(backend: JobBackend): Promise<void> {
  for (const text of ['one', 'two']) {
    await backend.enqueue({
      name: 'reply',
      input: { text },
      concurrencyKey: 'chat',
      maxAttempts: 2,
    })
  }
  const [lease] = await backend.dequeue({ batchSize: 10, batchByName: { reply: 10 } })
  await backend.nack(lease.jobId, { error: 'boom', leaseToken: lease.leaseToken, maxAttempts: 2 })
  await sleep(2100)
  const [again] = await backend.dequeue({ batchSize: 10, batchByName: { reply: 10 } })
  expect(again.batch?.map((b) => (b.input as { text: string }).text)).toEqual(['one', 'two'])
}

export async function assertRunnerHandsTheBatchToTheHandler(backend: JobBackend): Promise<void> {
  const seen: string[][] = []
  const reply = defineJob('reply', {
    batch: { max: 10 },
    handler({ inputs }) {
      seen.push(inputs.map((i) => (i as { text: string }).text))
    },
  })
  for (const text of ['one', 'two', 'three']) {
    await backend.enqueue({ name: 'reply', input: { text }, concurrencyKey: 'chat' })
  }
  const runner = createJobRunner(backend, [reply])
  expect(await runner.tick()).toBe(1)
  expect(seen).toEqual([['one', 'two', 'three']])
  expect(await runner.tick()).toBe(0)
}

export async function assertALongTurnKeepsItsLease(backend: JobBackend): Promise<void> {
  let runs = 0
  let aborted = false
  const turn = defineJob('turn', {
    maxRunSeconds: 30,
    async handler({ signal }) {
      runs++
      await sleep(3500)
      aborted = signal.aborted
    },
  })
  await backend.enqueue({ name: 'turn', input: {} })
  const holder = createJobRunner(backend, [turn])
  const other = createJobRunner(backend, [turn])
  const holding = holder.tick({ lockSeconds: 1 })
  // Another worker polls while the turn runs past three of its one-second leases.
  let stolen = 0
  for (let i = 0; i < 6; i++) {
    await sleep(500)
    stolen += await other.tick({ lockSeconds: 1 })
  }
  await holding
  expect(stolen).toBe(0)
  expect(runs).toBe(1)
  expect(aborted).toBe(false)
}

export async function assertATurnPastMaxRunSecondsIsAborted(backend: JobBackend): Promise<void> {
  let aborted = false
  const turn = defineJob('turn', {
    maxRunSeconds: 1,
    async handler({ signal }) {
      await sleep(2500)
      aborted = signal.aborted
    },
  })
  await backend.enqueue({ name: 'turn', input: {} })
  await createJobRunner(backend, [turn]).tick({ lockSeconds: 30 })
  expect(aborted).toBe(true)
}

export async function assertAHandlerCanAskToBeRetriedLater(backend: JobBackend): Promise<void> {
  let runs = 0
  const send = defineJob('send', {
    maxAttempts: 3,
    handler() {
      runs++
      // A platform answered 429 with Retry-After: the gateway throws an error carrying the wait,
      // without importing loopzero.
      if (runs === 1) throw Object.assign(new Error('rate limited'), { retryAfterSeconds: 1.5 })
    },
  })
  await backend.enqueue({ name: 'send', input: {} })
  const runner = createJobRunner(backend, [send])
  expect(await runner.tick()).toBe(1)
  await sleep(500)
  expect(await runner.tick()).toBe(0)
  await sleep(1300)
  expect(await runner.tick()).toBe(1)
  expect(runs).toBe(2)
}

export async function assertRetryLaterErrorCarriesTheWait(backend: JobBackend): Promise<void> {
  let runs = 0
  const send = defineJob('send', {
    maxAttempts: 3,
    handler() {
      runs++
      if (runs === 1) throw new RetryLaterError('rate limited', 1.5)
    },
  })
  await backend.enqueue({ name: 'send', input: {} })
  const runner = createJobRunner(backend, [send])
  await runner.tick()
  await sleep(500)
  expect(await runner.tick()).toBe(0)
}

export async function assertAnErrorMarkedNonRetryableIsNotRetried(
  backend: JobBackend,
): Promise<void> {
  let runs = 0
  const send = defineJob('send', {
    maxAttempts: 3,
    handler() {
      runs++
      // A gateway refusal (the bot was removed from the channel), thrown without importing loopzero.
      throw Object.assign(new Error('permission denied'), { nonRetryable: true })
    },
  })
  await backend.enqueue({ name: 'send', input: {} })
  const runner = createJobRunner(backend, [send])
  await runner.tick()
  await sleep(2100)
  expect(await runner.tick()).toBe(0)
  expect(runs).toBe(1)
}
