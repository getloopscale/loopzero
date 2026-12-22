/**
 * M15/M16 follow-up — shared dispatcher for the agent AUXILIARY routes that BOTH dev (vite
 * middleware) and prod (`loopzero start` handler) must serve identically. Before this, these routes
 * were wired only into the dev middleware, so a built/deployed app served none of them (agent cards,
 * MCP, pending-approvals listing all 404'd in production).
 *
 * Single source of truth (DRY): one Web-Request→Response dispatcher, two callers. It handles the
 * routes that derive purely from the agent module + shared registry:
 *  - **M15** `GET /.well-known/<name>/agent-card.json` → {@link handleAgentCard}
 *  - **M14** `GET /api/agents/<name>/approvals`        → {@link handleListApprovals}
 *  - **M16** `POST /api/agents/<name>/mcp`             → {@link handleMcpJsonRpc}
 *  - `POST /api/agents/<name>/a2a`                     → {@link serveA2A} (A2A protocol 1.0)
 *  - **M37** `GET /api/agents/<name>/runs/<id>/stream` → {@link handleAgentRunReconnect}
 *  - `POST`, `GET`, `PUT` on `/api/agents/<name>/feedback` → {@link handleFeedback}
 *  - **M39** the two thread routes                     → {@link handleThreadMessage} / {@link handleThreadStream}
 *
 * Channels (M27) are NOT here: a channel webhook needs app-supplied `validators` + `onMessage`, so
 * the app wires `handleChannelWebhook` in its own route (it cannot be auto-derived from the module).
 * The HITL approve route stays in each caller (it carries caller-specific rate-limiting/CSRF plumbing).
 *
 * ## Deciding and answering are two functions, and that is the fix
 *
 * This used to be one call that took a not-yet-converted request, decided whether it owned the path
 * and answered in the same breath. A caller could therefore learn "this is an agent aux route" only
 * by receiving the finished `Response` — too late to run anything around the handler. So the plugin
 * lifecycle, which every other branch of `loopzero start` runs, was never run here: `onRequest`,
 * `onResponse` and `onError` fired for a file route and for the plain agent route and for none of
 * these six, and the observability plugin therefore emitted no `http.request` span for the endpoints
 * that spend tokens and settle human decisions (getloopscale/loopzero#405).
 *
 * {@link matchAgentAuxRoute} decides; {@link serveMatchedAuxRoute} answers. A caller brackets the
 * gap with whatever the request lifecycle owes — and a seventh route added to the match table
 * inherits that bracket instead of having to remember it.
 */
import type { RouteSubject } from '../../core/contracts/route-policy.js'
import type { AgentNode } from '../scan/agent-scan.js'
import { validateCsrfRequest, type CsrfMode } from '../security/csrf.js'

import { isA2AExposed, isA2APath, serveA2A, serveA2ACard } from './a2a-route.js'
import { refuseA2ASession } from './a2a-session.js'
import {
  AgentCallerUnresolvedError,
  admitAgentRequest,
  agentAccessDenied,
  answerUnresolvedCaller,
  answeringSubjectResolver,
  readAgentPolicy,
  type AgentAccessParams,
  type AgentSubjectResolver,
} from './agent-access.js'
import { isAgentCardPath, handleAgentCard } from './agent-card-handler.js'
import type { ApiKeyResolver } from './api-key-resolver.js'
import { getApprovalRegistry } from './approval-registry.js'
import {
  type AgentFeedback,
  handleFeedback,
  matchFeedbackPath,
  readAgentFeedback,
} from './feedback.js'
import {
  handleAgentRunReconnectShared,
  isAgentRunStreamPath,
} from './handle-agent-run-reconnect.js'
import {
  handleThreadMessage,
  handleThreadStreamShared,
  isThreadMessagePath,
  isThreadStreamPath,
} from './handle-thread-routes.js'
import {
  isListApprovalsPath,
  handleListApprovals,
  handleListDurableApprovals,
} from './list-approvals-handler.js'
import { extractAppResources } from './mcp-app-resources.js'
import { readMcpExtensions } from './mcp-extensions.js'
import { isMcpPath, handleMcpJsonRpc, parseMcpHttpBody } from './mcp-handler.js'
import {
  handleMcpOAuthMetadata,
  isMcpOAuthMetadataPath,
  mcpOAuthChallenge,
  readMcpOAuth,
} from './mcp-oauth-resource.js'
import { handleMcpServerCard, isMcpServerCardPath, readMcpServerCard } from './mcp-server-card.js'
import { getRunEventCache } from './run-event-cache.js'
import { handleTraces, matchTracePath, type TracePath } from './traces.js'

