/**
 * One turn on an agent a session keeps across turns, read from the run's timeline (`run.events()`),
 * which carries the reply's text as the model writes it, where `stream()` carries only finished
 * messages. The turn of `createSessionStore` in `loopzero-agents/control` when it is given
 * `timelineSessionTurn`; moved from LoopClaw's `/control` session turn.
 */
import { pricedTurnUsage } from '../usage/turn-usage.js'
import type { RunUsageSource } from '../usage/usage-from-run.js'

import { isAgentStreamEvent, type AgentStreamEvent } from './agent-stream-events.js'
import type { BoundaryTurnOutcome } from './boundary-turn.js'
import { createAgentEventMask, maskSecrets } from './event-mask.js'
import { translateSdkEvent, type SdkMessage } from './event-translator.js'
import type { AgentTurnMessage } from './run-agent-turn.js'
import {
  createToolSeen,
  flushPendingToolResults,
  translateTimelineEvent,
  type SdkTimelineEvent,
} from './sdk-timeline.js'
import { describeRunFailure, describeStreamedError } from './stream-errors.js'

/** What a timeline turn reads of a run's `wait()`: its status and, when reported, usage and cost. */
export interface TimelineRunResult extends RunUsageSource {
  readonly status: string
  /**
   * The SDK's `RunErrorDetail` of a failed run; its message names the failure in the reason (#102).
   * All of its fields are declared, so a run type that reports only a `code` still fits.
   */
  readonly error?: { readonly message?: string; readonly code?: string; readonly cause?: unknown }
}

/** The run of one timeline turn. A real SDK `Run` satisfies it. */
export interface TimelineTurnRun {
  /** Finished messages; read only when the run has no `events`. */
  stream(): AsyncIterable<SdkMessage>
  /** Messages and live deltas in the order the loop produced them. */
  events?(): AsyncIterable<SdkTimelineEvent>
  wait(): Promise<TimelineRunResult>
  /** Moves the run to cancelled and stops its in-flight tool calls. */
  cancel(): Promise<void>
}

/** What a timeline turn needs of a kept agent: a `send` that takes the turn's signal. */
export interface TimelineTurnAgent {
  send(
    message: AgentTurnMessage,
    options: { readonly signal: AbortSignal },
  ): Promise<TimelineTurnRun>
}

export interface TimelineTurnOptions {
  readonly message: AgentTurnMessage
  readonly runId: string
  /** Aborted by an interrupt; the SDK composes it into the run's dispatch signal. */
  readonly signal: AbortSignal
  readonly emit: (event: AgentStreamEvent) => void
  /** Called once `send` resolved, so an interrupt that arrives later can also cancel the run. */
  readonly onRun: (run: TimelineTurnRun) => void
  /** Called once the run's events ended, before its outcome: an interrupt from here on stops nothing. */
  readonly onEventsEnded: () => void
  /** Values no event, failure reason or model id may carry; each becomes `[redacted]`. Default: none. */
  readonly secrets?: readonly string[]
  /** The model the agent runs. With it, a finished turn's outcome carries its usage record. */
  readonly model?: string
}

/** The events of `events` that are `AgentStreamEvent`s; a malformed one is dropped. */
function typed(events: readonly { readonly type: string }[]): AgentStreamEvent[] {
  const out: AgentStreamEvent[] = []
  for (const event of events) if (isAgentStreamEvent(event)) out.push(event)
  return out
}

/** Every translated event of the run, live text deltas included; the first streamed error's description. */
async function emitTimeline(
  run: TimelineTurnRun,
  runId: string,
  emit: (event: AgentStreamEvent) => void,
): Promise<string | undefined> {
  let streamedError: string | undefined
  const forward = (events: readonly AgentStreamEvent[]): void => {
    for (const event of events) {
      if (event.type === 'error') streamedError ??= describeStreamedError(event)
      emit(event)
    }
  }
  if (run.events === undefined) {
    // A run with no timeline still answers, without live deltas.
    for await (const message of run.stream()) forward(typed(translateSdkEvent(message, runId)))
  } else {
    const seen = createToolSeen()
    for await (const event of run.events())
      forward(typed(translateTimelineEvent(event, runId, seen)))
    forward(typed(flushPendingToolResults(seen)))
  }
  return streamedError
}

/**
 * How a run ended, from its final status and the first error it streamed: a streamed error fails
 * the turn even when `wait()` reports the run finished. A run the SDK ended as cancelled is `ok`.
 * With `model`, a finished turn carries its {@link pricedTurnUsage} record.
 */
export function runOutcome(
  result: TimelineRunResult,
  streamedError: string | undefined,
  model?: string,
): BoundaryTurnOutcome {
  const reason = describeRunFailure(streamedError, result)
  if (reason !== undefined) return { ok: false, code: 'turn_failed', reason }
  return model === undefined ? { ok: true } : { ok: true, usage: pricedTurnUsage(result, model) }
}

/**
 * One turn on a kept agent: `send` with the turn's own signal, then the run's timeline through the
 * bridge's translator, masked. An interrupted turn emits nothing more: text the mask still holds is
 * dropped, never sent. It rejects with what the agent throws; the session store decides what an
 * interrupted or failed turn answers.
 */
export async function runTimelineTurn(
  agent: TimelineTurnAgent,
  options: TimelineTurnOptions,
): Promise<BoundaryTurnOutcome> {
  const secrets = options.secrets ?? []
  const run = await agent.send(options.message, { signal: options.signal })
  options.onRun(run)
  const mask = createAgentEventMask(secrets, options.emit)
  const streamedError = await emitTimeline(run, options.runId, mask.emit)
  if (!options.signal.aborted) mask.flush()
  options.onEventsEnded()
  const model = options.model === undefined ? undefined : maskSecrets(options.model, secrets)
  const outcome = runOutcome(await run.wait(), streamedError, model)
  // The reason reaches a log line; a configured value inside it is masked there too.
  return outcome.ok ? outcome : { ...outcome, reason: maskSecrets(outcome.reason, secrets) }
}
