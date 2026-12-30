import { createLogger } from '../observability/logger.js'
import {
  extractTraceContext,
  generateNewTraceContext,
  newSpanId,
} from '../observability/trace-context-propagation.js'

import {
  type JobBackend,
  JobLeaseExtensionUnsupportedError,
  type JobExpiredOnLastLease,
  type JobLease,
  JobWorkerStoppingError,
  JobLeaseLostError,
  isNonRetryable,
  retryAfterSecondsOf,
} from './job-backend.js'
import type { JobContext, JobDefinition, JobFailure } from './job-types.js'
import { type LeaseWatch, watchLease } from './lease-heartbeat.js'
import { createHandlerQueue } from './queue-client.js'
import { retryUntil } from './retry-until.js'

/**
 * Job runner — pulls leases from a backend and invokes the matching
 * handler. Each invocation wires up `JobContext` with:
 *   - `traceId` extracted from the lease's `traceparent` header (W3C
 *     Trace Context per R0.5.9), OR a fresh generated trace_id when
 *     the upstream had no traceparent OR it was malformed.
 *   - `attempt` from the lease.
 *   - `signal` that aborts when the lease times out.
 *
 * `tick()` runs one dequeue+dispatch cycle and returns when all leases
 * have been ack'd or nack'd. `createJobWorker` (`job-worker.ts`) is the loop
 * around `lease()` and `run()`, with a bound on the runs in flight, idle
 * polling and error backoff; `loopzero start` and `loopzero dev` run one.
 *
 * EC-6 (trace continuity edge): when a lease has no traceparent OR a
 * malformed one, the handler still gets a valid traceId (generated) —
 * never null/undefined. The job MAY itself enqueue child jobs that
 * continue the new trace_id.
 */

const runnerLogger = createLogger({ context: { component: 'loopzero:jobs:runner' } })

/** The longest a finished handler waits for its follow-up jobs to be written. */
const MAX_FLUSH_MS = 30_000

/**
 * Run an ack or nack, fenced by the lease. A lost lease means another worker owns the job now, so
 * its outcome is not ours to write: log it and move on. Any other failure is tried again until
 * `leaseEnd` and then propagates: giving up on the first one let the lease expire, and a job that
 * had finished was reported failed (getloopscale/loopzero#222). When a failed write had in fact
 * been committed, the next try finds no lease and ends here as a lost one.
 */
async function finish(
  lease: JobLease,
  outcome: 'ack' | 'nack' | 'release',
  write: () => Promise<void>,
  leaseEnd: Date = lease.lockExpiresAt,
): Promise<boolean> {
  try {
    await retryUntil(leaseEnd, write, (err) => err instanceof JobLeaseLostError)
    return true
  } catch (err) {
    if (!(err instanceof JobLeaseLostError)) throw err
    runnerLogger.warn('job lease lost before the outcome was written; the new holder decides it', {
      jobId: lease.jobId,
      job: lease.name,
      attempt: lease.attempts,
      outcome,
      code: err.code,
    })
    return false
  }
}

/**
 * Tell the job's `onFailed` that it failed for good. The failure is already written, so a throw
 * here changes nothing: it is logged with the job and the hook's error, and the worker goes on.
 */
