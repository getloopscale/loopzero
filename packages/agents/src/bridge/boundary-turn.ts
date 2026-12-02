/**
 * One chat turn on an agent that exists only for that turn: the agent is built and disposed by a
 * request boundary (`createContainer().withAgent` from `loopzero-di`, or any function of that
 * shape), the turn itself is {@link runAgentTurn}, and the outcome carries the turn's priced usage.
 *
 * Moved from LoopClaw's `/control`, WebChat and HTTP API turn: what was app code there is the part
 * every chat surface over a per-turn agent repeats.
 */
import { pricedTurnUsage, type PricedTurnUsage } from '../usage/turn-usage.js'

import type { AgentStreamEvent } from './agent-stream-events.js'
import { maskSecrets } from './event-mask.js'
import {
  runAgentTurn,
  type AgentTurnAgent,
  type AgentTurnMessage,
  type RunAgentTurnOptions,
} from './run-agent-turn.js'
import { describeError } from './stream-errors.js'

/**
 * Runs `work` with one agent of its own and disposes the agent when `work` settles, as
 * `createContainer().withAgent` does. A build or disposal that fails rejects.
 */
export type AgentTurnBoundary<A = AgentTurnAgent> = <R>(
  work: (agent: A) => Promise<R>,
) => Promise<R>

/**
 * How a boundary turn ended. `reason` is for logs, never for a client. A run the SDK itself ended as
 * cancelled (for example after `run.cancel()` from a `/stop`) is not a failure: it is `ok` with
 * `cancelled: true`. `turn_cancelled` is a turn this call stopped because its signal aborted.
 * `usage` is present only when the turn was given a `model`.
 */
export type BoundaryTurnOutcome =
  | { readonly ok: true; readonly cancelled?: true; readonly usage?: PricedTurnUsage }
  | {
      readonly ok: false
      readonly code: 'turn_failed' | 'turn_cancelled'
      readonly reason: string
    }

export interface BoundaryTurnOptions {
  /** Builds the turn's agent and disposes it once the turn ends. */
  readonly withAgent: AgentTurnBoundary
  readonly message: AgentTurnMessage
  readonly runId: string
  /** Where each translated, masked event goes. An `emit` that throws fails the turn. */
  readonly emit: (event: AgentStreamEvent) => void
  /** Aborted when whoever asked for the turn is gone: the run is cancelled and the turn ends. */
  readonly signal?: AbortSignal
  /**
   * Values no event, failure reason or model id may carry; each becomes `[redacted]`. Default: none.
   */
  readonly secrets?: readonly string[]
  /** The model the agent runs. With it, a finished turn's outcome carries its usage record. */
  readonly model?: string
  /** Merged into the agent's `send`; `signal` and `onDelta` are set by the turn. */
  readonly sendOptions?: RunAgentTurnOptions['sendOptions']
}

function failed(reason: string): BoundaryTurnOutcome {
  return { ok: false, code: 'turn_failed', reason }
}

async function runOn(
  agent: AgentTurnAgent,
  options: BoundaryTurnOptions,
  secrets: readonly string[],
  model: string | undefined,
): Promise<BoundaryTurnOutcome> {
  const outcome = await runAgentTurn({
    agent,
    message: options.message,
    runId: options.runId,
    emit: options.emit,
    secrets,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(options.sendOptions === undefined ? {} : { sendOptions: options.sendOptions }),
  })
  if (!outcome.ok) return outcome
  const cancelled = outcome.cancelled === true ? { cancelled: true as const } : {}
  if (model === undefined) return { ok: true, ...cancelled }
  // A run that reported no token count still gets a record: zero tokens, never a price it lacked.
  const { inputTokens = 0, outputTokens = 0, costUsd } = outcome.usage ?? {}
  const usage = pricedTurnUsage(
    { usage: { inputTokens, outputTokens }, cost: { amountUsd: costUsd } },
    model,
  )
  return { ok: true, ...cancelled, usage }
}

/**
 * Run one turn on a fresh agent from `withAgent`. Never rejects: a failure anywhere, building or
 * disposing the agent included, is a `turn_failed` outcome carrying its masked reason. A disposal
 * that throws fails the turn, finished or not, since the agent's state is then unknown. An aborted
 * signal ends the turn with `turn_cancelled`; when it is aborted before the turn starts, no agent is
 * built. Events are masked by {@link runAgentTurn}; a cancelled turn emits nothing more.
 */
export async function runBoundaryTurn(options: BoundaryTurnOptions): Promise<BoundaryTurnOutcome> {
  if (options.signal?.aborted === true) {
    return { ok: false, code: 'turn_cancelled', reason: 'the turn was cancelled before it started' }
  }
  const secrets = options.secrets ?? []
  // The model id reaches a frame and a log line; a configured value inside it is masked there too.
  const model = options.model === undefined ? undefined : maskSecrets(options.model, secrets)
  let outcome: BoundaryTurnOutcome
  try {
    outcome = await options.withAgent((agent) => runOn(agent, options, secrets, model))
  } catch (error) {
    outcome = failed(describeError(error))
  }
  // A surface may show a failed turn's reason, and an SDK error may echo a configured value.
  return outcome.ok ? outcome : { ...outcome, reason: maskSecrets(outcome.reason, secrets) }
}

/** One chat message's turn: the message, where each event goes, and what cancels it. */
export type BoundaryTurnRunner = (
  message: string,
  emit: (event: AgentStreamEvent) => void,
  signal?: AbortSignal,
) => Promise<BoundaryTurnOutcome>

export interface BoundaryTurnRunnerOptions {
  /** See {@link BoundaryTurnOptions.secrets}. */
  readonly secrets?: readonly string[]
  /** See {@link BoundaryTurnOptions.model}. */
  readonly model?: string
}

/**
 * A {@link BoundaryTurnRunner} over `withAgent`: every call is one {@link runBoundaryTurn} with a
 * fresh run id and the given secrets and model.
 */
export function createBoundaryTurnRunner(
  withAgent: AgentTurnBoundary,
  options: BoundaryTurnRunnerOptions = {},
): BoundaryTurnRunner {
  return (message, emit, signal) =>
    runBoundaryTurn({
      withAgent,
      message,
      runId: globalThis.crypto.randomUUID(),
      emit,
      ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
      ...(options.model === undefined ? {} : { model: options.model }),
      ...(signal === undefined ? {} : { signal }),
    })
}
