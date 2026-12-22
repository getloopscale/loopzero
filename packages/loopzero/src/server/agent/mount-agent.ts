/**
 * M2 (loopzero-ai-first) — mount a scanned `agents/<name>.ts` module as an SSE endpoint.
 *
 * The SINGLE wiring point shared by dev (vite middleware) and prod (built server), so the
 * two never drift (EC-4). Web-Standard `Request` → `Response`: parse the chat body, compile
 * the module (`compileAgentModule`, converges both surfaces), stream via the M0/M1 canonical
 * protocol (`streamAgentUIMessages` → `uiMessageStreamResponse`).
 *
 * Request body — accepts the `@ai-sdk/react` `useChat` shape (`{ id, messages: UIMessage[] }`,
 * the typed-client path) AND a simple `{ message, sessionId? }` shape (M0/M1-style clients).
 */
import {
  compileLoadedAgentModule,
  resolveAgentModule,
  resolveSkillsSettings,
  streamAgentUIMessages,
} from 'loopzero-agents'
import type { AgentRunLeases } from 'loopzero-sdk'

import type { RoutePolicy } from '../../core/contracts/route-policy.js'
import { requestTrace } from '../observability/request-trace.js'
import { newSpanId } from '../observability/trace-context-propagation.js'
import { validateCsrfRequest, type CsrfMode } from '../security/csrf.js'

import { refuseA2ASession } from './a2a-session.js'
import {
  admitAgentRequest,
  agentAccessDenied,
  answerUnresolvedCaller,
  answeringSubjectResolver,
  memoizeSubject,
  readAgentPolicy,
  type AgentSubjectResolver,
} from './agent-access.js'
import type { ApiKeyResolver } from './api-key-resolver.js'
import type { ResumeApproval } from './approve-agent.js'
import {
  buildAgentHitl,
  buildSuspensionRecorder,
  discardAbandonedApprovals,
} from './build-agent-streamer.js'
import { durableUiMessageStreamResponse } from './durable-ui-message-stream-response.js'
import { readAgentFeedback } from './feedback.js'
import { observeServedRun } from './observe-served-run.js'
import { peekResumeRefusal } from './resume-refusal.js'
import { getRunEventCache, mintRunId } from './run-event-cache.js'
import { scoreServedRun } from './score-served-run.js'

// Re-exported so existing importers keep working. It is declared in its own module because
// `build-agent-streamer.ts` needs it too and this file already imports from there (no-circular).
export type { ApiKeyResolver } from './api-key-resolver.js'

/** The message + session extracted from a chat request, or `null` when the body is invalid. */
interface AgentRequestInput {
  message: string
  sessionId: string
}

/** Extract the text of a `{ type: 'text', text: string }` part from an untrusted value. */
function partText(part: unknown): string {
  if (typeof part !== 'object' || part === null) return ''
  const p = part as Record<string, unknown>
  return p.type === 'text' && typeof p.text === 'string' ? p.text : ''
}