async function reportFailure(def: JobDefinition | undefined, failure: JobFailure): Promise<void> {
  if (def?.onFailed === undefined) return
  try {
    await def.onFailed(failure)
  } catch (err) {
    runnerLogger.error('onFailed threw; the job stays failed', {
      jobId: failure.jobId,
      job: failure.name,
      reason: failure.reason,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}

/** Each job a lease holds: the job itself, or every job of its batch. */
function jobsOf(lease: JobLease): readonly { jobId: string; input: unknown }[] {
  return lease.batch ?? [{ jobId: lease.jobId, input: lease.input }]
}

/** Give the job back so another worker runs it; a backend that cannot retries it as a failure. */
async function handBack(
  backend: JobBackend,
  lease: JobLease,
  def: JobDefinition | undefined,
  leaseEnd?: Date,
): Promise<void> {
  const { leaseToken } = lease
  const write = (): Promise<void> => {
    if (backend.release !== undefined) return backend.release(lease.jobId, { leaseToken })
    return backend.nack(lease.jobId, {
      error: new JobWorkerStoppingError(lease.jobId).message,
      retryAfterSeconds: 0,
      leaseToken,
      maxAttempts: def?.maxAttempts,
    })
  }
  await finish(lease, 'release', write, leaseEnd)
}

/** Abort the run with a `JobWorkerStoppingError` once the worker stops; returns how to stop watching. */
function abortWhenStopping(
  stopping: AbortSignal | undefined,
  jobId: string,
  watch: LeaseWatch,
): () => void {
  const onStop = (): void => {
    watch.abort(new JobWorkerStoppingError(jobId))
  }
  stopping?.addEventListener('abort', onStop, { once: true })
  return () => stopping?.removeEventListener('abort', onStop)
}

/**
 * The definitions by name, with what `dequeue` needs from them: each name's retry ceiling, so it
 * fails a job whose lease expired on its last attempt by the same rule `nack` applies
 * (getloopscale/loopzero#11, getloopscale/loopzero#24), and the names that take the pending jobs
 * of their concurrency key into one run.
 */
function indexDefinitions(definitions: readonly JobDefinition[]): {
  byName: Map<string, JobDefinition>
  maxAttemptsByName: Record<string, number>
  batchByName: Record<string, number>
} {
  const byName = new Map<string, JobDefinition>()
  const maxAttemptsByName: Record<string, number> = {}
  const batchByName: Record<string, number> = {}
  for (const def of definitions) {
    byName.set(def.name, def)
    maxAttemptsByName[def.name] = def.maxAttempts
    if (def.batch !== undefined) batchByName[def.name] = def.batch.max
  }
  return { byName, maxAttemptsByName, batchByName }
}

/**
 * The inputs of a lease (one, or its whole batch), each checked against the job's schema when it
 * declares one. A batch with one invalid input fails as a whole, as a single job would.
 */
function parseInputs(
  def: JobDefinition,
  lease: JobLease,
): { inputs: unknown[] } | { error: string } {
  const raw = lease.batch?.map((b) => b.input) ?? [lease.input]
  const schema = def.inputSchema
  if (!schema) return { inputs: raw }
  try {
    return { inputs: raw.map((input) => schema.parse(input)) }
  } catch (err) {
    return { error: `Input validation failed: ${err instanceof Error ? err.message : String(err)}` }
  }
}

/** Everything a handler sees: the input, its trace, a queue whose sends wait for success, its lease. */
function jobContextFor(args: {
  backend: JobBackend
  lease: JobLease
  lockSeconds: number
  watch: ReturnType<typeof watchLease>
  traceId: string
  queue: JobContext['queue']
  inputs: unknown[]
}): JobContext {
  const { backend, lease, lockSeconds, watch, traceId, queue, inputs } = args
  return {
    jobId: lease.jobId,
    traceId,
    queue,
    input: inputs[0],
    inputs,
    signal: watch.signal,
    attempt: lease.attempts,
    async extendLease(seconds = lockSeconds) {
      if (backend.extendLease === undefined || lease.leaseToken === undefined) {
        throw new JobLeaseExtensionUnsupportedError(backend.name)
      }
      try {
        const until = await backend.extendLease(lease.jobId, {
          leaseToken: lease.leaseToken,
          lockSeconds: seconds,
        })
        watch.rearm(until)
      } catch (err) {
        // Another worker holds the job now: this handler must stop.
        if (err instanceof JobLeaseLostError) watch.abort()
        throw err
      }
    },
  }
}

/** Fail a lease whose input did not parse: it never runs, and each of its jobs is reported. */
async function rejectInvalidInput(
  backend: JobBackend,
  def: JobDefinition,
  lease: JobLease,
  error: string,
): Promise<void> {
  const written = await finish(lease, 'nack', () =>
    backend.nack(lease.jobId, { error, nonRetryable: true, leaseToken: lease.leaseToken }),
  )
  if (!written) return
  for (const job of jobsOf(lease)) {
    await reportFailure(def, {
      ...job,
      name: lease.name,
      attempt: lease.attempts,
      error,
      reason: 'invalid_input',
    })
  }
}

/** Write a failed handler's outcome, and report its jobs when no attempt is left. */
async function settleFailure(
  backend: JobBackend,
  def: JobDefinition,
  lease: JobLease,
  failure: unknown,
  leaseEnd: Date,
): Promise<void> {
  const error = failure instanceof Error ? failure.message : String(failure)
  const nonRetryable = isNonRetryable(failure)
  const write = (): Promise<void> =>
    backend.nack(lease.jobId, {
      error,
      nonRetryable,
      retryAfterSeconds: retryAfterSecondsOf(failure),
      leaseToken: lease.leaseToken,
      // The definition is the source of truth: a job enqueued through the queue client was stored
      // with the backend default of 1 (getloopscale/loopzero#1013).
      maxAttempts: def.maxAttempts,
    })
  const written = await finish(lease, 'nack', write, leaseEnd)
  // The same rule the backend applies in `nack`: no retry once the definition's attempts ran out.
  if (!written || !(nonRetryable || lease.attempts >= def.maxAttempts)) return
  for (const job of jobsOf(lease)) {
    await reportFailure(def, {
      ...job,
      name: lease.name,
      attempt: lease.attempts,
      error,
      reason: nonRetryable ? 'non_retryable' : 'attempts_exhausted',
    })
  }
}

/** What a dequeue asks for: how many leases at most, and for how long each holds its job. */
export interface JobLeaseRequest {
  batchSize?: number
  lockSeconds?: number
}

export interface JobRunner {
  /**
   * Run one dequeue+dispatch cycle: lease up to `batchSize` jobs and run them one after the other.
   * Once `stopping` aborts, a job with `handOffOnShutdown` is aborted and handed to another
   * worker, and jobs leased and not started are given back. A job late in the batch waits for the
   * ones before it while its lease runs, so `createJobWorker` leases and runs through `lease` and
   * `run` instead.
   */
  tick(opts?: JobLeaseRequest & { stopping?: AbortSignal }): Promise<number>
  /**
   * Lease up to `batchSize` jobs and report the jobs whose lease expired on their last attempt.
   * Each lease holds for `lockSeconds`, so lease only what is about to `run`.
   */
  lease(opts?: JobLeaseRequest): Promise<JobLease[]>
  /**
   * Run one leased job to its outcome (ack, nack or hand-back). Leases are independent: each has
   * its own watch and renewal, so several may run at once. A lease taken once `stopping` aborted
   * is given back unstarted. Rejects only when the outcome could not be written before the lease
   * ran out.
   */
  run(lease: JobLease, opts?: { lockSeconds?: number; stopping?: AbortSignal }): Promise<void>
}

export function createJobRunner(
  backend: JobBackend,
  definitions: readonly JobDefinition[],
): JobRunner {
  const { byName, maxAttemptsByName, batchByName } = indexDefinitions(definitions)
  const batching = Object.keys(batchByName).length > 0

  const runOne = async (
    lease: JobLease,
    lockSeconds: number,
    stopping: AbortSignal | undefined,
  ): Promise<void> => {
    const def = byName.get(lease.name)
    if (!def) {
      // Job name not registered in this runner's definition set. Nack
      // permanently — the lease can't be processed by this runner.
      await finish(lease, 'nack', () =>
        backend.nack(lease.jobId, {
          error: `No job definition for "${lease.name}"`,
          nonRetryable: true,
          leaseToken: lease.leaseToken,
        }),
      )
      return
    }

    // Resolve trace ID from lease's traceparent, or fall back to fresh.
    const parent = lease.traceparent
      ? extractTraceContext(new Headers({ traceparent: lease.traceparent }))
      : null
    const traceId = parent?.trace_id ?? generateNewTraceContext().trace_id

    const parsed = parseInputs(def, lease)
    if ('error' in parsed) {
      await rejectInvalidInput(backend, def, lease, parsed.error)
      return
    }
    const parsedInputs = parsed.inputs

    // Aborts `signal` when the lease runs out, renews it for a job with `maxRunSeconds`.
    const watch = watchLease({ backend, lease, lockSeconds, maxRunSeconds: def.maxRunSeconds })

    // Children carry this job's trace; the worker's span id is not tracked, so a fresh one stands in.
    const handlerQueue = createHandlerQueue(backend, {
      traceparent: `00-${traceId}-${newSpanId()}-${parent?.flags ?? '01'}`,
    })
    const unwatchStop = def.handOffOnShutdown
      ? abortWhenStopping(stopping, lease.jobId, watch)
      : undefined
    const jobCtx = jobContextFor({
      backend,
      lease,
      lockSeconds,
      watch,
      traceId,
      queue: handlerQueue.queue,
      inputs: parsedInputs,
    })

    let failure: unknown
    let failed = false
    try {
      await def.handler(jobCtx)
      // The parent is not acked yet, so a child that cannot be written fails it instead of being
      // lost (getloopscale/loopzero#223). The key makes a repeated insert find the first one. It
      // belongs to this lease: a later run may enqueue other jobs, and they must not match it.
      await handlerQueue.flushOrThrow({
        until: new Date(Math.min(watch.leaseEndsAt().getTime(), Date.now() + MAX_FLUSH_MS)),
        keyPrefix: `${lease.jobId}:${lease.leaseToken ?? String(lease.attempts)}`,
      })
    } catch (err) {
      failed = true
      failure = err
      handlerQueue.discard()
    } finally {
      watch.stop()
      unwatchStop?.()
    }
    // The outcome is written outside the handler's try, so a failed ack is never mistaken for a
    // failed handler and nacked.
    if (!failed) {
      const write = (): Promise<void> => backend.ack(lease.jobId, { leaseToken: lease.leaseToken })
      await finish(lease, 'ack', write, watch.leaseEndsAt())
      return
    }
    if (watch.signal.reason instanceof JobWorkerStoppingError) {
      await handBack(backend, lease, def, watch.leaseEndsAt())
      return
    }
    await settleFailure(backend, def, lease, failure, watch.leaseEndsAt())
  }

  const lease = async (opts?: JobLeaseRequest): Promise<JobLease[]> => {
    const expired: JobExpiredOnLastLease[] = []
    const leases = await backend.dequeue({
      batchSize: opts?.batchSize ?? 10,
      lockSeconds: opts?.lockSeconds ?? 30,
      maxAttemptsByName,
      ...(batching ? { batchByName } : {}),
      onExpiredLastLease: (job) => expired.push(job),
    })
    for (const job of expired) {
      await reportFailure(byName.get(job.name), {
        jobId: job.jobId,
        name: job.name,
        input: job.input,
        attempt: job.attempts,
        error: job.error,
        reason: 'lease_expired',
      })
    }
    return leases
  }

  const run: JobRunner['run'] = async (leased, opts) => {
    if (opts?.stopping?.aborted) {
      await handBack(backend, leased, byName.get(leased.name))
      return
    }
    await runOne(leased, opts?.lockSeconds ?? 30, opts?.stopping)
  }

  return {
    lease,
    run,
    async tick(opts) {
      const leases = await lease(opts)
      for (const leased of leases) await run(leased, opts)
      return leases.length
    },
  }
}
