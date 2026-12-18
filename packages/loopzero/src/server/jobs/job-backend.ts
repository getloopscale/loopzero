/**
 * Neutral `JobBackend` interface.
 *
 * Implementations ship in core:
 *   - `InMemoryJobBackend` (T2.2) — dev + tests; no external deps
 *   - `PostgresJobBackend` (T3.1) — production; requires `pg` peer dep
 *
 * Community packages (`loopzero-jobs-redis`, `loopzero-jobs-sqs`, etc.)
 * implement this same interface to plug in alternate substrates without
 * modifying LoopZero core.
 */

import type { PoolLike } from '../storage/storage-types.js'

export interface JobEnqueueInput {
  /** The job name (matches a `defineJob` declaration). */
  name: string
  /** Validated input (already passed through Zod or equivalent at the queue-client layer). */
  input: unknown
  /**
   * Optional idempotency key, scoped to `name`: a second enqueue of the same (name, key) returns the
   * first job's id instead of creating a job, including when the two calls race. The window is
   * backend-specific: `PostgresJobBackend` holds the key while the row exists (until `ack`, or for
   * good once the job has failed); `InMemoryJobBackend` holds it for 60 seconds.
   */
  idempotencyKey?: string
  /** Optional delay before the job becomes available for dispatch. */
  delaySeconds?: number
  /**
   * The time the job becomes available, for a follow-up set for a given moment. Takes precedence
   * over `delaySeconds`.
   */
  runAt?: Date
  /**
   * Jobs of one name that share this key run one at a time, in the order they became available: a
   * worker leases the next only after the previous one was acked, failed for good or released for
   * a retry. Use the conversation id, so two messages of one chat are never answered at once.
   */
  concurrencyKey?: string
  /**
   * Keep `idempotencyKey` this many seconds after the job finished, so a platform that delivers the
   * same event again (a webhook retry) gets the finished job's id and no second run. Without it the
   * key is freed when the job is acked.
   */
  keepKeyForSeconds?: number
  /**
   * Let a burst of one conversation settle before any of it runs: the job becomes available
   * `settle.seconds` from now, and so does every job of the same name and `concurrencyKey` that no
   * worker has leased. Messages sent a few seconds apart are then leased together, as one batch when
   * the job declares `batch`, instead of the first being answered alone. Needs `concurrencyKey`.
   */
  settle?: JobSettle
  /** W3C Trace Context propagation per ADR/R0.5.9. */
  traceparent?: string
  /**
   * Maximum dispatch attempts stored with the job (default 1). The queue client has no access to
   * the job definitions and leaves it unset; `createJobRunner` passes the definition's
   * `maxAttempts` to `nack`, which takes precedence over this stored value.
   */
  maxAttempts?: number
}

/** How long a burst of one `concurrencyKey` may keep its jobs waiting; see `JobEnqueueInput.settle`. */
export interface JobSettle {
  /** How long after the latest job of the burst the burst becomes available. */
  readonly seconds: number
  /**
   * The longest a job waits for its burst to end, counted from its own enqueue, so a conversation
   * that never pauses is still answered. Default `SETTLE_MAX_FACTOR` times `seconds`.
   */
  readonly maxSeconds?: number
}

/** `JobSettle.maxSeconds` when it is left out, as a multiple of `seconds`. */
const SETTLE_MAX_FACTOR = 4

/** `settle` with its default filled in, after checking it. */
export interface SettleWindow {
  readonly seconds: number
  readonly maxSeconds: number
}

/** `settle` was passed in a form no backend can apply; the message names the field. */
export class InvalidSettleError extends Error {
  readonly code = 'INVALID_SETTLE'
  constructor(jobName: string, problem: string) {
    super(`Job "${jobName}": settle ${problem}`)
    this.name = 'InvalidSettleError'
  }
}

/** Checks `input.settle` and fills in `maxSeconds`; undefined when the job does not settle. */
export function settleWindowOf(input: JobEnqueueInput): SettleWindow | undefined {
  const settle = input.settle
  if (settle === undefined) return undefined
  if (input.concurrencyKey === undefined) {
    throw new InvalidSettleError(input.name, 'needs a concurrencyKey: it holds the jobs of one key')
  }
  if (!Number.isFinite(settle.seconds) || settle.seconds <= 0) {
    throw new InvalidSettleError(
      input.name,
      `seconds must be a positive number, got ${String(settle.seconds)}`,
    )
  }
  const maxSeconds = settle.maxSeconds ?? settle.seconds * SETTLE_MAX_FACTOR
  if (!Number.isFinite(maxSeconds) || maxSeconds < settle.seconds) {
    throw new InvalidSettleError(
      input.name,
      `maxSeconds must be at least seconds (${String(settle.seconds)}), got ${String(maxSeconds)}`,
    )
  }
  return { seconds: settle.seconds, maxSeconds }
}

