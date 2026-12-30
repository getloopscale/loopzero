import type { PoolLike } from '../storage/storage-types.js'

import type { JobSettle } from './job-backend.js'

/**
 * Job primitive types (R0.5.5-9).
 */

/**
 * Type registry for jobs. Users extend via module augmentation:
 *
 * ```ts
 * declare module 'loopzero/server/jobs' {
 *   interface JobRegistry {
 *     'process-document': { documentId: string }
 *     'send-email': { to: string; subject: string }
 *   }
 * }
 * ```
 *
 * Augment `loopzero/server/jobs`, the module `QueueClient` is declared in. The deprecated
 * `loopzero/server` reaches `QueueClient` only when some file also imports that umbrella, so in an
 * app that imports subpaths only every job name stayed `never` (getloopscale/loopzero#1074).
 *
 * Once augmented, `ctx.queue.enqueue<'process-document'>(...)` gets full
 * type inference on the `input` argument.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface JobRegistry {}

/**
 * Options forwarded to `backend.enqueue` at outbox flush time.
 */
export interface EnqueueOptions {
  /** Optional idempotency key for at-most-once dispatch within TTL. */
  idempotencyKey?: string
  /** Optional delay before the job becomes available. */
  delaySeconds?: number
  /** The time the job becomes available; takes precedence over `delaySeconds`. */
  runAt?: Date
  /** Jobs of one name sharing this key run one at a time, oldest first (one run per conversation). */
  concurrencyKey?: string
  /** Keep `idempotencyKey` this many seconds after the job finished, so a redelivery is not run again. */
  keepKeyForSeconds?: number
  /** Wait for a burst of `concurrencyKey` to end before running it; see `JobEnqueueInput.settle`. */
  settle?: JobSettle
}

/**
 * Typed queue client. `enqueue` returns `void` and buffers
 * to the per-request outbox. `enqueueWithId` is the log-correlation
 * variant that resolves to `{ jobId }` AFTER the outbox flushes.
 *
 * Type inference: `JobName extends keyof JobRegistry`. Users extend the
 * `JobRegistry` interface via module augmentation (see `job-types.ts`).
 * Without augmentation, all enqueue calls compile-error with "Type X is
 * not assignable to type never" — documented in EC-110 as a known onboarding
 * friction.
 */
export interface QueueClient {
  /** Buffer a job to the outbox. Returns void (fire-and-forget). */
  enqueue<JobName extends keyof JobRegistry>(
    name: JobName,
    input: JobRegistry[JobName],
    opts?: EnqueueOptions,
  ): void
  /**
   * Buffer a job AND return a Promise that resolves with the jobId
   * AFTER the outbox flushes (i.e., after the response commits, or after a job or cron handler
   * returns). NOT a handle to await the job result — there is no result API. Do not await it
   * inside a job or cron handler: it settles only after the handler returns, so awaiting it there
   * never finishes.
   */
  enqueueWithId<JobName extends keyof JobRegistry>(
    name: JobName,
    input: JobRegistry[JobName],
    opts?: EnqueueOptions,
  ): Promise<{ jobId: string }>
  /**
   * Write the job NOW through `client`, a connection inside a transaction you opened, so it commits
   * or rolls back with your own writes (getloopscale/loopzero#1077). It bypasses the per-request
   * outbox: the response status (or a job or cron handler's outcome) does not decide whether the
   * job exists, your transaction does.
   * Needs a backend with `enqueueInTransaction` (`PostgresJobBackend`, whose table must live in the
   * database `client` is connected to); any other backend rejects with
   * `TransactionalEnqueueUnsupportedError`.
   */
  enqueueInTransaction<JobName extends keyof JobRegistry>(
    client: PoolLike,
    name: JobName,
    input: JobRegistry[JobName],
    opts?: EnqueueOptions,
  ): Promise<{ jobId: string }>
  /**
   * Remove the queued job `(name, idempotencyKey)` through `client`, inside your transaction, so
   * the removal commits or rolls back with your writes (getloopscale/loopzero#2118). Resolves `true`
   * when a job was removed, `false` when none was: a job a worker leased (even with an expired
   * lease) or that failed is left alone. A backend without `cancelInTransaction` rejects with
   * `TransactionalCancelUnsupportedError`.
   */
  cancelInTransaction(
    client: PoolLike,
    name: keyof JobRegistry,
    opts: { idempotencyKey: string },
  ): Promise<boolean>
}

