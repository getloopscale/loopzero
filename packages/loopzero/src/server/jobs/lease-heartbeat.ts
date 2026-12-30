import { createLogger } from '../observability/logger.js'

import { type JobBackend, type JobLease, JobLeaseLostError } from './job-backend.js'

const heartbeatLogger = createLogger({ context: { component: 'loopzero:jobs:runner' } })

export interface LeaseWatch {
  /** Aborts when the lease runs out, when another worker holds the job, or past `maxRunSeconds`. */
  readonly signal: AbortSignal
  /** When the lease runs out, as last renewed. */
  leaseEndsAt(): Date
  /** The lease now holds until `until`: move the deadline of `signal` with it. */
  rearm(until: Date): void
  /** Abort `signal`; `reason` says why when it is not the lease. */
  abort(reason?: Error): void
  /** The run ended: clear every timer. */
  stop(): void
}

/**
 * Watches the lease of one run. `signal` aborts when the lease runs out; `rearm` moves that
 * deadline after `ctx.extendLease`.
 *
 * For a job that declares `maxRunSeconds`, the lease is also renewed a third of the way through
 * each lock, so a worker polling with a short `lockSeconds` never takes a run still in progress,
 * and `signal` aborts once `maxRunSeconds` has passed. A lease another worker holds now aborts the
 * run too. A renewal that fails for any other reason (the database is unreachable) is logged, and
 * the last renewed lock still bounds the run.
 */
export function watchLease(opts: {
  backend: JobBackend
  lease: JobLease
  lockSeconds: number
  maxRunSeconds: number | undefined
}): LeaseWatch {
  const { backend, lease, lockSeconds, maxRunSeconds } = opts
  const controller = new AbortController()
  let leaseEnd = lease.lockExpiresAt
  const timers: {
    lock?: ReturnType<typeof setTimeout>
    renewal?: ReturnType<typeof setInterval>
    deadline?: ReturnType<typeof setTimeout>
  } = {}
  const stop = (): void => {
    clearTimeout(timers.lock)
    clearInterval(timers.renewal)
    clearTimeout(timers.deadline)
  }
  const abort = (reason?: Error): void => {
    stop()
    controller.abort(reason)
  }
  const rearm = (until: Date): void => {
    leaseEnd = until
    clearTimeout(timers.lock)
    if (controller.signal.aborted) return
    timers.lock = setTimeout(
      () => {
        abort()
      },
      Math.max(0, until.getTime() - Date.now()),
    )
  }
  rearm(lease.lockExpiresAt)
  if (maxRunSeconds !== undefined) {
    timers.deadline = setTimeout(() => {
      abort()
    }, maxRunSeconds * 1000)
    timers.renewal = renewEvery(backend, lease, lockSeconds, { rearm, abort })
  }
  return { signal: controller.signal, leaseEndsAt: () => leaseEnd, rearm, abort, stop }
}

/** Renews the lease a third of the way through each lock; none when the backend cannot extend. */
function renewEvery(
  backend: JobBackend,
  lease: JobLease,
  lockSeconds: number,
  on: { rearm: (until: Date) => void; abort: () => void },
): ReturnType<typeof setInterval> | undefined {
  const leaseToken = lease.leaseToken
  if (backend.extendLease === undefined || leaseToken === undefined) return undefined
  const extend = backend.extendLease.bind(backend)
  return setInterval(
    () => {
      extend(lease.jobId, { leaseToken, lockSeconds })
        .then(on.rearm)
        .catch((err: unknown) => {
          if (err instanceof JobLeaseLostError) on.abort()
          heartbeatLogger.warn('could not renew the lease of a running job', {
            jobId: lease.jobId,
            job: lease.name,
            error: err instanceof Error ? err.message : String(err),
          })
        })
    },
    Math.max(100, (lockSeconds * 1000) / 3),
  )
}