export interface JobLease {
  readonly jobId: string
  readonly name: string
  readonly input: unknown
  readonly attempts: number
  readonly maxAttempts: number
  readonly traceparent?: string
  readonly lockExpiresAt: Date
  /**
   * Identifies THIS lease. Pass it back to `ack`/`nack` so a worker whose lease expired, and was
   * handed to another worker, cannot finish the job on the new holder's behalf. Both first-party
   * backends set it; optional so a backend written against the earlier contract still compiles.
   */
  readonly leaseToken?: string
  /**
   * Set when the job's name was dequeued with `batchByName` and it has a `concurrencyKey`: this job
   * and the pending jobs of the same name and key, oldest first, all held by this lease. `ack` and
   * `nack` of `jobId` finish every one of them.
   */
  readonly batch?: readonly { readonly jobId: string; readonly input: unknown }[]
}

/** What `nack` is told about the failure. */
export interface JobNackOptions extends JobLeaseFence {
  /** The failure message. */
  error: string
  /** The handler threw `NonRetryableError`: no retry, whatever the attempts left. */
  nonRetryable?: boolean
  /**
   * The retry ceiling from the job's definition. Takes precedence over the value stored at
   * enqueue, which is 1 for every job enqueued through the queue client.
   */
  maxAttempts?: number
  /** Retry after this many seconds instead of the backend's backoff (see `RetryLaterError`). */
  retryAfterSeconds?: number
}

/** What `dequeue` is asked for. */
export interface JobDequeueOptions {
  /** Most leases to return (default 1). */
  batchSize?: number
  /** Seconds each lease holds its job before another worker may take it (default 30). */
  lockSeconds?: number
  /**
   * The retry ceiling of each job name, from the job definitions. Takes precedence over the value
   * stored at enqueue, as it does in `nack`. `dequeue` uses it to fail, instead of leasing again, a
   * job whose lease expired on its last attempt: the worker that held it stopped without `ack` or
   * `nack`, so nothing else would end it (getloopscale/loopzero#11, getloopscale/loopzero#24).
   */
  maxAttemptsByName?: Readonly<Record<string, number>>
  /**
   * Job names leased as a batch, with the most jobs one batch may hold: a leased job with a
   * `concurrencyKey` takes along the other pending jobs of its name and key (see `JobLease.batch`).
   */
  batchByName?: Readonly<Record<string, number>>
  /**
   * Told about each job `dequeue` failed because its lease expired on the last attempt, after the
   * failure is written. The runner uses it to call the job's `onFailed`. Optional for a backend:
   * one that never calls it leaves `onFailed` unaware of a worker that died.
   */
  onExpiredLastLease?: (job: JobExpiredOnLastLease) => void
}

/** A job `dequeue` failed because its worker stopped on the last attempt. */
export interface JobExpiredOnLastLease {
  readonly jobId: string
  readonly name: string
  readonly input: unknown
  readonly attempts: number
  /** The error recorded with the failure. */
  readonly error: string
}

/** Fences `ack`/`nack` to the lease that is finishing the job. */
/** Selects pending jobs by name and top-level input keys; every key must match one of its values. */
export interface JobSelector {
  name: string
  where?: Record<string, readonly (string | number | boolean)[]>
}

export interface JobDeferInput extends JobSelector {
  /** The time the selected jobs become available again; `'infinity'` holds them until `restore`. */
  until: Date | 'infinity'
}

/** Exactly one of `availableAt` and `ahead`. */
export interface JobRescheduleInput {
  availableAt?: Date
  /**
   * Places the job one second before the earliest time the other pending jobs matching this
   * selector had (a deferred job counts at the time `restore` gives back).
   * Never moves the job later. With no other match the time is left unchanged.
   */
  ahead?: JobSelector
}

export interface JobLeaseFence {
  /** The `leaseToken` of the `JobLease` being finished. Omitted, the call is not fenced. */
  leaseToken?: string
}

export interface JobBackend {
  /** Human-readable name for logging (e.g., "memory", "postgres"). */
  readonly name: string