export interface JobContext<TInput = unknown> {
  /** The job's id, the same on every attempt: a key for side effects that must not repeat. */
  readonly jobId: string
  /**
   * Enqueue follow-up jobs from this handler. Jobs buffered with `enqueue` are dispatched after the
   * handler returns and dropped if it throws; they carry this job's trace. If one cannot be written,
   * the run fails with `FollowUpJobNotWrittenError` and follows `maxAttempts`; the next attempt
   * enqueues again the ones that were written. Use `enqueueInTransaction` to tie a job to your own database transaction.
   */
  readonly queue: QueueClient
  /** W3C trace_id propagated from the originating request or cron. */
  readonly traceId: string
  /** The job's input, type-narrowed per JobRegistry entry. */
  readonly input: TInput
  /**
   * Every input this run handles, oldest first: `[input]`, or the whole batch when the job declares
   * `batch` and was enqueued with a `concurrencyKey`. Finishing the run finishes all of them.
   */
  readonly inputs: readonly TInput[]
  /**
   * Aborts when the lease runs out, past `maxRunSeconds`, and, for a job with `handOffOnShutdown`,
   * when the worker stops (the reason is then a `JobWorkerStoppingError`).
   */
  readonly signal: AbortSignal
  /** Attempt number (1-indexed). */
  readonly attempt: number
  /**
   * Keep this job's lease for `seconds` more, counted from now (default: the lock the worker leased
   * with), and move the deadline of `signal` with it. Call it while the handler is making
   * progress, so a job that may run long does not need a long `lockSeconds` for every job.
   * Rejects with `JobLeaseLostError` (and aborts `signal`) when another worker holds the job now,
   * and with `JobLeaseExtensionUnsupportedError` when the backend cannot extend a lease
   * (getloopscale/loopzero#1132).
   */
  extendLease(seconds?: number): Promise<void>
}

export interface JobOptions<TInput = unknown> {
  /** Optional Zod schema (or any `.parse(value)`-shaped object) for input validation. */
  input?: { parse: (value: unknown) => TInput }
  /** Maximum dispatch attempts (default 1, so nothing retries unless the job asks for it). */
  maxAttempts?: number
  /**
   * Take the pending jobs that share this job's `concurrencyKey` into one run, up to `max` of them,
   * so three messages sent in a row get one answer. The handler reads them in `ctx.inputs`.
   */
  batch?: { max: number }
  /**
   * The longest a run may take. The runner keeps the lease alive while the handler runs, however
   * short the worker's `lockSeconds`, and aborts `ctx.signal` once this time has passed. Without it
   * the lease ends after `lockSeconds` unless the handler calls `ctx.extendLease`.
   */
  maxRunSeconds?: number
  /**
   * Hand a run in progress to another worker when this one stops, instead of waiting for it to
   * finish. `ctx.signal` aborts, and if the handler then throws, the job is available again at once
   * and the attempt is not counted. The next run starts the handler from the beginning, so it has to
   * know what was already done. Default false: `stop()` waits for the handler.
   */
  handOffOnShutdown?: boolean
  /** Handler. Returns `void`: there is no workflow API. */
  handler: (ctx: JobContext<TInput>) => Promise<void> | void
  /**
   * Called once when the job has failed for good, so the app can mark its record failed or raise an
   * alert: see {@link JobFailure} for when. A failure that will be retried does not call it, and
   * neither does a job handed to another worker at shutdown. It runs at most once: a process that
   * dies while calling it does not call it again, and the backend still holds the failed job. A
   * throw is logged and changes nothing.
   */
  onFailed?: (failure: JobFailure) => Promise<void> | void
}

/** Why a job failed for good. */
export type JobFailureReason =
  /** The handler threw on the last attempt `maxAttempts` allows. */
  | 'attempts_exhausted'
  /** The handler threw `NonRetryableError`, whatever attempts were left. */
  | 'non_retryable'
  /** The input did not pass the job's `input` schema; the handler never ran. */
  | 'invalid_input'
  /**
   * The lease of the last attempt ran out with no outcome written: its worker stopped, or could not
   * reach the database until then. In the second case the handler may have finished.
   */
  | 'lease_expired'

/** What `onFailed` receives. */
export interface JobFailure {
  readonly jobId: string
  readonly name: string
  /** The input as stored at enqueue, not parsed: it may be the input that failed to parse. */
  readonly input: unknown
  /** The attempt that failed, counted from 1. */
  readonly attempt: number
  /** The last error's message. */
  readonly error: string
  readonly reason: JobFailureReason
}

export interface JobDefinition<TInput = unknown> {
  readonly name: string
  readonly maxAttempts: number
  readonly batch?: { readonly max: number }
  readonly maxRunSeconds?: number
  readonly handOffOnShutdown?: boolean
  readonly hasInputSchema: boolean
  readonly handler: (ctx: JobContext<TInput>) => Promise<void> | void
  readonly inputSchema?: { parse: (value: unknown) => TInput }
  readonly onFailed?: (failure: JobFailure) => Promise<void> | void
}
