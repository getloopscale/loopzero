/**
 * Serve an agent over A2A protocol 1.0 at `POST /api/agents/<name>/a2a`, and its agent card at
 * `/.well-known/<name>/agent-card.json`.
 *
 * On by default; an agent turns it off with `export const a2a = false`. The route answers to the
 * agent's declared policy like the run route does. The protocol itself (methods, task lifecycle,
 * streaming, resubscription, push) is the official SDK's, through `createA2AServer`.
 *
 * A turn runs through `mountAgent`, on the session the A2A context names, and a paused turn is
 * answered through the approval route's own handler, so the A2A path settles an approval exactly as
 * `POST .../approve/<id>` does: the owner check, the single consumption of a durable record, and the
 * continuation turn are that handler's.
 */
import { createHash } from 'node:crypto'

import {
  a2aCardResponse,
  createA2AServer,
  createTurnStreamExecutor,
  type A2AServer,
  type A2AToolDecision,
  type A2AUser,
  type AgentCardSignatureGenerator,
  type PushNotificationStore,
  type ServerCallContext,
  type TaskStore,
  type A2ATurnSource,
  buildA2ACard,
  type BuildA2ACardOptions,
} from 'loopzero-agents/a2a'

import type { AgentNode } from '../scan/agent-scan.js'
import type { CsrfMode } from '../security/csrf.js'

import { readAgentPolicy, type AgentSubjectResolver } from './agent-access.js'
import type { ApiKeyResolver } from './api-key-resolver.js'
import { getApprovalRegistry } from './approval-registry.js'
import { handleAgentApproval } from './approve-agent.js'
import { makeApprovalResume, mountAgent } from './mount-agent.js'

const A2A_PATH = /^\/api\/agents\/([^/]+)\/a2a$/

/** The agent name when `urlPath` is an agent's A2A endpoint, else `null`. */
export function isA2APath(urlPath: string): string | null {
  const match = A2A_PATH.exec(urlPath)
  return match ? decodeURIComponent(match[1]) : null
}

/** Is the agent served over A2A? Yes unless it exports `a2a = false`. */
export function isA2AExposed(mod: unknown): boolean {
  return (mod as { a2a?: unknown } | null | undefined)?.a2a !== false
}

/** How this process serves A2A: where tasks and push configurations live, and the card's signer. */
export interface A2AConfig {
  readonly tasks?: TaskStore
  /** Given, push notifications are on and their configurations kept here. */
  readonly push?: PushNotificationStore
  /** Deliver push notifications to private and loopback addresses. Only for local development. */
  readonly allowPrivateWebhooks?: boolean
  /**
   * Sign every agent card (spec section 8.4), e.g. with
   * `generateAgentCardSignature(privateKey, { alg: 'ES256', kid, typ: 'JOSE' })` from
   * `loopzero-agents/a2a`. Unset, cards are served unsigned.
   */
  readonly signCard?: AgentCardSignatureGenerator
}

let configured: A2AConfig = {}
const servers = new Map<string, A2AServer>()

/**
 * Configure A2A for every agent this process serves. Unset, tasks live in memory and are lost on
 * restart, push notifications are off and cards are unsigned. `createFileA2ATaskStore` and
 * `createFilePushNotificationStore` from `loopzero-agents/a2a` keep tasks and push configurations
 * on disk.
 */
export function configureA2A(config: A2AConfig): void {
  configured = config
  servers.clear()
}

export interface A2ARouteDeps {
  readonly baseUrl: string
  readonly csrfMode: CsrfMode
  readonly resolveSubject?: AgentSubjectResolver
  readonly resolveApiKey?: ApiKeyResolver
}

function cardOptions(agent: AgentNode, mod: unknown, baseUrl: string): BuildA2ACardOptions {
  const description = (mod as { description?: unknown } | null)?.description
  return {
    name: agent.name,
    ...(typeof description === 'string' ? { description } : {}),
    url: `${baseUrl.replace(/\/$/, '')}${agent.agentPath}/a2a`,
    streaming: true,
    pushNotifications: configured.push !== undefined,
  }
}

/** The agent card, in the version the caller asked for. */
export function serveA2ACard(
  agent: AgentNode,
  mod: unknown,
  request: Request,
  baseUrl: string,
): Promise<Response> {
  return a2aCardResponse(
    cardOptions(agent, mod, baseUrl),
    request,
    configured.signCard === undefined ? {} : { sign: configured.signCard },
  )
}

/** A request the agent route reads, carrying the caller's headers and the task's abort signal. */
function turnRequest(original: Request, url: string, body: unknown, signal: AbortSignal): Request {
  const headers = new Headers(original.headers)
  headers.set('content-type', 'application/json')
  headers.delete('content-length')
  return new Request(url, { method: 'POST', headers, body: JSON.stringify(body), signal })
}

/**
 * The session a context's turns run in, which belongs to the caller as its tasks do. A client
 * chooses its `contextId`, so two callers can send the same one; keyed by the context alone, the
 * second would read and write the first one's conversation. Hashing also keeps a client's value
 * out of session file names. Anonymous callers share one scope, as they share their tasks.
 */
