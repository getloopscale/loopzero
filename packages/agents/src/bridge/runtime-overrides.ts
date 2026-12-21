/**
 * The per-request overrides `createSdkAgentStream` forwards into `Agent.create` and `send`, kept
 * apart from `sdk-adapter.ts` so that module stays under its size limit.
 */
import type {
  AgentDefinition,
  AgentOptions,
  BudgetTracker,
  CustomTool,
  ModelSelection,
  Plugin,
  PluginsSettings,
  ProviderRoutingSettings,
  RunEventSink,
  SendOptions,
} from 'loopzero-sdk'
import type { RetryOptions } from 'loopzero-sdk/retry'

import type { ReasoningEffort } from '../types.js'
import type { RunUsageMeter } from '../usage/run-usage.js'

import type { OnToolSuspended } from './suspended-calls.js'

/**
 * Per-request overrides forwarded into `Agent.create` (V4-L.2 + V4-L.3). Bundled into
 * one object (rather than positional params) so the per-request surface can grow without
 * a parameter explosion. Each field is Axis-A SWAP — a value the app holds at call time.
 */
/**
 * A multimodal image for a send turn — the SDK's `SDKImage` shape, typed locally because `loopzero-sdk`
 * is an optional peer (dynamic import). Either a URL or inline base64 `{ data, mimeType }`.
 */
export type BridgeImage = { url: string } | { data: string; mimeType: string }

