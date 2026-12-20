/**
 * M39 — the in-process thread→run registry.
 *
 * A thread is the existing `sessionId` (the SDK conversation key). This registry
 * tracks, per thread, the single ACTIVE run, a FIFO queue of follow-ups to
 * dispatch as continuations, and one-shot "next run" waiters (so a client can
 * subscribe to a thread before posting a message and attach when the run starts).
 *
 * Pure state only — it never starts a run or touches the transport. The route
 * layer owns dispatch: on `endRun` it receives the next queued follow-up (if any)
 * and starts the continuation over the M37 durable transport.
 *
 * Single-process contract. With `setThreadRunStore`, the registry
 * also writes each thread's active run into a shared store, so a subscriber on
 * another instance finds the run (`thread-run-store.ts`). Queues and waiters stay
 * in the instance that runs the thread.
 */

import { getThreadRunStore, type ThreadRunStore } from './thread-run-store.js'

/** A follow-up message queued on an active thread, dispatched as a continuation. */
export interface FollowUp {
  readonly message: string
}

export interface ThreadRunRegistry {
  /** The active runId for a thread, or `null` when the thread is idle. */
  getActive(sessionId: string): string | null
  /** Mark a run started for a thread (sets it active; fires + clears one-shot waiters). */
  startRun(sessionId: string, runId: string): void
  /**
   * Mark `runId` ended for a thread. A no-op unless `runId` is the current active
   * run (a stale terminal never clears a newer run). Clears the active run and
   * returns the next FIFO follow-up to dispatch as a continuation, or `undefined`.
   */
  endRun(sessionId: string, runId: string): FollowUp | undefined
  /** FIFO-enqueue a follow-up on a thread (dispatched when the active run ends). */
  queue(sessionId: string, followUp: FollowUp): void
  /**
   * Register a ONE-SHOT waiter fired with the runId of the NEXT run started on
   * this thread. Returns an unsubscribe fn. Used by subscribe-by-thread on an
   * idle thread (attach when the next run starts).
   */
  onNextRun(sessionId: string, cb: (runId: string) => void): () => void
}

interface ThreadState {
  activeRunId: string | null
  readonly queue: FollowUp[]
  readonly waiters: Set<(runId: string) => void>
}

interface ThreadRunRegistryOptions {
  /** The shared store this registry writes active runs into, read at each write. */
  readonly mirror?: () => ThreadRunStore | undefined
}

/**
 * Write one thread's changes to the shared store in the order they happened. A refused write is
 * logged with the thread id and does not stop the run.
 */
function createThreadRunMirror(
  store: () => ThreadRunStore | undefined,
): (sessionId: string, write: (target: ThreadRunStore) => Promise<void>) => void {
  const chains = new Map<string, Promise<void>>()
  return (sessionId, write) => {
    const target = store()
    if (target === undefined) return
    const next = (chains.get(sessionId) ?? Promise.resolve())
      .then(() => write(target))
      .catch((error: unknown) => {
        console.error(
          `[loopzero] thread ${sessionId}: the shared thread run store refused a write, so a subscriber on another instance may not find its run:`,
          error,
        )
      })
    chains.set(sessionId, next)
    void next.finally(() => {
      if (chains.get(sessionId) === next) chains.delete(sessionId)
    })
  }
}

export function createInProcessThreadRunRegistry(
  options: ThreadRunRegistryOptions = {},
): ThreadRunRegistry {
  const threads = new Map<string, ThreadState>()
  const mirror = createThreadRunMirror(options.mirror ?? (() => undefined))
  const ensure = (sessionId: string): ThreadState => {
    let s = threads.get(sessionId)
    if (s === undefined) {
      s = { activeRunId: null, queue: [], waiters: new Set() }
      threads.set(sessionId, s)
    }
    return s
  }

  return {
    getActive(sessionId) {
      return threads.get(sessionId)?.activeRunId ?? null
    },
    startRun(sessionId, runId) {
      const s = ensure(sessionId)
      s.activeRunId = runId
      mirror(sessionId, (store) => store.setActive(sessionId, runId))
      // Fire one-shot waiters, then clear them (single-threaded → no re-entrancy race).
      const waiters = [...s.waiters]
      s.waiters.clear()
      for (const cb of waiters) cb(runId)
    },
    endRun(sessionId, runId) {
      const s = threads.get(sessionId)
      if (s?.activeRunId !== runId) return undefined
      s.activeRunId = null
      mirror(sessionId, (store) => store.clearActive(sessionId, runId))
      return s.queue.shift()
    },
    queue(sessionId, followUp) {
      ensure(sessionId).queue.push(followUp)
    },
    onNextRun(sessionId, cb) {
      const s = ensure(sessionId)
      s.waiters.add(cb)
      return () => {
        s.waiters.delete(cb)
      }
    },
  }
}

let serverRegistry: ThreadRunRegistry | undefined

/** Process-wide singleton (mirrors `getRunEventCache` / `getApprovalRegistry`). */
export function getThreadRunRegistry(): ThreadRunRegistry {
  serverRegistry ??= createInProcessThreadRunRegistry({ mirror: getThreadRunStore })
  return serverRegistry
}
