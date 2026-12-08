/**
 * Cron primitive types (R0.5.4).
 */

import type { QueueClient } from '../jobs/queue-client.js'

export type CronConcurrencyPolicy = 'forbid' | 'allow'

export interface CronContext {
  /**
   * Enqueue jobs from this cron. Jobs buffered with `enqueue` are dispatched after the handler
   * returns and dropped if it throws; they carry this run's trace. Use `enqueueInTransaction` to
   * tie a job to your own database transaction. Without `jobs.backend`, calls reject.
   */
  readonly queue: QueueClient
  /** W3C trace_id propagated from the scheduler invocation. */
  readonly traceId: string
  /** UTC instant the cron was scheduled to fire. */
  readonly scheduledAt: Date
  /** Abort signal triggered when the scheduler stops or shuts down. */
  readonly signal: AbortSignal
}

export interface CronOptions {
  /** 5-field cron expression, evaluated in UTC. */
  schedule: string
  /** Handler invoked on each fire. May return Promise. */
  handler: (ctx: CronContext) => unknown
  /**
   * Concurrency policy when previous handler is still running:
   * - 'forbid' (default) — skip the next fire + log a warning
   * - 'allow'            — run concurrently
   */
  concurrency?: CronConcurrencyPolicy
  /**
   * `'latest'`: when the scheduler starts, fire the most recent tick that passed while no process
   * ran this cron (a deploy, an outage), once. Ticks before it are not replayed. It needs a cron
   * lock that remembers fired ticks (`lastFired`, which the Postgres lock has); without one the
   * scheduler logs a warning and fires nothing extra. A cron that never fired has nothing to catch up.
   */
  catchUp?: 'latest'
}

export interface CronDefinition {
  readonly name: string
  readonly schedule: string
  readonly handler: (ctx: CronContext) => unknown
  readonly concurrency: CronConcurrencyPolicy
  readonly catchUp?: 'latest'
}
