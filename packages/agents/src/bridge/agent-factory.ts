/** Serves a compiled agent definition as the SDK agent a host such as `loopzero acp` drives. */
import type { Guardrail } from '../guardrails/index.js'
import { resolveSkillsSettings } from '../skills-resolver.js'

import { wireInlineSkillRead } from './advertised-skill-read.js'
import type { CompiledAgentOptions } from './agent-compiler.js'
import { applyPosture, type ApprovalPosture } from './approval-posture.js'
import { acquireSharedAgent } from './compiled-wiring.js'
import { type DefinitionOrThunk, resolveProjection } from './definition-or-thunk.js'
import type { SdkMessage } from './event-translator.js'
import { withGuardrails, withTypedStream } from './handle-wrappers.js'
import { buildModelSelection } from './model-selection.js'
import { assembleM8CreateOptions, withShell } from './sdk-adapter-create-options.js'
import {
  applyLocalOverrides,
  buildExtraCreateOptions,
  buildSdkTools,
  loadSdkRuntime,
  resolverApiKey,
  type RuntimeOverrides,
} from './sdk-adapter.js'
import type { SdkAgentHandle, SdkSendOptions } from './sdk-handles.js'

/**
 * #12 — bridge a builder/`defineAgent` {@link LoopZeroAgentDefinition} to a real `SDKAgent` FACTORY,
 * so surfaces that require an `SDKAgent` (or `(sessionId) => SDKAgent`) — notably `loopzero acp`,
 * whose entry default-export must be one — can serve an agent defined with the `AgentBuilder.create()` chain.
 *
 * The factory reuses the SAME projection the streaming path uses (`compileAgentDefinition` → tools /
 * model / `assembleM8CreateOptions`), so the served agent has identical tools, model, system prompt,
 * skills, and `mcpServers`. Keyed per `sessionId` via `Agent.getOrCreate` (matches the run path).
 *
 * M96 — the surface DECLARES its {@link ApprovalPosture} and the factory installs the plugin the
 * variant requires. Before, the `compiled.hitl` map was compiled and DISCARDED here. Rationale in
 * `./approval-posture.ts`.
 */
export function toAgentFactory(
  def: DefinitionOrThunk,
  // M74 — the seam the consumer's surfaces actually use (ACP, autonomous loop, delegation).
  // M96 — `approvals` is MANDATORY: absence was the defect, and an optional field would reintroduce it.
  opts: {
    apiKey: string | (() => string | Promise<string>)
    approvals: ApprovalPosture
    overrides?: RuntimeOverrides
    /** Withhold the SDK default `shell`, which `approvals` does not gate. */
    withholdBuiltinShell?: boolean
  },
): (sessionId: string) => Promise<SdkAgentHandle<SdkMessage>> {
  const overrides = opts.overrides ?? {}
  const projectPerSession = resolveProjection(def, overrides)
  return async (sessionId: string): Promise<SdkAgentHandle<SdkMessage>> => {
    // OBJECT shape: returns the projection already built. THUNK shape: projects now, for this session.
    const { compiled, model, reasoningEffort, runContext } = await projectPerSession(sessionId)
    const rt = await loadSdkRuntime()
    if (!rt) {
      throw new Error(
        '[loopzero-agents] loopzero-sdk is not installed — run: pnpm add loopzero-sdk',
      )
    }
    const sdkTools = buildSdkTools(compiled.tools, rt.defineTool, overrides.sdkTools, runContext)
    // Auto-wire `skill_read` for inline skills (mirror createSdkAgentStream).
    const skillRt = wireInlineSkillRead(sdkTools, rt, compiled)
    // A function-valued selection must reach the SDK as static `skills` in every read mode, so the
    // listing, `skill_read` and a settings-returning resolver (`bundledDirs`, `skillsDir`, …) agree.
    const created = await withResolvedSkills(compiled, runContext)
    const { options: m8 } = assembleM8CreateOptions(created)
    applyLocalOverrides(m8, overrides)
    const extra = buildExtraCreateOptions(overrides, compiled)
    applyPosture(extra, m8, opts.approvals, compiled.hitl)
    const createOptions = {
      apiKey: await resolverApiKey(opts.apiKey),
      model: buildModelSelection(model, reasoningEffort),
      tools: sdkTools,
      ...m8,
      ...extra,
      ...(opts.withholdBuiltinShell === true ? { withheldBuiltinTools: withShell(m8) } : {}),
    }
    // The owner's `dispose()` releases its hold; a stream sharing the handle keeps it alive.
    const entry: ServedEntry = { guards: compiled.guardrails ?? [], max: compiled.maxIterations }
    const agent = (await acquireSharedAgent(
      skillRt.Agent,
      sessionId,
      createOptions,
      'served',
      () => {
        releaseServedEntry(agent, entry)
      },
    )) as SdkAgentHandle<SdkMessage>
    return servedHandle(agent, entry)
  }
}

