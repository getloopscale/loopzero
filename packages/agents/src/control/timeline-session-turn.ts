import { runTimelineTurn, type TimelineTurnAgent } from '../bridge/timeline-turn.js'

import type { SessionStoreOptions } from './session-store.js'

export interface TimelineSessionTurnOptions {
  /** Values no session turn's event, failure reason or model id may carry. Default: none. */
  readonly secrets?: readonly string[]
  /** The model the session agents run. With it, a finished turn's outcome carries its usage record. */
  readonly model?: string
}

/**
 * The `runTurn` of a `createSessionStore` whose agents stream a timeline (`run.events()`): each turn
 * is `runTimelineTurn` from `loopzero-agents/bridge`, so live text deltas reach the client, every
 * event is masked, and the outcome carries the priced usage. An interrupt cancels the run itself as
 * soon as `send` resolved.
 */
export function timelineSessionTurn<A extends TimelineTurnAgent>(
  options: TimelineSessionTurnOptions = {},
): NonNullable<SessionStoreOptions<A>['runTurn']> {
  return (context) =>
    runTimelineTurn(context.agent, {
      message: context.message,
      runId: context.runId,
      signal: context.signal,
      emit: context.emit,
      ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
      ...(options.model === undefined ? {} : { model: options.model }),
      onRun: (run) => {
        context.onRun(() => run.cancel())
      },
      onEventsEnded: context.onEventsEnded,
    })
}
