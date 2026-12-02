/**
 * Turn control for a chat assistant: which turns each conversation is running, and the four chat
 * commands that act on them (`/stop`, `/steer`, `/think`, `/new`).
 *
 * A chat surface (a messaging channel, a web chat, a terminal) begins a {@link TrackedTurn} for every
 * model turn it runs under the conversation's key, and attaches the run's `cancel` and a `steer`
 * once it has them. The commands then reach the running turn by key alone: no lease on the session's
 * agent, no agent opened just to answer `/stop`.
 *
 * Queueing stays where it belongs: the SDK agent runs one turn at a time and queues a message sent
 * while a turn runs (`SendOptions.queueMode`). This module only tracks, cancels, steers, keeps the
 * conversation's reasoning effort, and resets.
 *
 * A turn `/stop` cancelled is reported as `cancelled`, its own outcome, never as a failure: the
 * person asked for it, so no error reply is owed.
 */
import { LoopZeroAgentError } from 'loopzero-sdk/errors'

import type { SessionCommandHandlers } from './session-commands.js'

/** Why a turn control refused a request. Stable, machine-readable. */
export type TurnControlErrorCode = 'invalid_effort' | 'cancel_failed'

/** A turn control refused a request, or a turn's own `cancel` failed while `/stop` ran. */
export class TurnControlError extends LoopZeroAgentError {
  override readonly name = 'TurnControlError'
  declare readonly code: TurnControlErrorCode
  /** The conversation key the request was about. */
  readonly key: string

  constructor(
    code: TurnControlErrorCode,
    key: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    // The same input is refused the same way, and a cancel that threw is not retried blindly.
    super(message, { code, isRetryable: false, ...options })
    this.key = key
  }
}

/** What a surface hands over about a running turn, as soon as it has it. Both are optional. */
export interface TurnHooks {
  /** Ends the turn now (abort its model request, cancel its run). */
  readonly cancel?: () => void | Promise<void>
  /** Injects `note` into the running turn, for example `agent.send(note, { queueMode: 'steer' })`. */
  readonly steer?: (note: string) => Promise<unknown>
}

/** How a tracked turn ended, as the surface should report it. */
export type TurnSettlement =
  | { readonly kind: 'answered' }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'failed'; readonly error: unknown }

/** One model turn of one conversation, from the moment it is begun until `end()`. */
export interface TrackedTurn {
  /** The conversation key the turn was begun under. */
  readonly key: string
  /** Whether `/stop` or a reset cancelled this turn. */
  readonly cancelled: boolean
  /**
   * Hand over the run's `cancel` and `steer` once they exist. A turn already cancelled by a `/stop`
   * that came before its `cancel` is cancelled at once. Later hooks replace earlier ones.
   */
  attach(hooks: TurnHooks): Promise<void>
  /** Stop tracking the turn. Idempotent. */
  end(): void
  /**
   * How the turn ended: `cancelled` whenever it was cancelled, whatever error that left behind;
   * otherwise `failed` with the failure given, or `answered`. Does not end the turn.
   */
  settle(failure?: { readonly error: unknown }): TurnSettlement
}

/** Per-conversation turn control. Keys are the surface's conversation keys (a session key). */
export interface TurnControl<Level extends string = string> {
  /** The reasoning effort levels `/think` accepts, in order. Empty: the control keeps no effort. */
  readonly effortLevels: readonly Level[]
  /** Begin tracking a turn of `key`. Call `end()` on the result once the turn is over. */
  begin(key: string, hooks?: TurnHooks): TrackedTurn
  /** How many turns of `key` are being tracked now, cancellable or not. */
  running(key: string): number
  /**
   * Cancel every cancellable turn of `key` not cancelled yet, and resolve how many were cancelled;
   * 0 when none ran.
   * Every turn is tried; a `cancel` that throws rejects with {@link TurnControlError} `cancel_failed`
   * once the others have been tried.
   */
  stop(key: string): Promise<number>
  /** Inject `note` into the latest steerable turn of `key`. `false`: nothing runs that can be steered. */
  steer(key: string, note: string): Promise<boolean>
  /**
   * Set the reasoning effort of `key` and return the level. The level is matched without regard to
   * case. Throws {@link TurnControlError} `invalid_effort` for a level not in `effortLevels`.
   */
  setEffort(key: string, level: string): Level
  /** The effort `setEffort` set for `key`, or `undefined` for the app's default. */
  effort(key: string): Level | undefined
  /**
   * Start `key` afresh: cancel its running turns, run `resetSession` (the app's own reset, a session
   * pool's `reset` for example), then forget its effort. A `resetSession` that throws leaves the
   * effort as it was and rejects with that error.
   */
  reset(key: string, resetSession: () => Promise<void>): Promise<{ readonly stopped: number }>
}