interface ServedEntry {
  guards: readonly Guardrail[]
  max: number | undefined
}
interface ServedConfig {
  send: SdkAgentHandle<SdkMessage>['send']
  /** Active served holders, oldest first; releases (`dispose()`) drop the oldest. */
  entries: ServedEntry[]
}
const served = new WeakMap<object, ServedConfig>()

/** A served holder released: its guardrails and ceiling stop applying; the others' remain. */
function releaseServedEntry(agent: object, entry: ServedEntry): void {
  const cfg = served.get(agent)
  if (cfg === undefined) return
  const at = cfg.entries.indexOf(entry)
  if (at >= 0) cfg.entries.splice(at, 1)
}

/**
 * The SDK's own handle, always: declared guardrails and a step ceiling are installed on it as its
 * `send`, so every served caller gets the object `Agent.registry.get(id)` returns. As the handle is
 * shared, its `send` enforces what the ACTIVE served holders declared (all their guardrails, the
 * lowest ceiling), recomputed on every send: a caller without guards cannot strip another's, and a
 * released caller's constraints stop applying.
 */
function servedHandle(
  agent: SdkAgentHandle<SdkMessage>,
  entry: ServedEntry,
): SdkAgentHandle<SdkMessage> {
  let cfg = served.get(agent)
  if (cfg === undefined) {
    const live: ServedConfig = { send: agent.send.bind(agent), entries: [] }
    cfg = live
    served.set(agent, live)
    const base = {
      agentId: agent.agentId,
      dispose: () => agent.dispose(),
      send: (msg: string, sendOpts?: SdkSendOptions) => {
        const ceilings = live.entries.flatMap((e) => (e.max === undefined ? [] : [e.max]))
        return live.send(
          msg,
          ceilings.length === 0 ? sendOpts : { maxIterations: Math.min(...ceilings), ...sendOpts },
        )
      },
    } as SdkAgentHandle<SdkMessage>
    Object.defineProperty(agent, 'send', {
      value: (msg: string, sendOpts?: SdkSendOptions) =>
        withGuardrails(base, [...new Set(live.entries.flatMap((e) => e.guards))]).send(
          msg,
          sendOpts,
        ),
      configurable: true,
      writable: true,
      enumerable: false,
    })
  }
  cfg.entries.push(entry)
  return agent
}

/**
 * {@link toAgentFactory} with the typed bridge contract: the handle's `stream()` yields
 * `AgentStreamEvent` (via `withTypedStream`) instead of the SDK messages ACP reads. Same projection,
 * guards and step ceiling; only the stream's vocabulary differs. Use `toAgentFactory` for a host that
 * dispatches on SDK messages (ACP), and this for a consumer that wants framework events.
 */
export function toTypedAgentFactory(
  def: DefinitionOrThunk,
  opts: Parameters<typeof toAgentFactory>[1],
): (sessionId: string) => Promise<SdkAgentHandle> {
  const served = toAgentFactory(def, opts)
  return async (sessionId: string) => withTypedStream(await served(sessionId))
}

/**
 * loopzero#139 — wrap a served handle so the declared guardrails actually run.
 *
 * The other half of the reported bypass. `compileAgentDefinition` produces `compiled.guardrails`
 * from `.guardrails([...])`, and only `loop/agent-runner.ts` ever read it — so the SAME definition
 * served over ACP ran with every input and output guard absent. An agent whose author declared
 * "block prompt injection" answered injected prompts; one that declared "redact secrets" returned
 * them. (The HITL half was closed by M96, which made `approvals` a mandatory `ApprovalPosture`.)
 *
 * ## Why here, and not as an SDK plugin
 *
 * The issue proposes compiling guardrails into a `Plugin` so enforcement is runtime-level. Measured
 * against the SDK's hook surface at 4.37.0, that is not achievable: `pre_user_send` returns only
 * `PreUserSendResult { recalledContext? }`, so a handler can add memory context but cannot block or
 * rewrite the prompt; and `post_assistant_reply` is documented fire-and-forget — its return value is
 * discarded and `wait()` never blocks on it. Neither can reject or redact, which is the entire job
 * of a guard. Enforcing there would produce a gate that reports without gating, which is worse than
 * the current honest absence.
 *
 * So it lands where the framework already owns the boundary (ADR-0040 § D2 — guards at the boundary
 * are framework core, not runtime), reusing `runInputGuards`/`runOutputGuards` rather than
 * reimplementing the policy: two copies of a security rule is how the two paths diverged in the
 * first place.
 *
 * ## The residual gap, stated
 *
 * The runner moderates the stream as it flows. The served turn's `stream()` (B-414) yields the
 * guarded completed reply as one message, or nothing on a block, so a block is not mid-token.
 */

/** Fold a function-valued selection into a static `skills.enabled`; a static list is untouched. */
async function withResolvedSkills(
  compiled: CompiledAgentOptions,
  runContext: Record<string, unknown> | undefined,
): Promise<CompiledAgentOptions> {
  if (!compiled.skillsResolver) return compiled
  const settings = await resolveSkillsSettings(compiled.skillsResolver, runContext ?? {})
  return settings === undefined
    ? compiled
    : { ...compiled, skills: { ...compiled.skills, ...settings } }
}
