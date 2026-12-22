/**
 * Which run is active on each thread, shared by several server instances, so a client subscribing
 * to a thread on one instance finds the run another instance is streaming. The in-process
 * {@link ThreadRunRegistry} stays the source of truth for the instance running a thread: it writes
 * each start and end here. Follow-up queues and next-run waiters stay in that instance.
 */

import { processSlot } from '../../core/process-singleton.js'

/** Shared active-run lookup. */
export interface ThreadRunStore {
  /** Record `runId` as the thread's active run. */
  setActive(sessionId: string, runId: string): Promise<void>
  /** Clear the thread's active run, only when it is still `runId`. */
  clearActive(sessionId: string, runId: string): Promise<void>
  /** The thread's active run, or `null`. */
  getActive(sessionId: string): Promise<string | null>
}

// Per process, not per module instance: `loopzero start` reads it from another bundle chunk.
const serverStore = processSlot<ThreadRunStore>('thread-run-store')

/** Share active runs between server instances through `store`; `undefined` turns sharing off. */
export function setThreadRunStore(store: ThreadRunStore | undefined): void {
  serverStore.set(store)
}

/** The store set with {@link setThreadRunStore}, if any. */
export function getThreadRunStore(): ThreadRunStore | undefined {
  return serverStore.get()
}

/** A thread run store in this process's memory, for several instances in one process. */
export function createInMemoryThreadRunStore(): ThreadRunStore {
  const active = new Map<string, string>()
  return {
    setActive: (sessionId, runId) => {
      active.set(sessionId, runId)
      return Promise.resolve()
    },
    clearActive: (sessionId, runId) => {
      if (active.get(sessionId) === runId) active.delete(sessionId)
      return Promise.resolve()
    },
    getActive: (sessionId) => Promise.resolve(active.get(sessionId) ?? null),
  }
}