  /** Persist a job for later dispatch. Returns the generated jobId. */
  enqueue(input: JobEnqueueInput): Promise<{ jobId: string }>

  /**
   * Worker loop polls for the next available leases. A job whose lease expired with no attempt
   * left (`attempts` reached `maxAttemptsByName[name]`, else the stored `maxAttempts`) is failed
   * with "lease expired on the last attempt" and not leased.
   */
  dequeue(opts: JobDequeueOptions): Promise<JobLease[]>

  /**
   * Mark a job complete (success). With `leaseToken`, rejects with `JobLeaseLostError` and leaves
   * the job alone when that lease no longer holds it.
   */
  ack(jobId: string, fence?: JobLeaseFence): Promise<void>

  /**
   * Mark a job failed; backend decides retry vs DLQ via attempts. With `leaseToken`, rejects with
   * `JobLeaseLostError` and leaves the job alone when that lease no longer holds it.
   */
  nack(jobId: string, opts: JobNackOptions): Promise<void>

  /**
   * Optional: give a leased job (and the batch its lease holds) back to the queue as if it had not
   * been leased: available at once, and the attempt not counted. A worker that is stopping calls it
   * so another worker continues without waiting for the lease to expire. With `leaseToken`, rejects
   * with `JobLeaseLostError` when that lease no longer holds the job. Without this method the worker
   * nacks the job instead, which counts the attempt.
   */
  release?(jobId: string, fence?: JobLeaseFence): Promise<void>

  /**
   * Optional: keep a lease for `lockSeconds` more, counted from now, and return the new deadline.
   * A handler that is still making progress calls it (through `ctx.extendLease`) so a job that may
   * run for a long time does not need a long lock for every job. Rejects with `JobLeaseLostError`
   * (`operation: 'extend'`) when `leaseToken` no longer holds the job: the lease expired and was
   * handed on, or the job is gone (getloopscale/loopzero#1132). A backend that leaves it out cannot
   * have its leases extended, and `ctx.extendLease` says so.
   */
  extendLease?(jobId: string, opts: { leaseToken: string; lockSeconds: number }): Promise<Date>

  /**
   * Optional: persist a job through `client`, a connection inside a transaction the caller opened,
   * so the job commits or rolls back with the caller's writes (getloopscale/loopzero#1077). Only a
   * backend whose jobs live in the caller's database can offer it; `ctx.queue.enqueueInTransaction`
   * refuses a backend without it rather than enqueueing outside the transaction.
   */
  enqueueInTransaction?(client: PoolLike, input: JobEnqueueInput): Promise<{ jobId: string }>

  /**
   * Optional: remove the job `(name, idempotencyKey)` through `client`, a connection inside the
   * caller's transaction, while no worker ever leased it. Resolves `true` when it removed one and
   * `false` when there was none or a worker has leased it (even with an expired lease) or it
   * failed, because a run may be going on for it (getloopscale/loopzero#2118). A backend whose jobs
   * live elsewhere leaves it out, as with `enqueueInTransaction`.
   */
  cancelInTransaction?(
    client: PoolLike,
    input: { name: string; idempotencyKey: string },
  ): Promise<boolean>

  /**
   * Optional: resolve when the backend's store answers, reject when it does not. `GET /__loopzero/ready`
   * calls it under `loopzero start` and `loopzero dev`, so an unreachable job store answers 503
   * (getloopscale/loopzero#1071). A backend with nothing remote to reach leaves it out.
   */
  /**
   * Moves the pending jobs matching `input` to `until`, remembering the time each had, inside the
   * caller's transaction. Jobs a worker has leased, and failed jobs, are skipped. Returns the ids moved.
   */
  defer?(client: PoolLike, input: JobDeferInput): Promise<string[]>

  /** Gives each deferred job matching `input` the time it had before `defer`. Returns the ids moved. */
  restore?(client: PoolLike, input: JobSelector): Promise<string[]>

  /** Sets `available_at` of one pending job that no worker has leased. Returns whether it changed. */
  reschedule?(client: PoolLike, jobId: string, input: JobRescheduleInput): Promise<boolean>

  ping?(): Promise<void>

  /**
   * Optional: create or upgrade whatever storage the backend needs (a table, an index). Must be
   * idempotent and safe to run from several processes at once. `loopzero start` and `loopzero dev`
   * call it once at boot, before serving a request or starting the worker, and refuse to boot when
   * it rejects (getloopscale/loopzero#1072). A backend that needs no setup leaves it out.
   */
  migrate?(): Promise<void>

