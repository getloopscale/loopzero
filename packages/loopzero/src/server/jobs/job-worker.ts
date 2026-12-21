import { createLogger } from '../observability/logger.js'

import type { JobLease } from './job-backend.js'
import type { JobRunner } from './job-runner.js'

/**
 * The loop that drains a job backend: it leases jobs through `JobRunner.lease()` and runs each
 * with `JobRunner.run()`.
 *
 * `JobRunner.tick()` runs one dequeue-and-dispatch cycle and left the loop to its caller, and
 * `loopzero start` never wrote one, so jobs were enqueued into a backend nothing drained
 * (getloopscale/loopzero#1010). This is that loop, shared by `loopzero start`, `loopzero dev` and
 * anyone running a worker process of their own:
 *
 * - up to `concurrency` jobs run at once, each on its own lease, renewed on its own (see
 *   `watchLease`). The worker leases only as many jobs as it has free slots, so no leased job
 *   waits in memory while its lease runs out and another worker takes it: a job is never run
 *   twice because this process was busy (getloopscale/loopzero#137);
 * - a poll that leased jobs is followed by another at once while slots are free, so a backlog
 *   drains at full speed; with every slot busy, the worker polls again as soon as a run finishes;
 * - an empty poll waits `pollIntervalMs` before asking again;
 * - a poll that throws (the database is down) is logged and retried with exponential backoff
 *   capped at `maxErrorBackoffMs`, so an outage neither kills the process nor spins;
 * - `stop()` stops leasing, lets every job in flight finish (it is acked or nacked), or hands it
 *   to another worker when it declares `handOffOnShutdown`, and resolves once all of them have.
 *   A wait in progress is cut short.
 */
export interface JobWorkerOptions {
  /** Wait after a poll that leased nothing. Default 1000 ms. */
  pollIntervalMs?: number
  /**
   * Most jobs leased per poll. A poll never leases more than the free slots of `concurrency`.
   * Default 10.
   */
  batchSize?: number
  /**
   * How many jobs run at once in this process. Default 1: jobs run one at a time, as they always
   * did, because handlers written for that may share in-process state or need the whole machine
   * (a video render). Raise it so a short job does not wait behind a long one; every handler then
   * has to be safe to run beside any other.
   */
  concurrency?: number
  /** Lease duration per job, passed to `lease()` and `run()`. Default 30 s. */
  lockSeconds?: number
  /** Ceiling of the backoff after consecutive failed polls. Default 30 000 ms. */
  maxErrorBackoffMs?: number
}

export interface JobWorker {
  /** Start polling. A second call is a no-op. */
  start(): void
  /** Stop polling; resolves once every job in flight has finished or been handed back. */
  stop(): Promise<void>
}

/** `concurrency` was not a positive integer; nothing could run, or the bound would be fractional. */
export class InvalidJobWorkerConcurrencyError extends Error {
  readonly code = 'INVALID_JOB_WORKER_CONCURRENCY'
  constructor(value: number) {
    super(`Job worker concurrency must be a positive integer, got ${String(value)}`)
    this.name = 'InvalidJobWorkerConcurrencyError'
  }
}

const workerLogger = createLogger({ context: { component: 'loopzero:jobs:worker' } })

export function createJobWorker(runner: JobRunner, options: JobWorkerOptions = {}): JobWorker {
  const pollIntervalMs = options.pollIntervalMs ?? 1000
  const maxErrorBackoffMs = options.maxErrorBackoffMs ?? 30_000
  const batchSize = options.batchSize ?? 10
  const lockSeconds = options.lockSeconds ?? 30
  const concurrency = options.concurrency ?? 1
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new InvalidJobWorkerConcurrencyError(concurrency)
  }

  let running = false
  let stopping = new AbortController()
  let loop: Promise<void> | undefined
  let wake: (() => void) | undefined
  const inFlight = new Set<Promise<void>>()

  /** Resolves after `ms`, or earlier on `wake()`; without `ms`, only on `wake()`. */
  const wait = (ms?: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = ms === undefined ? undefined : setTimeout(done, ms)
      function done(): void {
        clearTimeout(timer)
        wake = undefined
        resolve()
      }
      wake = done
    })

  /** Run one lease in a free slot; the slot frees, and the loop wakes, once its outcome is written. */
  const dispatch = (lease: JobLease, signal: AbortSignal): void => {
    const settled = runner
      .run(lease, { lockSeconds, stopping: signal })
      .catch((err: unknown) => {
        // The outcome could not be written (the database went away mid-run). The lease runs out and
        // the backend decides the job's next attempt, as it would for a worker that died.
        workerLogger.error('job outcome could not be written; its lease will expire', {
          jobId: lease.jobId,
          job: lease.name,
          attempt: lease.attempts,
          error: err instanceof Error ? err.message : String(err),
        })
      })
      .finally(() => {
        inFlight.delete(settled)
        wake?.()
      })
    inFlight.add(settled)
  }

  const run = async (signal: AbortSignal): Promise<void> => {
    let failures = 0
    while (running) {
      const free = concurrency - inFlight.size
      if (free === 0) {
        await wait()
        continue
      }
      try {
        const leases = await runner.lease({ batchSize: Math.min(batchSize, free), lockSeconds })
        failures = 0
        for (const lease of leases) dispatch(lease, signal)
        if (leases.length > 0) continue
        await wait(pollIntervalMs)
      } catch (err) {
        failures++
        const delayMs = Math.min(pollIntervalMs * 2 ** failures, maxErrorBackoffMs)
        workerLogger.error('job worker poll failed; retrying', {
          error: err instanceof Error ? err.message : String(err),
          consecutiveFailures: failures,
          retryInMs: delayMs,
        })
        await wait(delayMs)
      }
    }
    while (inFlight.size > 0) await Promise.all(inFlight)
  }

  return {
    start() {
      if (running) return
      running = true
      stopping = new AbortController()
      loop = run(stopping.signal)
    },
    async stop() {
      running = false
      stopping.abort()
      wake?.()
      await loop
      loop = undefined
    },
  }
}
