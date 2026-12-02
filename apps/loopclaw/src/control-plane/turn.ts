import {
  type AgentStreamEvent,
  type AgentTurnBoundary,
  type BoundaryTurnOptions,
  type BoundaryTurnOutcome,
  type BoundaryTurnRunner,
  createBoundaryTurnRunner,
} from 'loopzero-agents/bridge'

import type { TurnAgent } from '../agent-port.js'

export type { TurnAgent, TurnRun } from '../agent-port.js'
// The `/control`, WebChat and HTTP API turn is the framework's boundary turn (`runBoundaryTurn`).
export { runBoundaryTurn as runLoopClawTurn } from 'loopzero-agents/bridge'

/** One event of a turn: the bridge's typed `AgentStreamEvent`. */
export type TurnEvent = AgentStreamEvent

/**
 * How a turn ended. `reason` says why a failed or cancelled one ended, for stderr; it is never sent
 * to a client. `turn_cancelled` comes only from a turn given a signal, which the `/control` socket
 * never passes.
 */
export type TurnOutcome = BoundaryTurnOutcome

/** Runs `work` with one agent of its own request, as `createContainer().withAgent` does. */
export type WithAgent = AgentTurnBoundary<TurnAgent>

export type TurnOptions = BoundaryTurnOptions

/** A turn for one chat message: the message, where each translated event goes, and what cancels it. */
export type TurnRunner = BoundaryTurnRunner

/**
 * The runner the control socket and WebChat call: one fresh run id per turn. With `model`, a
 * finished turn's outcome carries its usage record (B-400 FR-003).
 */
export function createTurnRunner(withAgent: WithAgent, secrets: readonly string[] = [], model?: string): TurnRunner {
  return createBoundaryTurnRunner(withAgent, { secrets, ...(model === undefined ? {} : { model }) })
}