  /**
   * Optional: return the existing jobId if `key` was enqueued within `ttlSeconds`. Pass `name` to
   * scope the lookup to one job type, as `enqueue` deduplicates on (name, key); without it, a key
   * shared by two job types may return either job.
   */
  idempotency?(key: string, ttlSeconds: number, name?: string): Promise<{ jobId: string } | null>
}

/**
 * Thrown from a job handler to opt out of retry policy; an error with `nonRetryable: true` does the
 * same (see `isNonRetryable`). The runner nacks with `nonRetryable: true` and the backend never
 * retries the job: `PostgresJobBackend` keeps it as failed with the error, `InMemoryJobBackend`
 * drops it with a warning.
 */
export class NonRetryableError extends Error {
  readonly code = 'NON_RETRYABLE'
  constructor(message: string) {
    super(message)
    this.name = 'NonRetryableError'
  }
}

/**
 * Whether a handler's error rules out a retry: a `NonRetryableError`, or any error with
 * `nonRetryable: true`, so a package that does not depend on loopzero can throw its own.
 */
export function isNonRetryable(err: unknown): boolean {
  if (err instanceof NonRetryableError) return true
  return (
    typeof err === 'object' && err !== null && 'nonRetryable' in err && err.nonRetryable === true
  )
}

/** The wait a handler's error asks for (see `RetryLaterError`), or undefined. */
export function retryAfterSecondsOf(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null || !('retryAfterSeconds' in err)) return undefined
  const seconds = err.retryAfterSeconds
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0
    ? seconds
    : undefined
}

/**
 * Thrown from a job handler to be retried after `retryAfterSeconds` instead of the backend's
 * backoff, such as when a platform answered 429 with a `Retry-After`. The retry still counts as an
 * attempt. The runner reads the wait from any error with a finite `retryAfterSeconds` >= 0, so a
 * package that does not depend on loopzero can throw its own error carrying it.
 */
export class RetryLaterError extends Error {
  readonly code = 'RETRY_LATER'
  readonly retryAfterSeconds: number
  constructor(message: string, retryAfterSeconds: number) {
    super(message)
    this.name = 'RetryLaterError'
    this.retryAfterSeconds = retryAfterSeconds
  }
}

/**
 * The reason of `ctx.signal` when the worker running a job with `handOffOnShutdown` stops. A handler
 * that stops unfinished throws it (`ctx.signal.throwIfAborted()` does), and the job goes to another
 * worker.
 */
export class JobWorkerStoppingError extends Error {
  readonly code = 'JOB_WORKER_STOPPING'
  readonly jobId: string
  constructor(jobId: string) {
    super(`The worker running job "${jobId}" is stopping; another worker will continue it.`)
    this.name = 'JobWorkerStoppingError'
    this.jobId = jobId
  }
}

/**
 * `ack`/`nack` was called with a lease token that no longer holds the job: the lease expired and
 * another worker leased the job again (or the job is gone). The job is left untouched, because the
 * current holder owns its outcome. The runner logs it and moves on; a direct caller decides.
 */
export class JobLeaseLostError extends Error {
  readonly code = 'JOB_LEASE_LOST'
  readonly jobId: string
  readonly operation: 'ack' | 'nack' | 'extend' | 'release'
  constructor(jobId: string, operation: 'ack' | 'nack' | 'extend' | 'release') {
    super(
      `Cannot ${operation} job "${jobId}": its lease expired and another worker holds it now, ` +
        'or the job no longer exists. The current holder decides its outcome.',
    )
    this.name = 'JobLeaseLostError'
    this.jobId = jobId
    this.operation = operation
  }
}

/**
 * `ctx.extendLease` was called on a job whose backend has no `extendLease`. The lease keeps its
 * original deadline and `ctx.signal` aborts when it passes.
 */
export class JobLeaseExtensionUnsupportedError extends Error {
  readonly code = 'JOB_LEASE_EXTENSION_UNSUPPORTED'
  readonly backend: string
  constructor(backend: string) {
    super(
      `The "${backend}" job backend cannot extend a lease. Give the worker a lockSeconds longer ` +
        'than the longest job, or use a backend that implements extendLease.',
    )
    this.name = 'JobLeaseExtensionUnsupportedError'
    this.backend = backend
  }
}
