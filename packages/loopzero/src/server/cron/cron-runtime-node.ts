import { CronExpressionParser } from 'cron-parser'

import type { JobBackend } from '../jobs/job-backend.js'
import { createHandlerQueue, type HandlerQueue } from '../jobs/queue-client.js'
import {
  generateNewTraceContext,
  type TraceContext,
} from '../observability/trace-context-propagation.js'

import type { CronLock } from './cron-lock.js'
import type { CronContext, CronDefinition } from './cron-types.js'

/**
 * In-process cron scheduler, run by `loopzero start` (and by `loopzero dev --crons`).
 *
 * Algorithm:
 *   - For each cron, compute `nextFireAt = cron-parser.next()`.
 *   - Schedule a `setTimeout(handler, nextFireAt - now)`.
 *   - After handler invocation (sync return or Promise scheduled), recompute
 *     next fire from CURRENT time (drift-free vs scheduled time).
 *
 * Per-cron isolation (EC-109):
 *   - Each cron's handler invocation is fire-and-forget (`void` scheduled).
 *     A hanging handler does NOT block the scheduler loop nor other crons.
 *   - `concurrency: 'forbid'` (default) tracks an in-flight flag per-cron;
 *     subsequent ticks skip + warn while the in-flight flag is set.
 *   - `concurrency: 'allow'` runs handlers concurrently — caller's responsibility.
 *
 * Several processes (replicas) each run this scheduler under `loopzero start`. Without a `lock`,
 * each one fires every tick. With one, each tick asks the lock first and only the process that
 * gets `true` runs the handler (getloopscale/loopzero#1016). A lock that fails skips the tick and logs
 * the error: running unguarded would repeat the side effect on every replica, which is the defect
 * the lock exists for.
 *
 * Serverless targets use platform-native triggers (T1.5 adapter translators), which fire once.
 */

export interface CronSchedulerOptions {
  /** Shared lock deciding which process runs each tick. Absent: this process runs every tick. */
  lock?: CronLock
  /** Backend behind `ctx.queue`. Absent: `ctx.queue` calls reject. */
  backend?: JobBackend
}

export interface CronScheduler {
  start(): void
  stop(): void
}

interface CronJobState {
  readonly def: CronDefinition
  inFlight: boolean
  timer: NodeJS.Timeout | null
  abortController: AbortController | null
  lockToken?: number
}

/** The invocation's own queue and outbox, its jobs carrying the cron's trace. */
function queueFor(backend: JobBackend | undefined, trace: TraceContext): HandlerQueue {
  return createHandlerQueue(backend, {
    traceparent: `00-${trace.trace_id}-${trace.span_id}-${trace.flags}`,
  })
}

/**
 * Fire the latest tick that passed while no process ran this cron, once. The lock decides as for
 * any tick, so replicas starting together fire it once between them. Errors are logged, never
 * thrown: a failed catch-up must not stop the scheduler.
 */
async function catchUpMissedTick(
  def: CronDefinition,
  lock: CronLock | undefined,
  fire: (missed: Date) => void,
): Promise<void> {
  if (lock?.lastFired === undefined) {
    console.warn(
      `[loopzero:cron] "${def.name}" declares catchUp but no cron lock records fired ticks ` +
        '(configure a Postgres jobs backend or a lock with lastFired); no missed tick is fired.',
    )
    return
  }
  const missed = CronExpressionParser.parse(def.schedule, { tz: 'UTC', currentDate: new Date() })
    .prev()
    .toDate()
  try {
    const last = await lock.lastFired(def.name)
    if (last === null || last.getTime() >= missed.getTime()) return
    if (await lock.acquire(def.name, missed)) fire(missed)
  } catch (err) {
    console.error(
      `[loopzero:cron] "${def.name}" could not catch up the tick at ${missed.toISOString()}:`,
      err instanceof Error ? err.message : err,
    )
  }
}

/** A config file is plain JS: reject a `lock` that cannot answer before any tick asks it. */
function assertCronLock(lock: CronLock | undefined): void {
  const candidate = lock as { acquire?: unknown } | null | undefined
  if (candidate !== undefined && typeof candidate?.acquire !== 'function') {
    throw new TypeError(
      'createCronScheduler: `lock` must be an object with an `acquire(name, scheduledAt)` method returning Promise<boolean>.',
    )
  }
}