function jsonError(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

/**
 * Extract `{ message, sessionId }` from a chat request body. Returns `null` when neither the
 * ai-sdk `messages` shape nor the simple `message` shape yields non-empty user text.
 */
export function parseAgentRequestBody(body: unknown): AgentRequestInput | null {
  if (typeof body !== 'object' || body === null) return null
  const b = body as Record<string, unknown>

  // ai-sdk useChat shape: { id, messages: UIMessage[] } — take the last message's text parts.
  if (Array.isArray(b.messages) && b.messages.length > 0) {
    const last: unknown = b.messages[b.messages.length - 1]
    if (typeof last !== 'object' || last === null) return null
    const lastParts = (last as Record<string, unknown>).parts
    const parts: unknown[] = Array.isArray(lastParts) ? lastParts : []
    const text = parts.map(partText).join('')
    if (text.length === 0) return null
    const sessionId = typeof b.id === 'string' && b.id.length > 0 ? b.id : crypto.randomUUID()
    return { message: text, sessionId }
  }

  // Simple shape: { message, sessionId? }.
  if (typeof b.message === 'string' && b.message.length > 0) {
    const sessionId =
      typeof b.sessionId === 'string' && b.sessionId.length > 0 ? b.sessionId : crypto.randomUUID()
    return { message: b.message, sessionId }
  }

  return null
}

/** Non-runtime options for {@link mountAgent} (grouped so the call stays ≤ 5 params). */
interface MountAgentOptions {
  /** Labels a fail-fast `AgentDefinitionError` (the agent file path). Default `'agent module'`. */
  source?: string
  /** CSRF posture at this boundary. Default `'strict'`; `'off'` when a controller already gated (G5). */
  csrfMode?: CsrfMode
  /**
   * loopzero-file-based-config (EC-1) — the framework-resolved app root. When the agent opted into
   * `.loopzero/` file-based config (`.settingSources([...])`), discovery points here, NOT `process.cwd()`.
   */
  projectRoot?: string
  /**
   * The agent's name, as the scanner discovered it. Reported to the policy under
   * `params.agent` and named in a refusal. Defaults to {@link MountAgentOptions.source}.
   */
  agentName?: string
  /**
   * Who may run this agent, and against which conversation
   * (getloopscale/loopzero#365).
   *
   * NORMALLY ABSENT, and that is the fix rather than an omission: the policy is read from the
   * agent module's own `export const policy`, so it travels with the agent instead of depending
   * on every caller remembering to pass it. This option exists for a host that resolved the
   * decision itself (an `@Expose`-bound controller, an embedder), and it OVERRIDES the module's
   * declaration when given.
   *
   * Evaluated against the parsed request body, so a policy can ask who owns the
   * conversation being resumed. Absent on both ends ⇒ not evaluated, matching the route
   * executors: absence means "not declared" and is not reinterpreted as denial. Absence is
   * refused at scan time instead, where the file that omitted it can be named.
   */
  policy?: RoutePolicy
  /** The request comes from the A2A route, the one route that may open a session in its namespace. */
  a2aSession?: true
  /**
   * Resolve the authenticated caller. Invoked at most once, and only when a policy exists — an
   * agent declaring `'public'` never pays for the application's `createContext`.
   */
  resolveSubject?: AgentSubjectResolver
  /**
   * Run a CONTINUATION turn instead of reading a message from the request: the approve route
   * resumes a deferred session with the person's answer (#1960). The request body is not read and
   * the run policy is not re-evaluated — the approve route already admitted the caller.
   */
  continuation?: {
    sessionId: string
    toolDecisions: readonly {
      toolUseId: string
      behavior: 'allow' | 'deny'
      message?: string
      /** The data a tool that paused its own call resumes with (#172). */
      resumeData?: unknown
    }[]
    /** The tool the decisions answer, whose `resumeSchema` checks any `resumeData` first. */
    toolName?: string
    /**
     * Continue the turn a stopped process left unfinished in this session, from its last written
     * step, instead of answering deferred calls. `toolDecisions` is then empty. Sent by the
     * recovery worker of `loopzero start` (`agent-run-recovery.ts`).
     */
    recover?: true
  }
  /**
   * Hold each turn under a lease and write it step by step, so a turn whose process stopped is
   * continued by the recovery worker. Absent ⇒ a turn is written once, when it ends.
   */
  durableTurns?: {
    readonly leases: AgentRunLeases
    readonly leaseMs?: number
  }
}

/**
 * Read the body and decide whether this caller may run the agent at all.
 *
 * Both gates live here, and both run BEFORE the module is compiled and long
 * before the SDK is reached — the same reason the CSRF gate upstream runs first:
 * an agent run spends real tokens, so a malformed request and an unauthorized one
 * are turned away before any of that is paid for. A policy evaluated after the
 * run began is a cost gate that costs.
 *
 * The policy sees the PARSED body, so it can ask who owns the conversation the
 * request is trying to resume — which is the whole point, since the endpoint
 * accepts a caller-supplied session id and the durable store resumes whatever it
 * names (getloopscale/loopzero#365).
 *
 * @returns the parsed input, or the `Response` that refuses the request.
 */
/**
 * Who owns the approvals this run raises, or `undefined` (B-016).
 *
 * Recorded only when the agent DECLARES a policy. An agent declaring `'public'` — or declaring
 * nothing — is one where identity does not govern access, and attributing its approvals would start
 * refusing callers the declaration admits: a behaviour change dressed as a bug fix. So the ledger
 * stays empty there and the approve route behaves exactly as before.
 */
async function resolveApprovalOwner(
  declaredPolicy: RoutePolicy | undefined,
  resolveOnce: AgentSubjectResolver | undefined,
): Promise<string | undefined> {
  if (declaredPolicy === undefined || declaredPolicy === 'public') return undefined
  return ((await resolveOnce?.()) ?? undefined)?.id
}

async function admitRequest(
  request: Request,
  policy: RoutePolicy | undefined,
  resolveSubject: AgentSubjectResolver | undefined,
  agentName: string,
  a2aSession: boolean,
): Promise<AgentRequestInput | Response> {
  let body: unknown = null
  try {
    body = await request.json()
  } catch {
    /* invalid/empty JSON → a 400 below */
  }

  const input = parseAgentRequestBody(body)
  if (input === null) {
    return jsonError(400, 'BAD_REQUEST', 'Request must contain a non-empty message or messages[].')
  }
  const reserved = a2aSession ? undefined : refuseA2ASession(input.sessionId)
  if (reserved !== undefined) return reserved

  const params = { agent: agentName, endpoint: 'run' as const, sessionId: input.sessionId }
  const decision = await admitAgentRequest(policy, resolveSubject, params, input)
  if (!decision.allowed) return agentAccessDenied(decision, params)

  return input
}

/** The environment variable names a resolver error mentions (`OPENROUTER_API_KEY`), in order, once each. */
function envVariablesIn(message: string): string[] {
  const names = message
    .split(/\W+/)
    .filter((word) => /^[A-Z][A-Z0-9_]*$/.test(word) && word.includes('_') && !word.endsWith('_'))
  return [...new Set(names)]
}

/**
 * The credential for the model the agent declares, or the error response when the resolver throws.
 *
 * A resolver that throws (a declared provider with no key) is answered here, in the envelope the
 * Node server produces for the same throw. The generated deploy entries call `mountAgent` with
 * nothing around it, so on AWS Lambda the throw escaped the handler and the caller got a bare
 * `502 Internal Server Error` while the reason sat only in CloudWatch (#941).
 */
function resolveKeyOrError(
  apiKey: string | ApiKeyResolver,
  compiled: { readonly model?: string; readonly plugins?: Parameters<ApiKeyResolver>[1] },
  identity: string,
): { readonly key: string; readonly failure: undefined } | { readonly failure: Response } {
  try {
    return {
      key: typeof apiKey === 'function' ? apiKey(compiled.model, compiled.plugins) : apiKey,
      failure: undefined,
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[loopzero] agent "${identity}" cannot resolve a provider credential: ${message}`)
    // The resolver's own text stays in the server log: it can carry a stack or environment detail.
    // In development the response also names the variables the resolver asked for, because the page
    // is where a newcomer looks first and a variable name is not a secret (getloopscale/loopzero#64).
    const variables = process.env.NODE_ENV === 'development' ? envVariablesIn(message) : []
    return {
      failure: jsonError(
        500,
        'INTERNAL',
        variables.length === 0
          ? 'The agent has no usable provider credential. See the server log for the reason.'
          : `The agent has no usable provider credential. Set ${variables.join(' or ')} in .env and restart the dev server.`,
      ),
    }
  }
}

/**
 * Mount a loaded agent module as a `Response`.
 *
 * `apiKey` accepts either a resolved string or an {@link ApiKeyResolver}. The resolver form exists
 * because the credential depends on the model, and the model is only known once the module is
 * compiled — inside here. Callers that resolved eagerly were choosing a provider before anyone
 * could read which one the agent asked for, which is loopzero#326.
 *
 * See {@link MountAgentOptions} for the labeling / CSRF / app-root knobs.
 */
export function mountAgent(
  mod: unknown,
  request: Request,
  apiKey: string | ApiKeyResolver,
  options: MountAgentOptions = {},
): Promise<Response> {
  // #179, #181 — a caller the app could not resolve is answered (401 for a rejected credential,
  // 500 IDENTITY_UNAVAILABLE for an outage) wherever the turn reads it, not thrown at the host.
  const resolveSubject = answeringSubjectResolver(options.resolveSubject, {
    agent: options.agentName ?? options.source ?? 'agent module',
    endpoint: 'run',
  })
  return answerUnresolvedCaller(() =>
    serveAgentTurn(mod, request, apiKey, {
      ...options,
      ...(resolveSubject === undefined ? {} : { resolveSubject }),
    }),
  )
}

// eslint-disable-next-line complexity -- the request's gates in order (CSRF, policy, input, credential), each an early response
async function serveAgentTurn(
  mod: unknown,
  request: Request,
  apiKey: string | ApiKeyResolver,
  {
    source = 'agent module',
    csrfMode = 'strict',
    projectRoot,
    agentName,
    policy,
    resolveSubject,
    continuation,
    durableTurns,
    a2aSession,
  }: MountAgentOptions = {},
): Promise<Response> {
  // Enforce CSRF BEFORE any work — an agent run spends real LLM tokens, so a cross-origin
  // POST must be rejected before it reaches the SDK (parity with actions/routes). The custom
  // `X-LoopZero-Action` header + Origin match is the same defense `executeRoute`/`executeAction`
  // apply; the `useAgent` client sends the header. `off` skips; `warn` never blocks.
  if (csrfMode !== 'off') {
    const csrf = validateCsrfRequest(request)
    if (!csrf.valid && csrfMode === 'strict') {
      return jsonError(403, 'CSRF_FAILED', `CSRF check failed: ${csrf.reason}`)
    }
  }

  // The declaration travels with the agent, not with the caller — see `agent-access.ts`. An
  // explicit option still wins, for a host that already took the decision.
  // ONE identity for the agent, resolved once: the gate judges it and the spans are labelled with
  // it. They used to be two — `agentName` for the policy, `source` for the telemetry — and the two
  // disagreed on the plain route, where `source` is the module's absolute path
  // (getloopscale/loopzero#406). A caller that names no agent still gets `source`, as the policy
  // always has; both convention routes name one, which is why neither exports a path any more.
  const identity = agentName ?? source

  const declaredPolicy = policy ?? readAgentPolicy(mod, source)

  const resolveOnce = memoizeSubject(resolveSubject)

  const admitted =
    continuation === undefined
      ? await admitRequest(request, declaredPolicy, resolveOnce, identity, a2aSession === true)
      : { message: '', sessionId: continuation.sessionId }
  if (admitted instanceof Response) return admitted
  const input = admitted

  // `mod` reaches this function from a dynamic `import()` of a path discovered at runtime (every
  // caller passes `await loadModule(agent.filePath)`, or a value the decorator dispatcher already
  // holds as `unknown`), so its shape is genuinely unknowable to the typechecker. This is the
  // boundary where an untyped disk module meets the typed API, and the cast is what a boundary cast
  // is for — the compile step still refuses anything that is not an agent module and throws
  // `AgentDefinitionError` naming `source`.
  //
  // The in-process sibling is deliberately different: `streamAgentTurnInProcess` takes `AgentModule`
  // because its consumers COMPOSE the module in code, where a type can catch the mistake before it
  // ships (getloopscale/loopzero#663).
  const compiled = compileLoadedAgentModule(
    await resolveAgentModule(mod, {
      sessionId: input.sessionId,
      subject: async () => (await resolveOnce?.()) ?? null,
    }),
    source,
  )
  const feedback = readAgentFeedback(mod)

  // Now that the model is known, let the caller pick the credential for THAT provider.
  // `compiled.plugins` reaches the resolver so a provider the agent DECLARED can serve the model
  // (#579). Without it, `.plugins(Provider.builtins())` was invisible at resolution time and the
  // prefix came back "not registered".
  const keyResult = resolveKeyOrError(apiKey, compiled, identity)
  if (keyResult.failure !== undefined) return keyResult.failure
  const resolvedApiKey = keyResult.key

  // M13 — resolve a per-request skills selector (from `defineAgent({ skills: (ctx) => [...] })`)
  // against the M7 run-context, setting `skills.enabled` before the SDK runs. `undefined` ⇒ the
  // SDK enables every discovered skill. `compiled` is fresh per request, so mutation is safe.
  if (compiled.skillsResolver) {
    const settings = await resolveSkillsSettings(compiled.skillsResolver, compiled.runContext ?? {})
    if (settings !== undefined) compiled.skills = settings
  }

  // When the agent has @HumanInTheLoop-gated tools (M4), wire the pause: the plugin's `awaitApproval`
  // registers a pending approval in the shared registry (the Promise that PAUSES the run); the
  // approve route (`handleAgentApproval`) resolves it. No gated tools ⇒ the M2 stream path unchanged.
  // Extracted to `build-agent-streamer.ts` (M39 / DRY — the thread routes reuse the same wiring).
  const owner = await resolveApprovalOwner(declaredPolicy, resolveOnce)
  const durable = { agentName: identity, sessionId: input.sessionId }
  if (continuation === undefined) await discardAbandonedApprovals(durable)
  const hitl = buildAgentHitl(compiled, owner, durable, agentName)
  const onToolSuspended = buildSuspensionRecorder(owner, durable)

  // M37 — mint a transport runId + stream through the durable layer:
  // each SSE frame is cached + `id:`-tagged so a dropped client can reconnect
  // (or a second client observe) via `GET /api/agents/<name>/runs/<runId>/stream`.
  // The runId is surfaced in the `x-loopzero-run-id` response header.
  const runId = mintRunId()
  const { traceId } = requestTrace(request)
  const started = streamAgentUIMessages(compiled, resolvedApiKey, {
    ...input,
    hitl,
    ...(onToolSuspended !== undefined ? { onToolSuspended } : {}),
    ...continuationInput(continuation),
    ...(durableTurns !== undefined
      ? {
          runLeases: durableTurns.leases,
          ...(durableTurns.leaseMs !== undefined ? { runLeaseMs: durableTurns.leaseMs } : {}),
        }
      : {}),
    signal: request.signal,
    ...agentRunLocation(compiled, projectRoot),
  })
  // #172 — a resume the SDK refuses is an answer, not a turn: 400, and the approval stays pending.
  let stream = started
  if (continuation !== undefined) {
    const peeked = await peekResumeRefusal(started)
    if ('refusal' in peeked) return peeked.refusal
    stream = peeked.stream
  }
  // M8 — spans for the run, each tool call, each HITL pause and the token usage,
  // read off the chunk stream the agent already emits. Absent adapter ⇒ the
  // stream is passed through untouched, so an app that configured no telemetry
  // pays nothing (getloopscale/loopzero#353).
  //
  // The trace the spans join is decided inside `observeServedRun`, from this
  // request — the same function the thread route calls, so the two endpoints
  // cannot drift into producing different telemetry for the same agent
  // (getloopscale/loopzero#381). What that function could not decide was the agent
  // LABEL, which arrives from here: this call used to pass `source`, so every
  // span of every run on this route carried the module's absolute path
  // (getloopscale/loopzero#406).
  // Named here so the run span and the run record the trace store keeps share one id.
  const runSpanId = newSpanId()
  return durableUiMessageStreamResponse(
    scoreServedRun(
      observeServedRun(stream, {
        agentName: identity,
        sessionId: input.sessionId,
        request,
        runSpanId,
      }),
      {
        // A continuation carries no question, and a score of an answer alone would mislead.
        feedback: continuation === undefined ? feedback : undefined,
        agentName: identity,
        input: input.message,
        traceId,
        keepRun: continuation === undefined,
        runSpanId,
      },
    ),
    { runId, traceId, cache: getRunEventCache() },
  )
}

/** What a continuation sends: the answers to deferred calls, or the recovery of a stopped turn. */
function continuationInput(continuation: MountAgentOptions['continuation']): {
  toolDecisions?: NonNullable<MountAgentOptions['continuation']>['toolDecisions']
} & {
  recoverInterruptedTurn?: true
} {
  if (continuation === undefined) return {}
  if (continuation.recover === true) return { recoverInterruptedTurn: true }
  return { toolDecisions: continuation.toolDecisions }
}

/**
 * The `resume` the approve route needs for a durable approval (#1960): runs the continuation turn
 * through `mountAgent`, so it streams on the same wire as `POST /api/agents/<name>`.
 */
export function makeApprovalResume(
  mod: unknown,
  request: Request,
  apiKey: string | ApiKeyResolver,
  options: Omit<MountAgentOptions, 'continuation'>,
): ResumeApproval {
  return (record, _decision, turn) =>
    mountAgent(mod, request, apiKey, {
      ...options,
      continuation: { sessionId: record.sessionId, toolDecisions: turn },
    })
}

/**
 * The cwd the SDK resolves the DURABLE MEMORY root from, when the agent asked for memory (#557).
 *
 * Separate from {@link resolveDiscoveryCwd} on purpose, even though both answer "which cwd". That
 * one exists for `.settingSources([...])` discovery and stays `undefined` otherwise, because
 * `undefined` is what the SDK reads as "enable everything discovered" — widening it would change
 * skill selection for every agent that never asked for memory.
 *
 * This one exists because at the declared floor (`loopzero-sdk@^4.52.1`) the memory root is
 * `resolve(memoryDir(opts.cwd))`, so an absent cwd sends `MEMORY.md` to `process.cwd()` — and
 * `resolveDiscoveryCwd`'s own docblock already records that `process.cwd()` "is not guaranteed to
 * be the app root". An operator who starts the server from a different directory gets their memory
 * written somewhere else, with nothing said.
 *
 * Naming the resolved root makes that deterministic. It does NOT relocate memory on SDK >= 4.61,
 * where the root is derived from `local.baseDir` instead — one field governing both the transcript
 * and the memory, which is `getloopscale/loopzero-sdk#463` and not fixable from here. What is fixable
 * from here is not adding a second source of nondeterminism underneath it.
 */
export function resolveMemoryCwd(
  compiled: { memory?: object },
  projectRoot: string | undefined,
): string | undefined {
  if (!memoryIsOn(compiled.memory)) return undefined
  return projectRoot
}

/**
 * Whether a compiled `memory` field means memory is ON.
 *
 * The same rule `assembleM8CreateOptions` applies when it projects the field, and deliberately not
 * a second one: the builder path carries the SDK's `MemorySettings` (which has `enabled`), while
 * the legacy decorator shape has no such field and declaring `@Memory()` at all means the author
 * wants it on. Two functions disagreeing about what "on" means is how the cwd would be named for a
 * run whose memory the adapter then did not enable, or the reverse.
 */
function memoryIsOn(memory: object | undefined): boolean {
  if (memory === undefined) return false
  if ('enabled' in memory) return (memory as { enabled?: unknown }).enabled === true
  return true
}

/**
 * loopzero-file-based-config (EC-1) — resolve the `.loopzero/` discovery cwd. When the agent opted into
 * file-based config (`.settingSources([...])`), point discovery at the framework-resolved app root,
 * NOT `process.cwd()` (which is not guaranteed to be the app root). No opt-in ⇒ `undefined` (byte-unchanged).
 */
function resolveDiscoveryCwd(
  compiled: { settingSources?: readonly unknown[] },
  projectRoot: string | undefined,
): string | undefined {
  const optedIn = (compiled.settingSources?.length ?? 0) > 0
  return projectRoot !== undefined && optedIn ? projectRoot : undefined
}

/**
 * Where a served agent runs: the cwd the SDK resolves memory and file-based config from.
 *
 * Two reasons to name a cwd, and memory is the one that must win when both apply: file-based
 * discovery works from `process.cwd()` (it just discovers less), while durable memory written to
 * `process.cwd()` lands in a directory nobody named and nobody reads (#557).
 *
 * No transcript directory is named. Session transcripts are runtime state, and the SDK writes them
 * under the project's state root (`stateRoot(cwd)` in `loopzero-sdk/persistence`:
 * `LOOPZERO_STATE_DIR`, else `~/.loopzero/projects/<encoded cwd>`) when none is given. This used to
 * name `<app>/.data/agent-sessions`, which put every conversation inside the app's tree;
 * `loopzero migrate layout` moves what an earlier version wrote there.
 */
export function agentRunLocation(
  compiled: { memory?: object; settingSources?: readonly unknown[] },
  projectRoot: string | undefined,
): { cwd: string | undefined } {
  return {
    cwd: resolveMemoryCwd(compiled, projectRoot) ?? resolveDiscoveryCwd(compiled, projectRoot),
  }
}
