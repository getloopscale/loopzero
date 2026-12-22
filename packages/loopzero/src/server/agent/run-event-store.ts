/**
 * A run event store shared by several server instances, so a client whose reconnect lands on an
 * instance that did not stream the run still resumes it from `Last-Event-ID`.
 *
 * The instance that streams a run keeps its in-memory {@link RunEventCache}, which stays synchronous
 * and is what local subscribers attach to. When a store is set, that cache also writes every run it
 * starts, every frame and the end into the store, in order and without blocking the stream. An
 * instance that does not know a run reads it from the store and polls it until the run ends.
 *
 * With no store set (the default) nothing is shared and a reconnect to another instance answers 404,
 * as before.
 */

import { processSlot } from '../../core/process-singleton.js'
/** One frame as the store keeps it: the same shape as the cache's `CachedFrame`. */
export interface StoredFrame {
  readonly seq: number
  readonly data: string
}

/** What the store holds for one run. */
export interface StoredRun {
  /** False when no instance wrote this run, or it was pruned after it ended. */
  readonly known: boolean
  /** Frames with `seq > afterSeq`, in order. */
  readonly frames: readonly StoredFrame[]
  /** True once the instance streaming the run recorded its end. */
  readonly ended: boolean
}

/** A store every server instance can reach. Writes for one run arrive in order. */
export interface RunEventStore {
  /** Record that `runId` started, before its first frame. Idempotent. */
  begin(runId: string): Promise<void>
  /** Record one frame. A frame whose `seq` the store already holds is ignored. */
  append(runId: string, frame: StoredFrame): Promise<void>
  /** Record that `runId` ended. Idempotent. */
  end(runId: string): Promise<void>
  /** The run's frames after `afterSeq`, and whether it ended. */
  read(runId: string, afterSeq: number): Promise<StoredRun>
}

// Per process, not per module instance: `loopzero start` reads it from another bundle chunk.
const serverStore = processSlot<RunEventStore>('run-event-store')

/**
 * Share runs between server instances through `store`; `undefined` turns sharing off. Set it at
 * startup, before the first run streams: a run that started earlier was not written to the store.
 */
export function setRunEventStore(store: RunEventStore | undefined): void {
  serverStore.set(store)
}

/** The store set with {@link setRunEventStore}, if any. */
export function getRunEventStore(): RunEventStore | undefined {
  return serverStore.get()
}

interface MemoryRun {
  readonly frames: StoredFrame[]
  ended: boolean
}

/**
 * A store in this process's memory: several instances in one process (tests, an embedded server
 * with more than one listener) share runs through it. It keeps every run until the process exits.
 */
export function createInMemoryRunEventStore(): RunEventStore {
  const runs = new Map<string, MemoryRun>()
  const runOf = (runId: string): MemoryRun => {
    let run = runs.get(runId)
    if (run === undefined) {
      run = { frames: [], ended: false }
      runs.set(runId, run)
    }
    return run
  }
  return {
    begin: (runId) => {
      runOf(runId)
      return Promise.resolve()
    },
    append: (runId, frame) => {
      const run = runOf(runId)
      if (!run.frames.some((held) => held.seq === frame.seq)) run.frames.push(frame)
      return Promise.resolve()
    },
    end: (runId) => {
      runOf(runId).ended = true
      return Promise.resolve()
    },
    read: (runId, afterSeq) => {
      const run = runs.get(runId)
      if (run === undefined) return Promise.resolve({ known: false, frames: [], ended: false })
      return Promise.resolve({
        known: true,
        frames: run.frames.filter((frame) => frame.seq > afterSeq),
        ended: run.ended,
      })
    },
  }
}

/**
 * Writes one cache's runs into a store: per run, each write waits for the one before it, so the
 * store sees `begin`, the frames and `end` in the order the stream produced them. A write the store
 * refuses is logged with the run id and does not stop the stream, whose local subscribers are served
 * from memory; a reconnect on another instance may then miss frames, which the log says.
 */
export function createRunEventMirror(
  store: () => RunEventStore | undefined,
): (runId: string, write: (target: RunEventStore) => Promise<void>, last?: boolean) => void {
  const chains = new Map<string, Promise<void>>()
  return (runId, write, last = false) => {
    const target = store()
    if (target === undefined) return
    const previous = chains.get(runId) ?? Promise.resolve()
    const next = previous
      .then(() => write(target))
      .catch((error: unknown) => {
        console.error(
          `[loopzero] run ${runId}: the shared run event store refused a write, so a reconnect on another instance may miss frames:`,
          error,
        )
      })
    chains.set(runId, next)
    if (last) {
      void next.finally(() => {
        if (chains.get(runId) === next) chains.delete(runId)
      })
    }
  }
}