export function createCronScheduler(
  definitions: readonly CronDefinition[],
  options: CronSchedulerOptions = {},
): CronScheduler {
  const lock = options.lock
  assertCronLock(lock)
  const states: CronJobState[] = definitions.map((def) => ({
    def,
    inFlight: false,
    timer: null,
    abortController: null,
  }))

  let started = false

  /** Run the tick if the lock (when there is one) gives it to this process. */
  const fireIfLockAllows = (state: CronJobState, scheduledAt: Date): void => {
    if (lock === undefined) {
      state.timer = null
      runTick(state, scheduledAt)
      scheduleNext(state, scheduledAt)
      return
    }
    state.timer = null
    // Schedule the next tick now: an acquire that never settles must not stop this cron.
    scheduleNext(state, scheduledAt)
    const token = (state.lockToken = (state.lockToken ?? 0) + 1)
    const superseded = (): boolean => state.lockToken !== token || !started
    // A synchronous throw from `acquire` is treated like a rejection.
    void Promise.resolve()
      .then(() => lock.acquire(state.def.name, scheduledAt))
      .then(
        (won) => {
          if (!won) return
          if (superseded()) {
            console.warn(
              `[loopzero:cron] "${state.def.name}" skipped tick at ${scheduledAt.toISOString()} ` +
                '— the cron lock answered after the next tick was already scheduled.',
            )
            return
          }
          runTick(state, scheduledAt)
        },
        (err: unknown) => {
          console.error(
            `[loopzero:cron] "${state.def.name}" skipped tick at ${scheduledAt.toISOString()}: ` +
              'the cron lock could not be acquired:',
            err instanceof Error ? err.message : err,
          )
        },
      )
  }

  /** Run the handler for one tick. The caller owns `state.timer`. */
  const runTick = (state: CronJobState, scheduledAt: Date): void => {
    if (state.inFlight && state.def.concurrency === 'forbid') {
      console.warn(
        `[loopzero:cron] "${state.def.name}" skipped tick at ${scheduledAt.toISOString()} ` +
          '— previous handler still running (concurrency: forbid).',
      )
      return
    }
    state.inFlight = true
    state.abortController = new AbortController()
    const traceCtx = generateNewTraceContext()
    const handlerQueue = queueFor(options.backend, traceCtx)
    const ctx: CronContext = {
      traceId: traceCtx.trace_id,
      queue: handlerQueue.queue,
      scheduledAt,
      signal: state.abortController.signal,
    }

    // Fire-and-forget (EC-109): a hanging handler must not block the loop or other crons.
    void Promise.resolve()
      .then(async () => {
        await state.def.handler(ctx)
        await handlerQueue.flush()
      })
      .catch((err: unknown) => {
        handlerQueue.discard()
        console.error(
          `[loopzero:cron] "${state.def.name}" handler error:`,
          err instanceof Error ? err.message : err,
        )
      })
      .finally(() => {
        state.inFlight = false
      })
  }

  /**
   * Schedule the tick after `fired` (the tick that just fired, when there is one). A timer may fire a
   * millisecond before its time, and the next tick counted from that moment would be the same tick again,
   * which then loses the lock to itself (getloopscale/loopzero#214).
   */
  const scheduleNext = (state: CronJobState, fired?: Date): void => {
    if (!started) return
    const now = Date.now()
    const interval = CronExpressionParser.parse(state.def.schedule, {
      tz: 'UTC',
      currentDate: new Date(fired === undefined ? now : Math.max(now, fired.getTime())),
    })
    const next = interval.next().toDate()
    const delayMs = Math.max(0, next.getTime() - Date.now())
    state.timer = setTimeout(() => {
      fireIfLockAllows(state, next)
    }, delayMs)
    // No .unref(): the timer must keep the event loop alive.
  }

  return {
    start(): void {
      if (started) return
      started = true
      for (const state of states) {
        scheduleNext(state)
        if (state.def.catchUp !== 'latest') continue
        void catchUpMissedTick(state.def, lock, (missed) => {
          if (started) runTick(state, missed)
        })
      }
    },
    stop(): void {
      started = false
      for (const state of states) {
        if (state.timer) {
          clearTimeout(state.timer)
          state.timer = null
        }
        state.abortController?.abort()
        state.abortController = null
      }
    },
  }
}