function a2aSessionId(subjectId: string | undefined, contextId: string): string {
  const caller = subjectId === undefined ? 'anonymous' : 'subject:' + subjectId
  const key = `${caller}\0${contextId}`
  return `a2a-${createHash('sha256').update(key).digest('hex').slice(0, 40)}`
}

/** Turns for one agent, run through the same handlers as its HTTP routes. */
function turnSource(
  agent: AgentNode,
  mod: unknown,
  request: Request,
  deps: A2ARouteDeps & { readonly subjectId?: string },
): A2ATurnSource {
  const keyResolver = deps.resolveApiKey
  if (!keyResolver) {
    throw new Error(`A2A for agent "${agent.name}": the server was given no provider key resolver`)
  }
  const options = {
    source: agent.filePath,
    // The A2A route already checked the request; the synthetic one carries no browser origin.
    csrfMode: 'off' as const,
    agentName: agent.name,
    policy: readAgentPolicy(mod, agent.filePath),
    ...(deps.resolveSubject === undefined ? {} : { resolveSubject: deps.resolveSubject }),
  }
  const origin = new URL(request.url).origin
  return {
    start: ({ text, contextId, signal }) =>
      mountAgent(
        mod,
        turnRequest(
          request,
          `${origin}${agent.agentPath}`,
          { message: text, sessionId: a2aSessionId(deps.subjectId, contextId) },
          signal,
        ),
        keyResolver,
        options,
      ),

    async answer({ decisions, signal }) {
      let continued: Response | undefined
      for (const decision of decisions) {
        const answered = await settle(decision, signal)
        if (answered !== undefined) continued = answered
      }
      return continued
    },

    pausesInProcess: () => getApprovalRegistry().store === undefined,
  }

  /** Settle one decision through the approval route's handler. */
  async function settle(
    decision: A2AToolDecision,
    signal: AbortSignal,
  ): Promise<Response | undefined> {
    const path = `${agent.agentPath}/approve/${encodeURIComponent(decision.approvalId)}`
    const body = {
      approved: decision.approved,
      ...(decision.reason === undefined ? {} : { reason: decision.reason }),
      ...(decision.payload === undefined ? {} : { payload: decision.payload }),
    }
    const approve = turnRequest(request, `${origin}${path}`, body, signal)
    const response = await handleAgentApproval(approve, path, getApprovalRegistry(), 'off', {
      ...(options.policy === undefined ? {} : { policy: options.policy }),
      ...(deps.resolveSubject === undefined ? {} : { resolveSubject: deps.resolveSubject }),
      resume: makeApprovalResume(mod, approve, keyResolver ?? '', options),
    })
    const type = response.headers.get('content-type') ?? ''
    if (response.ok && type.includes('text/event-stream')) return response
    if (response.status === 200 || response.status === 202) return undefined
    const answer = await response.text()
    throw new Error(
      `A2A could not settle approval ${decision.approvalId}: ${String(response.status)} ${answer}`,
    )
  }
}

/** Where a request's turn source rides in the SDK's call context. */
const TURN_SOURCE_KEY = 'loopzero.a2a.turnSource'

function sourceOf(context: ServerCallContext): A2ATurnSource {
  const source = context.state.get(TURN_SOURCE_KEY) as A2ATurnSource | undefined
  if (source === undefined) throw new Error('A2A turn ran without the request that started it')
  return source
}

/** Turns read the source of the request they run for, so concurrent callers never mix. */
const contextSource: A2ATurnSource = {
  start: (input) => sourceOf(input.context).start(input),
  answer: (input) => sourceOf(input.context).answer(input),
  pausesInProcess: () => getApprovalRegistry().store === undefined,
}

/**
 * The SDK scopes every task to its caller's user name, so one caller never reads another's. An
 * anonymous caller gets no user, which the SDK files under one shared scope.
 */
function userOf(subjectId: string | undefined): A2AUser | undefined {
  return subjectId === undefined ? undefined : { isAuthenticated: true, userName: subjectId }
}

/**
 * Answer one A2A request for `agent`. The caller has already applied the agent's policy, and
 * passes the admitted caller's id.
 *
 * One A2A server per agent holds its tasks; the turn source is built per request and carried in
 * the request's call context, so each turn runs with that request's caller and headers.
 */
export function serveA2A(
  agent: AgentNode,
  mod: unknown,
  request: Request,
  deps: A2ARouteDeps & { readonly subjectId?: string },
): Promise<Response> {
  let server = servers.get(agent.name)
  if (server === undefined) {
    server = createA2AServer({
      agentCard: buildA2ACard(cardOptions(agent, mod, deps.baseUrl)),
      executor: createTurnStreamExecutor(contextSource),
      ...(configured.tasks === undefined ? {} : { taskStore: configured.tasks }),
      ...(configured.push === undefined
        ? {}
        : {
            push: {
              store: configured.push,
              allowPrivateNetworks: configured.allowPrivateWebhooks === true,
            },
          }),
      ...(configured.signCard === undefined ? {} : { signCard: configured.signCard }),
    })
    servers.set(agent.name, server)
  }
  const user = userOf(deps.subjectId)
  return server.handle(request, {
    ...(user === undefined ? {} : { user }),
    state: { [TURN_SOURCE_KEY]: turnSource(agent, mod, request, deps) },
  })
}
