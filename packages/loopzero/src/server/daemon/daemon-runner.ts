import type { JobBackend } from '../jobs/job-backend.js'
import { createLogger, type LoopZeroLogger } from '../observability/logger.js'

import { createDaemonQueue } from './daemon-queue.js'
import type { DaemonDefinition, DaemonStop } from './daemon-types.js'

/** First wait after a failed `start`; it doubles after each further failure. */
const FIRST_RETRY_MS = 1_000
/** Longest wait between two `start` attempts. */
const MAX_RETRY_MS = 60_000
/** Same default as the wait `loopzero start` gives its background work on SIGTERM. */
const DEFAULT_STOP_TIMEOUT_MS = 20_000

/** The clock the runner schedules retries and the stop timeout on. Injected by tests. */
export interface DaemonTimers {
  setTimeout(callback: () => void, ms: number): ReturnType<typeof setTimeout>
  clearTimeout(handle: ReturnType<typeof setTimeout>): void
}

export interface DaemonRunnerOptions {
  /** How long `stop()` waits for the stop functions before it resolves anyway. Default 20 000 ms. */
  readonly stopTimeoutMs?: number
  /** Where failures are logged, and the parent of each daemon's `ctx.log`. */
  readonly logger?: LoopZeroLogger
  readonly timers?: DaemonTimers
  /** Backend behind `ctx.queue`. Absent: `ctx.queue.enqueue` rejects. */
  readonly backend?: JobBackend
}

export interface DaemonRunner {
  /** Call every daemon's `start`. A second call while running is a no-op. */
  start(): void
  /**
   * Abort the shared signal, cancel pending retries and call each stop function, in parallel.
   * Resolves when they all settled or after `stopTimeoutMs`, whichever comes first.
   */
  stop(): Promise<void>
}

interface DaemonState {
  readonly definition: DaemonDefinition
  failures: number
  retry: ReturnType<typeof setTimeout> | undefined
  /** The `start` call in progress, so `stop()` can wait for it and stop what it opened. */
  starting: Promise<void> | undefined
  stopFn: DaemonStop | undefined
}

const realTimers: DaemonTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => {
    clearTimeout(handle)
  },
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Supervise long-lived daemons in this process. Each daemon is isolated: a `start` that throws or
 * rejects is logged with the daemon's name and retried after 1 s, 2 s, 4 s and so on up to 60 s,
 * while the others and the server keep running. A `start` that resolved is not called again: a
 * connection that drops later is the daemon's to reopen, because only it knows whether its client
 * library already does.
 */
export function createDaemonRunner(
  definitions: readonly DaemonDefinition[],
  options: DaemonRunnerOptions = {},
): DaemonRunner {
  const timers = options.timers ?? realTimers
  const logger = options.logger ?? createLogger({ context: { component: 'loopzero:daemon' } })
  const stopTimeoutMs = options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS
  const queue = createDaemonQueue(options.backend)
  const states: DaemonState[] = definitions.map((definition) => ({
    definition,
    failures: 0,
    retry: undefined,
    starting: undefined,
    stopFn: undefined,
  }))
  let controller: AbortController | undefined

  const attempt = async (state: DaemonState, signal: AbortSignal): Promise<void> => {
    const { name } = state.definition
    try {
      const stopFn = await state.definition.start({
        signal,
        log: logger.child({ daemon: name }),
        queue,
      })
      state.failures = 0
      if (typeof stopFn === 'function') state.stopFn = stopFn
    } catch (err) {
      if (signal.aborted) return
      const retryInMs = Math.min(FIRST_RETRY_MS * 2 ** state.failures, MAX_RETRY_MS)
      state.failures += 1
      logger.error(
        `daemon "${name}" failed to start: ${describe(err)}. Retrying in ${String(retryInMs / 1000)}s.`,
        { daemon: name, retryInMs },
      )
      state.retry = timers.setTimeout(() => {
        state.retry = undefined
        launch(state, signal)
      }, retryInMs)
    }
  }

  const launch = (state: DaemonState, signal: AbortSignal): void => {
    if (signal.aborted) return
    const starting = attempt(state, signal)
    state.starting = starting
    void starting.finally(() => {
      if (state.starting === starting) state.starting = undefined
    })
  }

  const stopOne = async (state: DaemonState): Promise<void> => {
    if (state.retry !== undefined) {
      timers.clearTimeout(state.retry)
      state.retry = undefined
    }
    // A start still in progress may yet return a stop function; wait for it so its connection is
    // closed too.
    await state.starting
    const stopFn = state.stopFn
    state.stopFn = undefined
    if (stopFn === undefined) return
    try {
      await stopFn()
    } catch (err) {
      logger.error(`daemon "${state.definition.name}" failed to stop: ${describe(err)}`, {
        daemon: state.definition.name,
      })
    }
  }

  return {
    start(): void {
      if (controller !== undefined) return
      const current = new AbortController()
      controller = current
      for (const state of states) {
        state.failures = 0
        launch(state, current.signal)
      }
    },
    async stop(): Promise<void> {
      if (controller === undefined) return
      controller.abort()
      controller = undefined
      let timeout: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.allSettled(states.map(stopOne)),
        new Promise<void>((resolve) => {
          timeout = timers.setTimeout(resolve, stopTimeoutMs)
        }),
      ])
      if (timeout !== undefined) timers.clearTimeout(timeout)
    },
  }
}