export interface TurnControlOptions<Level extends string> {
  /** The levels `/think` accepts. Default: none, and `turnCommandHandlers` then omits `/think`. */
  readonly effortLevels?: readonly Level[]
  /**
   * Told when the effort of `key` changes (`undefined`: back to the default), for example to rebuild
   * the conversation's agent so its next turn runs at that effort.
   */
  readonly onEffort?: (key: string, level: Level | undefined) => void
}

interface TurnEntry {
  hooks: TurnHooks
  cancelled: boolean
}

/** Create a turn control. State lives in memory, for the life of the process. */
export function createTurnControl<Level extends string = string>(
  options: TurnControlOptions<Level> = {},
): TurnControl<Level> {
  const effortLevels = [...(options.effortLevels ?? [])]
  const turns = new Map<string, Set<TurnEntry>>()
  const efforts = new Map<string, Level>()
  const turnsOf = (key: string): Set<TurnEntry> => turns.get(key) ?? new Set<TurnEntry>()

  const cancelEntry = async (entry: TurnEntry): Promise<void> => {
    entry.cancelled = true
    await entry.hooks.cancel?.()
  }

  const stop = async (key: string): Promise<number> => {
    // A turn already cancelled and still settling is not cancelled, or counted, a second time.
    const cancellable = [...turnsOf(key)].filter(
      (entry) => entry.hooks.cancel !== undefined && !entry.cancelled,
    )
    const results = await Promise.allSettled(cancellable.map(cancelEntry))
    const failures: unknown[] = results.flatMap((result): unknown[] =>
      result.status === 'rejected' ? [result.reason as unknown] : [],
    )
    if (failures.length > 0) {
      throw new TurnControlError(
        'cancel_failed',
        key,
        `stopping conversation ${key}: ${String(failures.length)} of ${String(cancellable.length)} running turns could not be cancelled`,
        {
          cause:
            failures.length === 1
              ? failures[0]
              : new AggregateError(failures, `${String(failures.length)} turn cancels failed`),
        },
      )
    }
    return cancellable.length
  }

  const setEffort = (key: string, level: string): Level => {
    const wanted = level.trim().toLowerCase()
    const found = effortLevels.find((known) => known.toLowerCase() === wanted)
    if (found === undefined) {
      throw new TurnControlError(
        'invalid_effort',
        key,
        `"${level}" is no reasoning effort level; expected one of ${effortLevels.join(', ') || '(none configured)'}`,
      )
    }
    efforts.set(key, found)
    options.onEffort?.(key, found)
    return found
  }

  return {
    effortLevels,
    begin(key, hooks = {}) {
      const entry: TurnEntry = { hooks, cancelled: false }
      const set = turnsOf(key)
      set.add(entry)
      turns.set(key, set)
      return {
        key,
        get cancelled() {
          return entry.cancelled
        },
        async attach(more) {
          entry.hooks = { ...entry.hooks, ...more }
          if (entry.cancelled && more.cancel !== undefined) await more.cancel()
        },
        end() {
          set.delete(entry)
          if (set.size === 0 && turns.get(key) === set) turns.delete(key)
        },
        settle(failure) {
          if (entry.cancelled) return { kind: 'cancelled' }
          return failure === undefined
            ? { kind: 'answered' }
            : { kind: 'failed', error: failure.error }
        },
      }
    },
    running: (key) => turnsOf(key).size,
    stop,
    async steer(key, note) {
      const steerable = [...turnsOf(key)].filter(
        (entry) => entry.hooks.steer !== undefined && !entry.cancelled,
      )
      const latest = steerable.at(-1)
      if (latest?.hooks.steer === undefined) return false
      await latest.hooks.steer(note)
      return true
    },
    setEffort,
    effort: (key) => efforts.get(key),
    async reset(key, resetSession) {
      const stopped = await stop(key)
      await resetSession()
      if (efforts.delete(key)) options.onEffort?.(key, undefined)
      return { stopped }
    },
  }
}