export interface RuntimeOverrides {
  /** Answers to the calls a previous run deferred; forwarded to `SendOptions.toolDecisions`. */
  toolDecisions?: SendOptions['toolDecisions']
  /** `Agent.create({ runLeases })`: write each turn step by step under a lease, to recover it. */
  runLeases?: AgentOptions['runLeases']
  /** `Agent.create({ runLeaseMs })`: how long a turn's lease lasts between renewals. */
  runLeaseMs?: number
  /** `SendOptions.recoverInterruptedTurn`: continue the turn a stopped process left unfinished. */
  recoverInterruptedTurn?: boolean
  /**
   * Stores each call a tool paused with `ctx.suspend`, once the run ended (#172). Absent ⇒ the
   * run ends `deferred` with no approval event, as before.
   */
  onToolSuspended?: OnToolSuspended
  /** Overrides the model for this call (`?? compiled.model ?? default`). */
  model?: string | ModelSelection
  /**
   * M35 (multimodal) — images to send alongside the text. When present, the SDK send switches from the
   * plain-string form to the structured `{ text, images }` form (`SDKUserMessage`). Absent ⇒ the
   * string path is byte-unchanged (back-compat).
   */
  images?: readonly BridgeImage[]
  /**
   * Per-run extended-thinking effort (`?? compiled.reasoningEffort`). Mapped to the SDK
   * `ModelSelection.params` so the provider produces reasoning (surfaced as `thinking` StreamEvents).
   */
  reasoningEffort?: ReasoningEffort
  /**
   * Per-run opt-in (`?? compiled.parseThinkTags`): when true, wrap the event stream with the M2
   * `<think>`-tag extractor so inline `<think>…</think>` text becomes `thinking` StreamEvents.
   */
  parseThinkTags?: boolean
  /**
   * Per-run opt-in (`?? compiled.stripToolDialect`): when true, strip a leaked Hermes
   * `<function=…></tool_call>` tool-call dialect out of the assistant text stream (loopcode#32).
   */
  stripToolDialect?: boolean
  /**
   * Per-run opt-in (`?? compiled.recoverLeakedToolCalls`): when true, enable the SDK chat route's
   * `extractToolCallsFromContent` so a leaked Hermes `<function=…></tool_call>` dialect is recovered
   * and EXECUTED (loopzero#58). Sibling of {@link stripToolDialect}; has effect only when {@link providers}
   * routes a provider.
   */
  recoverLeakedToolCalls?: boolean
  /** Per-run cwd → `Agent.create({ local: { cwd } })` → `SystemPromptContext.cwd`. */
  cwd?: string
  /**
   * `false` → `Agent.create({ local: { registry: false } })`: the SDK keeps this run's agent out of
   * `<cwd>/.loopzero/agents/registry.json`. Absent ⇒ the SDK default, which records it.
   */
  registry?: boolean
  /**
   * M7 — per-run run-context override (`?? compiled.runContext`). Injected into every tool
   * handler's `ctx.context` by `buildSdkTools`. Lets a single request override the agent-level
   * `defineAgent({ context })` (mirrors `model`/`cwd`).
   */
  runContext?: Record<string, unknown>
  /**
   * Per-run plugins (e.g. permission gate selected by request mode). Accepts EITHER
   * named-plugin discovery settings (`{ enabled: [...] }`) OR an array of code `Plugin`
   * objects, forwarded RAW through the duck-typed `Agent.create` bridge (mirrors the
   * loopzero-sdk `AgentOptions.plugins` widen).
   */
  plugins?: PluginsSettings | readonly Plugin[]
  /** Per-run provider routing. */
  providers?: ProviderRoutingSettings
  /** Per-run sub-agent definitions (opts-only; `compiled.agents` stays deferred — ADR D3). */
  agents?: Record<string, AgentDefinition>
  /** Per-run SDK budget tracker (inner tool-loop cap; distinct from the loop's USD `budget`). */
  budgetTracker?: BudgetTracker
  /**
   * SDK 4.0 (SE40) — root of the native Claude-shaped `.jsonl` session transcript the SDK writes
   * automatically (`<root>/projects/<encoded-cwd>/<agentId>.jsonl`). The framework threads the
   * app's project root here (see `mount-agent`) so sessions persist per-app; unset ⇒ SDK default
   * (`~/.loopzero`). Replaces the removed pluggable `conversationStorage` — persistence is now the
   * SDK's native transcript, not a swappable adapter.
   *
   * Forwarded to the SDK as `local.baseDir`, which that package deprecated in its own #301 in favour
   * of `sessionDir`. It stays `baseDir` on purpose: `sessionDir` is not what this package forwards today, so switching would change behaviour and — worse — silently
   * send the transcript to the SDK default `~/.loopzero` for any consumer resolving there, losing
   * per-app persistence. Migrating the name is a floor bump, not a rename, and the deprecated field
   * is still honoured. Attempted and reverted rather than assumed: the typecheck gate caught it.
   *
   * **Setting this also relocates the agent's durable MEMORY**, which the SDK's own docstring for
   * the field denies ("Only transcripts are written here"). `MEMORY.md` moves from
   * `<cwd>/.loopzero/memory/` to `<root>/projects/<encoded-cwd>/memory/`, while `.index/` and
   * `sessions/` stay behind — so the store looks alive and the capture looks broken. Since the
   * mount sets this unconditionally, it applies to every agent the framework serves.
   *
   * Measured against `loopzero-sdk` 4.62.0 and filed as getloopscale/loopzero-sdk#463; the downstream
   * report is getloopscale/loopzero#557. Documented here rather than worked around because one SDK
   * field governs both roots — there is no way to place them separately from this side.
   */
  baseDir?: string
  /**
   * V4-Q: pre-built SDK `CustomTool[]` forwarded RAW to `Agent.create.tools` (appended after the
   * compiled tools), bypassing `defineTool` (which requires a Zod schema). Lets an app whose tools
   * come from imperative SDK factories supply them without the `@Tool` compile path.
   */
  sdkTools?: readonly CustomTool[]
  /**
   * loopzero#132 — sink for the SDK's typed `RunEvent`s (`tool_progress`, `rate_limit`,
   * `permission_denied`, `task_*`, `compact_boundary`, `tripwire`, `completion_check`), threaded
   * straight to `SendOptions.onRunEvent`.
   *
   * Threaded, NOT multiplexed into the UIMessage stream. These are run diagnostics for an observer —
   * loopzero-studio's event inspector is the demand that opened the issue — and folding them into the
   * message protocol would force every consumer of the chat stream to know about frames it has no
   * use for. Threading leaves the chat path byte-identical for anyone who does not opt in, which is
   * why the key is omitted entirely rather than set to `undefined` when absent.
   */
  onRunEvent?: RunEventSink
  /**
   * loopzero#474 — per-turn transient retry, opt-in.
   *
   * When set, the START of the turn (the SDK handshake plus its first event, before anything is
   * yielded) is wrapped in the SDK `Retry`, so a 429/5xx/network blip that kills the turn before it
   * produced anything is recovered instead of ending it. Absent ⇒ a single attempt, and the key is
   * omitted from every downstream call, so the stream is byte-identical to before.
   *
   * See `turn-retry.ts` for why a rejection-shaped retry would have been inert on this path, and
   * for the invariant that closes the retry window on the first event.
   */
  retry?: RetryOptions
  /**
   * loopzero#475 — expose the run's REAL token usage to tool handlers as `ctx.usage`, opt-in.
   *
   * When true, the adapter installs a {@link RunUsageMeter} as the run's `budgetTracker` (wrapping
   * the caller's own, when there is one) and hands every tool handler a snapshot of what the
   * provider has reported so far. A tool can then answer "how much context is left?" from a
   * measurement instead of a character-count estimate. See `usage/run-usage.ts`.
   *
   * Opt-in rather than always-on because installing a `budgetTracker` changes what `Agent.create`
   * receives for every run that never asked for it, and the back-compat floor here is a floor, not
   * a preference. Absent ⇒ handlers are wrapped exactly as before (`ctx.usage` does not exist) and
   * the SDK receives no tracker it was not already given.
   */
  exposeUsageToTools?: boolean
}
