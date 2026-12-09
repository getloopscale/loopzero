import type { JobBackend } from '../jobs/job-backend.js'
import type { EnqueueOptions, JobRegistry } from '../jobs/job-types.js'
import { generateNewTraceContext } from '../observability/trace-context-propagation.js'

/**
 * A daemon's `ctx.queue`. Unlike the queue of a route or a cron, it has no outbox: a daemon has no
 * handler that returns, so each call writes the job to `jobs.backend` at once and resolves with its
 * id. Each job gets a new trace.
 */
export interface DaemonQueue {
  /**
   * Write a job to the configured `jobs.backend` now. With `idempotencyKey`, a second call with the
   * same name and key resolves with the first job's id. Rejects with `JobsBackendNotConfiguredError`
   * when `loopzero.config.ts` sets no `jobs.backend`.
   */
  enqueue<JobName extends keyof JobRegistry>(
    name: JobName,
    input: JobRegistry[JobName],
    opts?: EnqueueOptions,
  ): Promise<{ jobId: string }>
}

/** `ctx.queue.enqueue` was called in a daemon while `loopzero.config.ts` sets no `jobs.backend`. */
export class JobsBackendNotConfiguredError extends Error {
  readonly code = 'JOBS_BACKEND_NOT_CONFIGURED'
  constructor(public readonly jobName: string) {
    super(
      `Cannot enqueue "${jobName}": no jobs.backend is configured. ` +
        'Set jobs.backend in loopzero.config.ts.',
    )
    this.name = 'JobsBackendNotConfiguredError'
  }
}

/** Build the `ctx.queue` every daemon of one runner shares. */
export function createDaemonQueue(backend: JobBackend | undefined): DaemonQueue {
  return {
    enqueue(name, input, opts) {
      if (backend === undefined) {
        return Promise.reject(new JobsBackendNotConfiguredError(String(name)))
      }
      const trace = generateNewTraceContext()
      return backend.enqueue({
        name: String(name),
        input,
        idempotencyKey: opts?.idempotencyKey,
        delaySeconds: opts?.delaySeconds,
        runAt: opts?.runAt,
        concurrencyKey: opts?.concurrencyKey,
        keepKeyForSeconds: opts?.keepKeyForSeconds,
        settle: opts?.settle,
        traceparent: `00-${trace.trace_id}-${trace.span_id}-${trace.flags}`,
      })
    },
  }
}