/** The one-line replies of the turn commands. Each can be replaced. */
export interface TurnCommandReplies {
  readonly stopped: (count: number) => string
  readonly stopIdle: string
  readonly steered: string
  readonly steerIdle: string
  readonly steerUsage: string
  readonly effortSet: (level: string) => string
  readonly effortUsage: (levels: readonly string[]) => string
  readonly newConversation: string
  readonly resetFailed: string
}

/** The replies `turnCommandHandlers` sends unless told otherwise. */
export const DEFAULT_TURN_COMMAND_REPLIES: TurnCommandReplies = {
  stopped: (count) =>
    count === 1 ? 'Stopped the running turn.' : `Stopped ${String(count)} running turns.`,
  stopIdle: 'Nothing is running to stop.',
  steered: 'Steering the running turn.',
  steerIdle: 'Nothing is running to steer; send your message as usual.',
  steerUsage: 'Usage: /steer <text> (redirects the turn that is running)',
  effortSet: (level) => `Thinking level set to ${level}.`,
  effortUsage: (levels) => `Usage: /think ${levels.join('|')} (only these levels)`,
  newConversation: 'Started a new conversation.',
  resetFailed: 'I could not start a new conversation; this one goes on.',
}

export interface TurnCommandOptions<Ctx> {
  /** The conversation key of the message a command answers. */
  readonly keyOf: (ctx: Ctx) => string
  /**
   * Send a reply. `failure` is set when the command failed and the error is rethrown right after,
   * so a surface can attach it as the cause of a reply that also fails.
   */
  readonly say: (
    ctx: Ctx,
    text: string,
    failure?: { readonly error: unknown },
  ) => void | Promise<void>
  /** The app's reset of the conversation (a session pool's `reset`). Without it, no `/new`. */
  readonly resetSession?: (ctx: Ctx) => Promise<void>
  readonly replies?: Partial<TurnCommandReplies>
}

/** The handlers `turnCommandHandlers` returns, ready for `sessionCommands` or a surface's own table. */
export type TurnCommandHandlers<Ctx> = Pick<
  SessionCommandHandlers<Ctx>,
  'reset' | 'stop' | 'steer' | 'setEffort'
>

/**
 * The `/stop`, `/steer`, `/think` and `/new` handlers over `control`, each answering with one line.
 * Pass them to `sessionCommands` (which defines the commands) or bind them in a surface's own
 * definitions. `setEffort` is present only when the control has effort levels, and `reset` only
 * with `resetSession`.
 *
 * - `/stop` cancels every cancellable turn of the conversation.
 * - `/steer <text>` injects the text into the running turn; an empty text gets the usage line.
 * - `/think <level>` sets the conversation's effort; a level not known gets the usage line.
 * - `/new` cancels the running turns, resets the session and forgets the effort. A reset that
 *   fails is answered with `resetFailed` and its error is rethrown unchanged.
 */
export function turnCommandHandlers<Ctx>(
  control: TurnControl,
  options: TurnCommandOptions<Ctx>,
): TurnCommandHandlers<Ctx> {
  const replies = { ...DEFAULT_TURN_COMMAND_REPLIES, ...options.replies }
  const { keyOf, say, resetSession } = options
  const handlers: TurnCommandHandlers<Ctx> = {
    stop: async (ctx) => {
      const stopped = await control.stop(keyOf(ctx))
      await say(ctx, stopped === 0 ? replies.stopIdle : replies.stopped(stopped))
    },
    steer: async (arg, ctx) => {
      const note = arg.trim()
      if (note === '') return say(ctx, replies.steerUsage)
      return say(ctx, (await control.steer(keyOf(ctx), note)) ? replies.steered : replies.steerIdle)
    },
  }
  if (control.effortLevels.length > 0) {
    handlers.setEffort = (arg, ctx) => {
      const wanted = arg.trim()
      const known = control.effortLevels.some(
        (level) => level.toLowerCase() === wanted.toLowerCase(),
      )
      if (!known) return say(ctx, replies.effortUsage(control.effortLevels))
      return say(ctx, replies.effortSet(control.setEffort(keyOf(ctx), wanted)))
    }
  }
  if (resetSession !== undefined) {
    handlers.reset = async (ctx) => {
      try {
        await control.reset(keyOf(ctx), () => resetSession(ctx))
      } catch (error) {
        await say(ctx, replies.resetFailed, { error })
        throw error
      }
      await say(ctx, replies.newConversation)
    }
  }
  return handlers
}
