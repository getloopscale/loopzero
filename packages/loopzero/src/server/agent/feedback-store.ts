/**
 * Where the feedback on an agent's runs is kept. The server exports spans and stores none, so a
 * rating names its trace by id and lives here.
 */

import { processSlot } from '../../core/process-singleton.js'

/** What a person or a scorer said about one run. */
export interface Feedback {
  readonly id: string
  readonly agentName: string
  /** The trace of the run: 32 hex characters, from the run's `x-loopzero-trace-id` header. */
  readonly traceId: string
  /** One span of that trace, when the feedback is about a step. 16 hex characters. */
  readonly spanId?: string
  /** What was rated. `rating` unless the caller names it; a scorer's name for its scores. */
  readonly name: string
  /** From 0, the worst, to 1, the best. */
  readonly value: number
  readonly comment?: string
  /** The id `server/context.ts` gave the caller; `null` for an anonymous one and for a scorer. */
  readonly author: string | null
  readonly source: 'person' | 'scorer'
  /** Milliseconds since the epoch. */
  readonly createdAt: number
  readonly updatedAt: number
}

export interface FeedbackQuery {
  readonly agentName: string
  readonly traceId?: string
  /** Only what this person wrote; `null` for the anonymous ones. Absent: everybody's, and scores. */
  readonly author?: string | null
  readonly limit: number
}

export interface FeedbackChange {
  readonly value: number
  /** Absent removes the comment. */
  readonly comment?: string
  readonly updatedAt: number
}

/** A store every server instance can reach. */
export interface FeedbackStore {
  create(feedback: Feedback): Promise<void>
  /** The latest first. */
  list(query: FeedbackQuery): Promise<Feedback[]>
  /** Replace what `author` said, in one step; `undefined` when they wrote no feedback with that id. */
  update(
    key: { readonly id: string; readonly agentName: string; readonly author: string },
    change: FeedbackChange,
  ): Promise<Feedback | undefined>
}

/** `feedback` with `change` applied. */
function changedFeedback(feedback: Feedback, change: FeedbackChange): Feedback {
  const { comment: _replaced, ...rest } = feedback
  return { ...rest, ...change }
}

const MAX_IN_MEMORY = 10_000

/**
 * Feedback in this process's memory: lost on a restart, and unknown to another instance. It keeps the
 * latest 10000.
 */
export function createInMemoryFeedbackStore(): FeedbackStore {
  const entries = new Map<string, Feedback>()
  return {
    create: (feedback) => {
      entries.set(feedback.id, feedback)
      if (entries.size > MAX_IN_MEMORY) {
        for (const oldest of entries.keys()) {
          entries.delete(oldest)
          break
        }
      }
      return Promise.resolve()
    },
    list: ({ agentName, traceId, author, limit }) => {
      const found = [...entries.values()].filter(
        (entry) =>
          entry.agentName === agentName &&
          (traceId === undefined || entry.traceId === traceId) &&
          (author === undefined || (entry.source === 'person' && entry.author === author)),
      )
      found.reverse()
      return Promise.resolve(found.slice(0, limit))
    },
    update: ({ id, agentName, author }, change) => {
      const entry = entries.get(id)
      if (entry?.agentName !== agentName || entry.author !== author) {
        return Promise.resolve(undefined)
      }
      const changed = changedFeedback(entry, change)
      entries.set(id, changed)
      return Promise.resolve(changed)
    },
  }
}

// Per process, not per module instance: `loopzero start` reads it from another bundle chunk.
const serverStore = processSlot<FeedbackStore>('feedback-store')

/** Keep feedback in `store`; `undefined` goes back to this process's memory. Set it at startup. */
export function setFeedbackStore(store: FeedbackStore | undefined): void {
  serverStore.set(store ?? createInMemoryFeedbackStore())
}

export function getFeedbackStore(): FeedbackStore {
  const store = serverStore.get()
  if (store !== undefined) return store
  const created = createInMemoryFeedbackStore()
  serverStore.set(created)
  return created
}
