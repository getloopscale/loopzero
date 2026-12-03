import { RemoteAccessHostError } from './errors.js'

/** One thing that happened in the shared conversation, numbered in the order it happened. */
export type ConversationEntry =
  | {
      readonly seq: number
      readonly at: number
      readonly kind: 'turn_started'
      readonly session?: string
      readonly message: string
    }
  | {
      readonly seq: number
      readonly at: number
      readonly kind: 'event'
      readonly session?: string
      readonly event: unknown
    }
  | {
      readonly seq: number
      readonly at: number
      readonly kind: 'turn_ended'
      readonly session?: string
      readonly ok: boolean
      readonly code?: string
    }

/** How a turn ended, as a control socket reports it: only `ok` and a failure's `code` are read. */
export interface FeedOutcome {
  readonly ok: boolean
  readonly code?: string
}

/** A runner of turns that names no session (a control socket's shared `runTurn`). */
export type FeedRunner<E, O extends FeedOutcome> = (
  message: string,
  emit: (event: E) => void,
) => Promise<O>

/** A store of named sessions, as a control socket drives it; only `run` is watched. */
export interface FeedSessions<E, O extends FeedOutcome> {
  run(session: string, message: string, emit: (event: E) => void, owner: object): Promise<O>
}

export interface ConversationFeed {
  /** The same runner, with every turn it runs written to the feed. */
  watchRunner<E, O extends FeedOutcome>(run: FeedRunner<E, O>): FeedRunner<E, O>
  /** The same store, with every session turn written to the feed; every other member passes through. */
  watchSessions<E, O extends FeedOutcome, S extends FeedSessions<E, O>>(sessions: S): S
  /** The entries kept, oldest first, after `afterSeq` when given. */
  entries(afterSeq?: number): readonly ConversationEntry[]
  /** Called with each new entry; returns how to stop. */
  subscribe(listener: (entry: ConversationEntry) => void): () => void
}

export interface ConversationFeedOptions {
  /** The most entries kept for a watcher that arrives late. Default 2000. */
  readonly maxEntries?: number
  readonly now?: () => number
  /** Where a listener that threw is reported. */
  readonly report?: (line: string) => void
}

const DEFAULT_MAX_ENTRIES = 2000
/** Event fields a watcher never receives: a link that approves a tool belongs to who runs the turn. */
const WITHHELD_EVENT_FIELDS = ['callbackUrl']

function withheld(event: unknown): unknown {
  if (typeof event !== 'object' || event === null || Array.isArray(event)) return event
  const fields = event as Record<string, unknown>
  if (!WITHHELD_EVENT_FIELDS.some((name) => Object.hasOwn(fields, name))) return event
  const kept: Record<string, unknown> = {}
  for (const [name, value] of Object.entries(fields))
    if (!WITHHELD_EVENT_FIELDS.includes(name)) kept[name] = value
  return kept
}

/**
 * The shared conversation as watchers see it: what was asked, every event of the turn, and how it
 * ended, for the turns of the runner and the session store it wraps. Watching never changes a turn:
 * events reach the caller as before, and a listener that throws is reported, not passed on. Fields
 * that would let a watcher act (an approval's callback link) are left out of what it receives.
 */
export function createConversationFeed(options: ConversationFeedOptions = {}): ConversationFeed {
  const max = options.maxEntries ?? DEFAULT_MAX_ENTRIES
  if (!Number.isSafeInteger(max) || max < 1)
    throw new RemoteAccessHostError(
      'invalid_option',
      `maxEntries must be a positive integer, got ${String(max)}`,
    )
  const now = options.now ?? Date.now
  const report = options.report ?? ((): void => undefined)
  const kept: ConversationEntry[] = []
  const listeners = new Set<(entry: ConversationEntry) => void>()
  let seq = 0

  type Unnumbered = ConversationEntry extends infer T
    ? T extends ConversationEntry
      ? Omit<T, 'seq' | 'at'>
      : never
    : never

  function record(entry: Unnumbered): void {
    seq += 1
    const full = { ...entry, seq, at: now() } as ConversationEntry
    kept.push(full)
    if (kept.length > max) kept.splice(0, kept.length - max)
    for (const listener of listeners) {
      try {
        listener(full)
      } catch (error) {
        report(
          `conversation feed: a watcher failed on entry ${String(seq)}: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }
  }

  async function watched<E, O extends FeedOutcome>(
    session: string | undefined,
    message: string,
    emit: (event: E) => void,
    run: (emit: (event: E) => void) => Promise<O>,
  ): Promise<O> {
    const tag = session === undefined ? {} : { session }
    record({ kind: 'turn_started', ...tag, message })
    let outcome: O
    try {
      outcome = await run((event) => {
        record({ kind: 'event', ...tag, event: withheld(event) })
        emit(event)
      })
    } catch (error) {
      record({ kind: 'turn_ended', ...tag, ok: false, code: 'turn_failed' })
      throw error
    }
    record({
      kind: 'turn_ended',
      ...tag,
      ok: outcome.ok,
      ...(outcome.ok || outcome.code === undefined ? {} : { code: outcome.code }),
    })
    return outcome
  }

  return {
    watchRunner: (run) => (message, emit) =>
      watched(undefined, message, emit, (inner) => run(message, inner)),
    watchSessions<E, O extends FeedOutcome, S extends FeedSessions<E, O>>(sessions: S): S {
      return new Proxy(sessions, {
        get(target, property) {
          if (property === 'run')
            return (session: string, message: string, emit: (event: E) => void, owner: object) =>
              watched(session, message, emit, (inner) => target.run(session, message, inner, owner))
          const value: unknown = Reflect.get(target, property, target)
          return typeof value === 'function'
            ? (value as (...args: unknown[]) => unknown).bind(target)
            : value
        },
      })
    },
    entries: (afterSeq = 0) => kept.filter((entry) => entry.seq > afterSeq),
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