/** JSON error envelope (mirrors mount-agent.ts:37 — the parity source for the MCP CSRF gate). */
function jsonError(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

/** Dependencies the aux dispatcher needs from its caller (dev or prod). */
interface AuxRouteDeps {
  /** Discovered agents (from `scanAgents`). */
  agents: readonly AgentNode[]
  /** Load an agent module from its file path (dev: vite loader; prod: dynamic import). */
  loadModule: (filePath: string) => Promise<unknown>
  /** Absolute base URL (`http(s)://host`) for the agent-card endpoint URLs. */
  baseUrl: string
  /**
   * M34 (#97) — CSRF enforcement mode for the MCP route. `POST /api/agents/<name>/mcp` drives the
   * agent (spends LLM tokens), so a cross-origin POST MUST be rejected in `'strict'` — parity with
   * the agent-run route (`mount-agent.ts:83-91`). Defaults to `'strict'` (safe-by-default); a caller
   * that already gated upstream may pass `'off'`.
   */
  csrfMode?: CsrfMode
  /**
   * The app's version (its `package.json`), which the MCP route's `initialize` names the server
   * with. Unset, the server names the loopzero version.
   */
  appVersion?: string
  /**
   * M39 — lazily resolve the provider apiKey. Required only for the thread
   * follow-up route (which drives the agent); resolved on demand so non-agent
   * aux routes (card, approvals, stream) never need a provider key.
   *
   * loopzero#328 — it receives the model the agent declares, so the credential matches the provider
   * the agent asked for. It was called with no argument, before the module was even compiled, so
   * an agent declaring `anthropic/…` was handed whichever key env priority found first.
   */
  resolveApiKey?: ApiKeyResolver
  /**
   * Who is asking (getloopscale/loopzero#365). Invoked ONLY from {@link serveMatchedAuxRoute}, and only
   * when the matched path's agent declares a policy — so the application's `createContext` never
   * runs for a url this dispatcher merely declines. {@link matchAgentAuxRoute} is not given it, for
   * the same reason it is not given the request body: deciding must cost nothing.
   */
  resolveSubject?: AgentSubjectResolver
}

/**
 * One aux route, already decided. Carries what the match resolved so the serve half re-derives
 * nothing: the agent node it looked up, and for MCP the module it had to open in order to answer
 * the opt-in question at all.
 */
export type AgentAuxRoute =
  | { readonly kind: 'card'; readonly agent: AgentNode }
  | { readonly kind: 'approvals'; readonly agent: AgentNode }
  | { readonly kind: 'run-stream'; readonly agent: AgentNode; readonly runId: string }
  | { readonly kind: 'thread-stream'; readonly agent: AgentNode; readonly sessionId: string }
  | { readonly kind: 'thread-message'; readonly agent: AgentNode; readonly sessionId: string }
  | { readonly kind: 'mcp'; readonly agent: AgentNode; readonly mod: unknown }
  | { readonly kind: 'a2a'; readonly agent: AgentNode; readonly mod: unknown }
  | {
      readonly kind: 'feedback'
      readonly agent: AgentNode
      readonly feedback: AgentFeedback
      readonly feedbackId?: string
    }
  | {
      readonly kind: 'traces'
      readonly agent: AgentNode
      readonly feedback: AgentFeedback
      readonly path: TracePath
    }
  | { readonly kind: 'mcp-server-card'; readonly agent: AgentNode; readonly card: unknown }
  | { readonly kind: 'mcp-oauth-metadata'; readonly agent: AgentNode; readonly declared: unknown }

/**
 * Resolve `name` to a discovered agent and build a route from it, or `null` when there is no name
 * (the path did not match) or no such agent (fall through to the caller's 404).
 *
 * Both misses collapse to `null` deliberately: every one of them means "this dispatcher does not
 * answer this url", and the path families below are mutually exclusive, so a family that declines
 * can safely let the next matcher look.
 */
function routeFor<R>(
  deps: AuxRouteDeps,
  name: string | null,
  build: (agent: AgentNode) => R,
): R | null {
  if (name === null) return null
  const agent = deps.agents.find((a) => a.name === name)
  return agent === undefined ? null : build(agent)
}

/** The GET-only aux routes: agent card, approvals listing, run stream, thread stream. */
function matchGetAuxRoute(verb: string, urlPath: string, deps: AuxRouteDeps): AgentAuxRoute | null {
  if (verb !== 'GET') return null

  // M15 — A2A agent card at `/.well-known/<name>/agent-card.json`.
  const card = routeFor(
    deps,
    isAgentCardPath(urlPath),
    (agent) => ({ kind: 'card', agent }) as const,
  )
  if (card !== null) return card

  // M14 — the pending HITL approvals of one agent.
  const approvals = routeFor(
    deps,
    isListApprovalsPath(urlPath),
    (agent) => ({ kind: 'approvals', agent }) as const,
  )
  if (approvals !== null) return approvals

  // M37 — the durable run stream (`/runs/<runId>/stream`), reconnect or observe.
  const run = isAgentRunStreamPath(urlPath)
  if (run !== null) {
    return routeFor(
      deps,
      run.name,
      (agent) => ({ kind: 'run-stream', agent, runId: run.runId }) as const,
    )
  }

  // M39 — subscribe to a thread (`/threads/<sessionId>/stream`).
  const stream = isThreadStreamPath(urlPath)
  if (stream === null) return null
  return routeFor(
    deps,
    stream.name,
    (agent) => ({ kind: 'thread-stream', agent, sessionId: stream.sessionId }) as const,
  )
}

/** The POST-only aux routes: thread follow-up and MCP. */
async function matchPostAuxRoute(
  verb: string,
  urlPath: string,
  deps: AuxRouteDeps,
): Promise<AgentAuxRoute | null> {
  if (verb !== 'POST') return null

  // M39 — a follow-up message on a thread.
  const msg = isThreadMessagePath(urlPath)
  if (msg !== null) {
    return routeFor(
      deps,
      msg.name,
      (agent) => ({ kind: 'thread-message', agent, sessionId: msg.sessionId }) as const,
    )
  }

  // A2A protocol 1.0, on unless the agent exports `a2a = false`.
  const a2aAgent = routeFor(deps, isA2APath(urlPath), (found) => found)
  if (a2aAgent !== null) {
    const a2aMod = await deps.loadModule(a2aAgent.filePath)
    return isA2AExposed(a2aMod) ? { kind: 'a2a', agent: a2aAgent, mod: a2aMod } : null
  }

  // M16 — the JSON-RPC MCP server, behind the M34 opt-in.
  const agent = routeFor(deps, isMcpPath(urlPath), (found) => found)
  if (agent === null) return null
  // M34 — DEFAULT-DENY: an agent is NOT exposed on MCP unless it explicitly opts in with a named
  // `export const mcp = true` (blueprint D5 — default-EXPOSE is the footgun magnified by the
  // multi-surface thesis). Absent the opt-in, fall through to 404 (the agent is web-only). This is a
  // breaking change from the M16 auto-mount (documented in the CHANGELOG § Security).
  const mod = await deps.loadModule(agent.filePath)
  return isMcpExposed(mod) ? { kind: 'mcp', agent, mod } : null
}

/**
 * The agent's MCP Server Card (GET, and the OPTIONS preflight a cross-origin `If-None-Match` needs).
 * Owned only when the agent opted into MCP AND declares `mcpServerCard`, so an agent that publishes
 * nothing falls through to 404 like any other unknown path.
 */
async function matchServerCardRoute(
  verb: string,
  urlPath: string,
  deps: AuxRouteDeps,
): Promise<AgentAuxRoute | null> {
  if (verb !== 'GET' && verb !== 'OPTIONS') return null
  const agent = routeFor(deps, isMcpServerCardPath(urlPath), (found) => found)
  if (agent === null) return null
  const mod = await deps.loadModule(agent.filePath)
  const card = readMcpServerCard(mod)
  return isMcpExposed(mod) && card !== undefined ? { kind: 'mcp-server-card', agent, card } : null
}

/**
 * The agent's OAuth protected resource metadata (RFC 9728), GET and its CORS preflight. Owned only
 * when the agent opted into MCP AND declares `mcpOAuth`.
 */
async function matchMcpOAuthMetadataRoute(
  verb: string,
  urlPath: string,
  deps: AuxRouteDeps,
): Promise<AgentAuxRoute | null> {
  if (verb !== 'GET' && verb !== 'OPTIONS') return null
  const agent = routeFor(deps, isMcpOAuthMetadataPath(urlPath), (found) => found)
  if (agent === null) return null
  const mod = await deps.loadModule(agent.filePath)
  const declared = readMcpOAuth(mod)
  return isMcpExposed(mod) && declared !== undefined
    ? { kind: 'mcp-oauth-metadata', agent, declared }
    : null
}

/** The feedback routes, owned only when the agent exports `feedback`. */
async function matchFeedbackRoute(
  verb: string,
  urlPath: string,
  deps: AuxRouteDeps,
): Promise<AgentAuxRoute | null> {
  const path = matchFeedbackPath(verb, urlPath)
  const agent = routeFor(deps, path?.name ?? null, (found) => found)
  if (path === null || agent === null) return null
  const feedback = readAgentFeedback(await deps.loadModule(agent.filePath))
  if (feedback === undefined) return null
  const { feedbackId } = path
  return { kind: 'feedback', agent, feedback, ...(feedbackId === undefined ? {} : { feedbackId }) }
}

/** The trace routes, owned only when the agent exports `feedback`, like the feedback routes. */
async function matchTracesRoute(
  verb: string,
  urlPath: string,
  deps: AuxRouteDeps,
): Promise<AgentAuxRoute | null> {
  const path = matchTracePath(verb, urlPath)
  const agent = routeFor(deps, path?.name ?? null, (found) => found)
  if (path === null || agent === null) return null
  const feedback = readAgentFeedback(await deps.loadModule(agent.filePath))
  return feedback === undefined ? null : { kind: 'traces', agent, feedback, path }
}

/**
 * Does this dispatcher own `urlPath`? Returns the matched route, or `null` to fall through (not an
 * aux path, wrong method, unknown agent, or an agent that did not opt into MCP).
 *
 * loopzero#400 — this function is where the "convert only on a path you are about to answer" rule
 * now lives, and it is enforced by the signature rather than by discipline: it is handed a method
 * and a url and has no request to convert. Converting in order to decide is what drained the Node
 * body stream on every path this dispatcher declined, so an ordinary `POST /api/…` file route then
 * waited forever for an `'end'` that had already fired — no status, no timeout, no response.
 *
 * The one branch that does real work here is MCP, which must open the module to read its
 * `export const mcp` opt-in. That is deliberate: a match that could still fall through would hand
 * the caller a request it had already started a lifecycle for, and the span opened for it would
 * either double-count or never close.
 */
export async function matchAgentAuxRoute(
  method: string,
  urlPath: string,
  deps: AuxRouteDeps,
): Promise<AgentAuxRoute | null> {
  const verb = method.toUpperCase()
  return (
    matchGetAuxRoute(verb, urlPath, deps) ??
    (await matchServerCardRoute(verb, urlPath, deps)) ??
    (await matchMcpOAuthMetadataRoute(verb, urlPath, deps)) ??
    (await matchFeedbackRoute(verb, urlPath, deps)) ??
    (await matchTracesRoute(verb, urlPath, deps)) ??
    (await matchPostAuxRoute(verb, urlPath, deps))
  )
}

/** What {@link admitAux} decided, and — when a policy declared one — who was admitted. */
interface Admission {
  readonly refusal: Response | null
  /** The admitted caller's id, or `undefined` when no policy asked for one. */
  readonly subject: string | undefined
}

/**
 * Evaluate the agent's declared policy for one aux endpoint.
 *
 * Returns the refusal `Response`, or `null` when the caller is admitted. Loading the module here is
 * what makes the gate reachable at all: the policy is an export of the agent file, and three of
 * these branches previously answered without ever opening it.
 */
async function admitAux(
  deps: AuxRouteDeps,
  agent: AgentNode,
  params: AgentAccessParams,
  body?: unknown,
): Promise<Admission> {
  const mod = await deps.loadModule(agent.filePath)
  // The subject is RECORDED rather than resolved twice. `admitAgentRequest` returns before touching
  // the resolver when the policy is absent or `'public'`, which is the guarantee `resolveSubject`'s
  // own docblock makes: the application's `createContext` must not run for a url this dispatcher
  // merely declines. Wrapping preserves that exactly — `seen` stays `undefined` in those cases —
  // while the approvals branch gets the id it needs to scope its answer.
  // #179 — the resolver answers a caller it could not resolve: 401 for a rejected credential,
  // 500 IDENTITY_UNAVAILABLE for an app whose resolution failed. A policy that throws is a
  // different failure with a different cause, and keeps escaping (B-254).
  const resolve = answeringSubjectResolver(deps.resolveSubject, params)
  // A box rather than a `let`: the assignment happens inside a closure the compiler cannot see as
  // reachable before the read, so a plain binding narrows to `never` and `seen?.id` stops compiling.
  const admitted: { subject: RouteSubject | null } = { subject: null }
  const recording: AgentSubjectResolver | undefined =
    resolve === undefined
      ? undefined
      : async () => {
          admitted.subject = await resolve()
          return admitted.subject
        }
  let decision
  try {
    decision = await admitAgentRequest(
      readAgentPolicy(mod, agent.filePath),
      recording,
      params,
      body,
    )
  } catch (err) {
    if (err instanceof AgentCallerUnresolvedError)
      return { refusal: err.answer(), subject: undefined }
    throw err
  }
  const refusal = decision.allowed ? null : agentAccessDenied(decision, params)
  return { refusal, subject: admitted.subject?.id }
}

/**
 * Answer a route {@link matchAgentAuxRoute} already claimed. Always returns a `Response` — every
 * fall-through was decided upstream, which is what lets a caller open a request span before this
 * runs and be sure something will close it.
 */
export async function serveMatchedAuxRoute(
  route: AgentAuxRoute,
  request: Request,
  deps: AuxRouteDeps,
): Promise<Response> {
  if (route.kind === 'card') {
    const mod = await deps.loadModule(route.agent.filePath)
    // An agent served over A2A publishes the card of its A2A endpoint; one that opted out keeps
    // the card it had.
    return isA2AExposed(mod)
      ? serveA2ACard(route.agent, mod, request, deps.baseUrl)
      : handleAgentCard(mod, route.agent.name, route.agent.agentPath, deps.baseUrl)
  }

  // getloopscale/loopzero#365 — the approvals listing used to answer 200 with every pending approval
  // id to anyone who asked, and the id is all the approve route needs to settle a paused tool.
  if (route.kind === 'approvals') {
    const admission = await admitAux(deps, route.agent, {
      agent: route.agent.name,
      endpoint: 'approvals',
    })
    if (admission.refusal !== null) return admission.refusal
    // SCOPED to this caller. `admitAux` answered "may you touch this agent's approvals"; it cannot
    // answer "which of them are yours", and the registry is process-wide by contract.
    const registry = getApprovalRegistry()
    return registry.store === undefined
      ? handleListApprovals(registry, admission.subject)
      : handleListDurableApprovals(registry, admission.subject, route.agent.name)
  }

  // M37 — INTENTIONALLY open (no CSRF, no auth gate): a GET is not CSRF-vulnerable, the run-start
  // POST is already gated, and the `runId` is a 122-bit UUID minted BY THE SERVER (`mintRunId`) and
  // handed only to the caller that started the run — a capability the framework issued rather than
  // a name the caller chose. That is the property the thread and conversation keys lack, and it is
  // the whole of the difference. Observe-by-runId is a FEATURE. Do NOT add a
  // custom-header CSRF check here: browsers send NO custom headers with `EventSource`, so it would
  // break native SSE reconnect.
  if (route.kind === 'run-stream') {
    return handleAgentRunReconnectShared(route.runId, request, getRunEventCache())
  }

  if (route.kind === 'mcp') return serveMcpRoute(route, request, deps)
  if (route.kind === 'a2a') return serveA2ARoute(route, request, deps)
  if (route.kind === 'feedback') return serveFeedbackRoute(route, request, deps)
  if (route.kind === 'traces') return serveTracesRoute(route, request, deps)

  // Public on purpose: the extension requires any origin to read it, and the agent asked for it by
  // declaring `mcpServerCard`. It carries no tools and reaches nothing; the MCP route keeps the policy.
  if (route.kind === 'mcp-server-card') {
    return handleMcpServerCard(
      route.card,
      { agentPath: route.agent.agentPath, baseUrl: deps.baseUrl, appVersion: deps.appVersion },
      request,
    )
  }

  // Public on purpose, like the card: an MCP client reads it before it has a token.
  if (route.kind === 'mcp-oauth-metadata') {
    return handleMcpOAuthMetadata(
      route.declared,
      {
        agentName: route.agent.name,
        agentPath: route.agent.agentPath,
        baseUrl: deps.baseUrl,
      },
      request,
    )
  }

  return serveThreadRoute(route, request, deps)
}

/**
 * M39 — serve the thread routes:
 *  - `POST .../threads/<sessionId>/message` (follow-up) — loads the module, drives
 *    the run headless via the thread dispatcher. Needs `resolveApiKey` (drives the
 *    agent) → 501 when absent (rather than a silent 404).
 *  - `GET .../threads/<sessionId>/stream` (subscribe) — attach to the active/next
 *    run's durable stream. INTENTIONALLY open (GET, no custom headers — like the
 *    M37 reconnect route).
 *
 * SECURITY (thread stream): unlike the M37 reconnect route — keyed on an
 * `mintRunId()` UUID (122-bit unguessable) — the thread stream is keyed on the
 * caller-supplied `sessionId`, so an app using a PREDICTABLE sessionId (a user id,
 * an email, a tenant-derived key) is one guess away from another party reading the
 * thread's live conversation.
 *
 * getloopscale/loopzero#365 — this paragraph used to end by telling the application it
 * "MUST add its own auth gate before this endpoint", and no such gate was constructible:
 * the URL is dispatched before route matching, so no `route()` and no middleware ever
 * saw it. The gate is the agent's own `export const policy`, evaluated here, and the
 * instruction is now one an application can follow.
 */
async function serveThreadRoute(
  route: Extract<AgentAuxRoute, { kind: 'thread-stream' | 'thread-message' }>,
  request: Request,
  deps: AuxRouteDeps,
): Promise<Response> {
  const { agent, sessionId } = route
  const reserved = refuseA2ASession(sessionId)
  if (reserved !== undefined) return reserved

  if (route.kind === 'thread-stream') {
    const { refusal } = await admitAux(deps, agent, {
      agent: agent.name,
      endpoint: 'thread-stream',
      sessionId,
    })
    return refusal ?? handleThreadStreamShared(sessionId, request)
  }

  const { refusal } = await admitAux(deps, agent, {
    agent: agent.name,
    endpoint: 'thread-message',
    sessionId,
  })
  if (refusal !== null) return refusal
  if (deps.resolveApiKey === undefined) {
    // MEDIUM-1 — the path matched but the caller wired no provider-key resolver.
    // Fail loudly (501) instead of a silent 404 that reads as "route not found".
    return jsonError(
      501,
      'NOT_CONFIGURED',
      'Thread follow-up requires a provider API key (resolveApiKey was not provided to serveMatchedAuxRoute).',
    )
  }
  const mod = await deps.loadModule(agent.filePath)
  return handleThreadMessage({
    mod,
    // Passed unresolved: `makeThreadStartRun` calls it once the module is compiled and the
    // model is known (loopzero#328).
    apiKey: deps.resolveApiKey,
    sessionId,
    request,
    source: `agent "${agent.name}"`,
    // getloopscale/loopzero#406 — the label above reads well in an `AgentDefinitionError` and is not
    // a name; the spans get the name, so the same agent is one series whichever route started it.
    agentName: agent.name,
    csrfMode: deps.csrfMode ?? 'strict',
  })
}

/**
 * The MCP route's policy gate: the refusal `Response`, or `null` when the caller is admitted.
 *
 * getloopscale/loopzero#365 — the MCP route drives the agent and reaches its tools, so it answers to
 * the same declared policy as the run route. A caller of an agent that names its authorization
 * servers is told where to sign in (401 + WWW-Authenticate) when it is anonymous or its token was
 * rejected (getloopscale/loopzero#179); a caller the policy refuses by identity keeps the 403.
 */
async function admitMcpCaller(
  route: Extract<AgentAuxRoute, { kind: 'mcp' }>,
  request: Request,
  deps: AuxRouteDeps,
): Promise<Response | null> {
  const { agent, mod } = route
  const mcpParams = { agent: agent.name, endpoint: 'mcp' as const }
  const oauth = readMcpOAuth(mod)
  const challenge = (): Response | null =>
    oauth === undefined
      ? null
      : mcpOAuthChallenge(
          oauth,
          { agentName: agent.name, agentPath: agent.agentPath, baseUrl: deps.baseUrl },
          request,
        )
  let decision
  try {
    decision = await admitAgentRequest(
      readAgentPolicy(mod, agent.filePath),
      deps.resolveSubject,
      mcpParams,
    )
  } catch (err) {
    if (!(err instanceof AgentCallerUnresolvedError)) throw err
    const answer = err.answer()
    // A rejected credential is told where to sign in; an outage keeps its 500.
    return answer.status === 401 ? (challenge() ?? answer) : answer
  }
  if (decision.allowed) return null
  const anonymous = ((await deps.resolveSubject?.()) ?? null) === null
  return (anonymous ? challenge() : null) ?? agentAccessDenied(decision, mcpParams)
}

/**
 * Serve the MCP route with the M34 gates. The opt-in check already ran in the match (it is what
 * decides ownership), so what is left here is: default-DENY policy → CSRF → dispatch.
 */
async function serveMcpRoute(
  route: Extract<AgentAuxRoute, { kind: 'mcp' }>,
  request: Request,
  deps: AuxRouteDeps,
): Promise<Response> {
  const { agent } = route
  // #179 — one resolver for the route, so the reads after the gate answer like the gate does.
  const resolveSubject = answeringSubjectResolver(deps.resolveSubject, {
    agent: agent.name,
    endpoint: 'mcp',
  })
  return answerUnresolvedCaller(() =>
    serveAdmittedMcp(route, request, {
      ...deps,
      ...(resolveSubject === undefined ? {} : { resolveSubject }),
    }),
  )
}

async function serveAdmittedMcp(
  route: Extract<AgentAuxRoute, { kind: 'mcp' }>,
  request: Request,
  deps: AuxRouteDeps,
): Promise<Response> {
  const { agent, mod } = route

  const refusal = await admitMcpCaller(route, request, deps)
  if (refusal !== null) return refusal

  // M34 (#97) — enforce CSRF BEFORE any work. The MCP route drives the agent (real LLM tokens), so a
  // cross-origin POST must be rejected — parity with the agent-run route (`mount-agent.ts:83-91`).
  const csrfMode = deps.csrfMode ?? 'strict'
  if (csrfMode === 'strict') {
    const csrf = validateCsrfRequest(request)
    if (!csrf.valid) return jsonError(403, 'CSRF_FAILED', `CSRF check failed: ${csrf.reason}`)
  }

  const parsed = await parseMcpHttpBody(request)
  if ('error' in parsed) return parsed.error
  const body = parsed.body
  // M30 — pass the agent's declared `ui://` App resources (named `appResources` export) so the MCP
  // server advertises + serves them via resources/list + resources/read.
  const extensions = readMcpExtensions(mod)
  const subject = extensions.tasks === undefined ? null : await deps.resolveSubject?.()
  return handleMcpJsonRpc(mod, agent.name, body, extractAppResources(mod), {
    request,
    ...extensions,
    ...(subject ? { subject: subject.id } : {}),
    ...(deps.appVersion === undefined ? {} : { serverInfo: { version: deps.appVersion } }),
  })
}

/**
 * Whether a request carries what a browser adds and a protocol client does not: an `Origin`, a
 * `Sec-Fetch-Site` or a cookie. CSRF is a browser sending the user's ambient credentials to a site
 * the user did not mean to call, so it needs one of these. An A2A client of another framework sends
 * none of them and cannot be asked for the `X-LoopZero-Action` header, so the CSRF check applies to
 * the first kind of request only.
 */
function sentByABrowser(request: Request): boolean {
  const { headers } = request
  return headers.has('origin') || headers.has('sec-fetch-site') || headers.has('cookie')
}

/**
 * Serve the A2A route: the agent's policy, then CSRF (it drives the agent), then the protocol.
 *
 * Tasks are scoped to the admitted caller's id. An agent with no policy admits without resolving
 * anybody, so its callers share one scope; a task id is a random UUID, so another caller cannot
 * name one it was not given.
 */
async function serveA2ARoute(
  route: Extract<AgentAuxRoute, { kind: 'a2a' }>,
  request: Request,
  deps: AuxRouteDeps,
): Promise<Response> {
  const { agent, mod } = route
  const params = { agent: agent.name, endpoint: 'a2a' as const }
  const resolveSubject = answeringSubjectResolver(deps.resolveSubject, params)
  const admission = await admitAux({ ...deps, resolveSubject }, agent, params)
  if (admission.refusal !== null) return admission.refusal
  const csrfMode = deps.csrfMode ?? 'strict'
  if (csrfMode === 'strict' && sentByABrowser(request)) {
    const csrf = validateCsrfRequest(request)
    if (!csrf.valid) return jsonError(403, 'CSRF_FAILED', `CSRF check failed: ${csrf.reason}`)
  }
  return answerUnresolvedCaller(async () => {
    // Tasks are scoped to the caller even when the policy admits everybody: a public agent's
    // callers must not list or read each other's tasks.
    const subject = (await resolveSubject?.()) ?? null
    return serveA2A(agent, mod, request, {
      baseUrl: deps.baseUrl,
      csrfMode,
      ...(resolveSubject === undefined ? {} : { resolveSubject }),
      ...(deps.resolveApiKey === undefined ? {} : { resolveApiKey: deps.resolveApiKey }),
      ...(subject === null ? {} : { subjectId: subject.id }),
    })
  })
}

/** Serve a feedback route: the agent's policy first, then the caller's own feedback. */
async function serveFeedbackRoute(
  { agent, feedback, feedbackId }: Extract<AgentAuxRoute, { kind: 'feedback' }>,
  request: Request,
  deps: AuxRouteDeps,
): Promise<Response> {
  const params = { agent: agent.name, endpoint: 'feedback' as const }
  const resolveSubject = answeringSubjectResolver(deps.resolveSubject, params)
  const { refusal } = await admitAux({ ...deps, resolveSubject }, agent, params)
  if (refusal !== null) return refusal
  return answerUnresolvedCaller(async () =>
    handleFeedback(request, {
      agentName: agent.name,
      feedback,
      ...(feedbackId === undefined ? {} : { feedbackId }),
      // Asked again here because an agent with no policy admits without resolving anybody.
      subject: (await resolveSubject?.()) ?? null,
      csrfMode: deps.csrfMode ?? 'strict',
    }),
  )
}

async function serveTracesRoute(
  { agent, feedback, path }: Extract<AgentAuxRoute, { kind: 'traces' }>,
  request: Request,
  deps: AuxRouteDeps,
): Promise<Response> {
  // The agent's policy admits the caller as it does on the feedback endpoint; canReadAll then decides.
  const params = { agent: agent.name, endpoint: 'feedback' as const }
  const resolveSubject = answeringSubjectResolver(deps.resolveSubject, params)
  const { refusal } = await admitAux({ ...deps, resolveSubject }, agent, params)
  if (refusal !== null) return refusal
  return answerUnresolvedCaller(async () =>
    handleTraces(request, {
      ...path,
      agentName: agent.name,
      feedback,
      subject: (await resolveSubject?.()) ?? null,
      csrfMode: deps.csrfMode ?? 'strict',
    }),
  )
}

/**
 * M34 — DEFAULT-DENY opt-in check: is this agent module exposed on the MCP surface? An agent opts in
 * with a named `export const mcp = true` (mirroring the `appResources` named-export convention).
 * Anything else (absent / falsy) → NOT exposed. Read at the emit layer (blueprint D5).
 */
function isMcpExposed(mod: unknown): boolean {
  return (mod as { mcp?: unknown } | null | undefined)?.mcp === true
}
