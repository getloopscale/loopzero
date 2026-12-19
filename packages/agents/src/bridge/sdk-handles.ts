/** The shapes of a turn and of an agent this layer hands out, declared apart from how they run. */
import type { CostBreakdown, SDKAgent, SDKMessage, SDKUserMessage, SendOptions } from 'loopzero-sdk'

import type { AgentStreamEvent } from './agent-stream-events.js'
import type { SdkTimelineEvent } from './sdk-timeline.js'

/**
 * The minimal `SDKAgent` surface a serving host needs (ACP checks `agentId: string` + `send: fn`).
 * `Agent.getOrCreate` returns the real SDK agent — this alias just types what {@link toAgentFactory}
 * hands back without re-exporting the full `loopzero-sdk` `Agent` type.
 */
/**
 * The minimum a turn returns. Structural on purpose (M91's ADR-2).
 *
 * Re-exporting the SDK's type would tie this layer's public signature to theirs — the opposite of
 * what the boundary exists to do, and the same reason `SdkAgentHandle` was already an alias rather
 * than a re-export.
 *
 * `status` and `error` are what the SDK eval runner reads: a row is scored only when
 * `status === 'finished'`, and otherwise errors with `error?.message ?? 'run <status>'` (B-413).
 * A guard block never resolves here: it rejects with `GuardrailViolationError` (`send` for input,
 * `wait` for output, loopzero#139). The ACP server (4.0.1) answers that with JSON-RPC -32603 carrying
 * the guard's name and reason, and no text; it keeps `refusal` for `error.code: 'safety_blocked'`.
 */
export interface SdkTurnHandle<M = AgentStreamEvent> {
  /** The SDK run id, when the handle has one (`Run.id`). */
  readonly id?: string
  wait: () => Promise<SdkTurnOutcome>
  /**
   * The turn's events. With the default `M`, the typed bridge contract: `AgentStreamEvent`.
   *
   * A handle served to an ACP host carries `SdkMessage` instead (`SdkAgentHandle<SdkMessage>`, what
   * {@link toAgentFactory} returns): the ACP server dispatches exhaustively on `SDKMessage['type']`
   * and throws on anything else, so that boundary keeps the SDK's own vocabulary.
   * `withTypedStream` (`handle-wrappers.ts`) is the adapter between the two, built on
   * `translateSdkEvent`. Optional: a wait-only handle has none.
   */
  stream?: () => AsyncIterable<M>
  /** The SDK's ordered timeline (`Run.events()`): messages and deltas interleaved. */
  events?: () => AsyncIterable<SdkTimelineEvent>
  /** Optional: stops the run. `runAgentTurn` calls it when its signal aborts. */
  cancel?: () => Promise<void>
}

/** A message on the SDK's raw `Run.stream()`; discriminate on `type`. */
export type SdkStreamMessage = SDKMessage

/** What `wait()` resolves: the fields of the SDK's `RunResult` this layer and its consumers read. */
export interface SdkTurnOutcome {
  result?: string
  usage?: { totalTokens?: number; inputTokens?: number; outputTokens?: number }
  status?: string
  /**
   * The SDK's `RunErrorDetail`. `cause` is the typed `LoopZeroAgentError` the loop threw, when the
   * SDK reports one (loopzero#474); it is what a failure's retry verdict follows (#102).
   */
  error?: { message: string; code?: string; cause?: unknown }
  /** The SDK's priced cost; an undefined `amountUsd` means unpriced, never free. */
  cost?: CostBreakdown
  durationMs?: number
  /** loopzero#379 — the doom-loop guard stopped the run. */
  stoppedByDoomLoop?: boolean
  /** loopzero#379 — the run reached its iteration ceiling. */
  stoppedAtIterationLimit?: boolean
}

/**
 * A full SDK run, as a consumer that streams, cancels and reads the timeline needs it: every member
 * is required and `status` is always set. A real SDK `Run` satisfies it; `SdkTurnHandle` stays the
 * lenient shape for injected doubles that implement only `wait()`.
 */
export interface SdkRun extends SdkTurnHandle<SdkStreamMessage> {
  wait: () => Promise<SdkTurnOutcome & { status: string }>
  stream: () => AsyncIterable<SdkStreamMessage>
  events: () => AsyncIterable<SdkTimelineEvent>
  cancel: () => Promise<void>
}

/** Per-turn options: the SDK's own `SendOptions`. */
export type SdkSendOptions = SendOptions

export interface SdkAgentHandle<M = AgentStreamEvent> {
  readonly agentId: string
  /**
   * B-062 — a tool-using run that returns schema-validated output.
   *
   * The SDK's `agent.generate(input, { output })` "runs the agent's NORMAL tool loop (the user's
   * tools run first) and then coerces the final answer into a Zod schema". It existed and this
   * handle did not declare it, so a consumer of `loopzero-agents` could reach it only by importing
   * `loopzero-sdk` directly — the one thing this layer's doctrine forbids.
   *
   * The survey that filed this concluded the capability was absent, having measured `generateObject`
   * — which is the TOOLLESS path by design: it builds a transient agent whose only tool is the
   * synthetic output tool. Both paths exist and answer different questions.
   *
   * OPTIONAL, because a caller-injected handle (tests, a custom transport) need not implement it,
   * and requiring it would break every such double to add a method most of them never call.
   *
   * BOTH wrappers (`handle-wrappers.ts`) forward it, and `pluginManager`. A wrapper that rebuilds the
   * handle silently removes every method it does not name, and the consumer meets the loss at runtime
   * as "the handle has no `generate`" after the types said it had one. Each forward is pinned by test.
   *
   * It is NOT put through the output guards, stated rather than assumed: `generate` resolves to a
   * validated OBJECT and those guards moderate TEXT, so running them over a serialised object would
   * moderate a shape no guard was written against. Guarding the structured path needs its own
   * decision about what a redaction means to a schema, and inventing one would be the gate that
   * reports without gating this module already refuses to build.
   */
  // The SDK's own generic signature: schema-validated options and the inferred result type.
  generate?: SDKAgent['generate']
  readonly pluginManager?: () => unknown
  /**
   * M91 — era `(msg: string, opts?: unknown) => unknown`.
   *
   * The `unknown` return cost the consumer a whole module: `agents/lib/goal/runner-facade.ts`, 38
   * lines whose only job was to re-narrow this return into the `send → wait` contract the goal loop
   * requires. That module's docstring records that, before it, the caller wrote `as never` — and that
   * **it was under that cover that the goal surface diverged from the real agent for several
   * milestones**. The layer always knew the shape; it simply did not declare it.
   *
   * The shape is **asynchronous**: `SDKAgent.send` returns `Promise<Run>`, and the SDK's
   * `GoalLoopAgent` declares `send(prompt): Promise<{ wait(): Promise<…> }>`. This milestone's first
   * attempt typed it as synchronous and the consumer's `tsc` would not have caught it — the facade's
   * `as never` absorbed the difference. It is literally the divergence the facade's docstring
   * described, met again while trying to remove it.
   */
  send: (msg: string | SDKUserMessage, opts?: SdkSendOptions) => Promise<SdkTurnHandle<M>>
  dispose: () => Promise<void>
}

/**
 * An agent whose `send` resolves the strict {@link SdkRun}: what a consumer that streams, cancels
 * and reads priced outcomes (LoopClaw) needs. A real SDK agent satisfies it; `SdkAgentHandle` stays
 * the lenient shape for injected doubles.
 */
export type SdkRunAgent = Omit<SdkAgentHandle, 'send'> & {
  send: (msg: string | SDKUserMessage, opts?: SdkSendOptions) => Promise<SdkRun>
}
