/**
 * One chat turn as the async source `generateAgentRoutes` streams: the turn's events, with its `done`
 * carrying the usage the turn's outcome reports, and one closing error when the turn failed without
 * streaming one. Moved from LoopClaw's WebChat run.
 */
import type { PricedTurnUsage } from '../usage/turn-usage.js'

import type { StreamEvent } from './agent-sse-handler.js'
import type { AgentStreamEvent, DoneEvent } from './agent-stream-events.js'
import type { BoundaryTurnOutcome, BoundaryTurnRunner } from './boundary-turn.js'
import { describeError } from './stream-errors.js'
import { streamFromEmitter } from './stream-from-emitter.js'

export interface TurnEventStreamOptions {
  /** Aborting it stops the turn and ends the iteration (a server shutting down, for example). */
  readonly signal: AbortSignal
  /** Told the usage of a finished turn that reports one, before its `done` is released. */
  readonly onUsage?: (usage: PricedTurnUsage) => void
}

/** The closing event of a failed turn that streamed no error of its own: a stream never just stops. */
function turnFailed(reason: string): StreamEvent {
  return {
    type: 'error',
    code: 'turn_failed',
    message: `the turn failed: ${reason}`,
    retryable: false,
  }
}

/**
 * The run's `done` completed with the turn's token counts, model and cost (left out when unpriced).
 * `elapsedMs` stands in for a duration the runner's `done` did not report.
 */
function withUsage(done: StreamEvent, usage: PricedTurnUsage, elapsedMs: number): DoneEvent {
  const { inputTokens, outputTokens } = usage
  // A runner's `done` may carry less than the typed event; the missing fields are filled so the
  // event that leaves is always a complete `DoneEvent`.
  const prior = typeof done.usage === 'object' && done.usage !== null ? done.usage : {}
  const enriched: DoneEvent = {
    ...done,
    type: 'done',
    result: typeof done.result === 'string' ? done.result : '',
    durationMs:
      typeof done.durationMs === 'number' && done.durationMs > 0 ? done.durationMs : elapsedMs,
    usage: { ...prior, inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
    model: usage.model,
  }
  if (usage.costUsd === undefined) delete enriched.cost
  else enriched.cost = usage.costUsd
  return enriched
}

/**
 * Run `message` through `runTurn` and stream its events. The run's `done`, and whatever follows it,
 * wait for the turn's outcome, which carries the usage. A runner that rejects counts as a failed
 * turn. Built on `streamFromEmitter`: `return()` stops the turn at once, even while a read waits on a
 * silent model, and a turn that already answered is not cancelled for it.
 */
export function turnEventStream(
  runTurn: BoundaryTurnRunner,
  message: string,
  options: TurnEventStreamOptions,
): AsyncIterable<StreamEvent> {
  return streamFromEmitter<StreamEvent>(
    async (emit, turnSignal) => {
      let held: { readonly done: StreamEvent; readonly after: StreamEvent[] } | undefined
      // An object, not a `let`: the flag is set inside `push`, after the checker's narrowing.
      const seen = { error: false }
      const push = (event: AgentStreamEvent): void => {
        seen.error ||= event.type === 'error'
        // A copy: the typed event has no index signature, which `StreamEvent` requires.
        const wire: StreamEvent = { ...event }
        if (held !== undefined) held.after.push(wire)
        else if (event.type === 'done') held = { done: wire, after: [] }
        else emit(wire)
      }
      const startedAt = Date.now()
      const release = (usage: PricedTurnUsage | undefined, finished: boolean): void => {
        const elapsedMs = Date.now() - startedAt
        if (held === undefined) {
          // A local SDK run streams no terminal status, so no `done` comes from the runner: the
          // turn's usage would never reach a client (getloopscale/loopzero#56, #57).
          if (finished && usage !== undefined)
            emit({ ...withUsage({ type: 'done' }, usage, elapsedMs) })
          return
        }
        emit(usage === undefined ? held.done : { ...withUsage(held.done, usage, elapsedMs) })
        for (const event of held.after) emit(event)
        held = undefined
      }
      const outcome = await Promise.resolve()
        .then(() => runTurn(message, push, turnSignal))
        .catch(
          (error: unknown): BoundaryTurnOutcome => ({
            ok: false,
            code: 'turn_failed',
            reason: describeError(error),
          }),
        )
      const usage = outcome.ok ? outcome.usage : undefined
      if (usage !== undefined) options.onUsage?.(usage)
      release(usage, outcome.ok && outcome.cancelled !== true)
      if (!outcome.ok && outcome.code === 'turn_failed' && !seen.error)
        emit(turnFailed(outcome.reason))
    },
    { signal: options.signal },
  )
}
