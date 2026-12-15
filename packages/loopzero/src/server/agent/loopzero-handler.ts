/**
 * An app's agents inside a server that already exists: one function from a Web `Request` to a
 * `Response`, over the same routes, CSRF check, policies and streaming as `loopzero start`.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { resolve } from 'node:path'

import { appVersionOf } from '../../config/app-version.js'
import type { RouteSubject } from '../../core/contracts/route-policy.js'
import {
  incomingMessageToHandlerRequest,
  incomingMessageToWebRequest,
} from '../http/node-request.js'
import { writeWebResponseToServerResponse } from '../http/node-web-adapter.js'
import { scanAgents, type AgentNode } from '../scan/agent-scan.js'
import { createProductionLoader } from '../scan/module-loader.js'
import type { CsrfMode } from '../security/csrf.js'

import { memoizeSubject, type AgentSubjectResolver } from './agent-access.js'
import { isAgentCardPath } from './agent-card-handler.js'
import { isApprovalPath } from './approve-agent.js'
import { OAUTH_METADATA_PREFIX } from './mcp-oauth-resource.js'
import { mountAgent } from './mount-agent.js'
import { resolveModelApiKey } from './provider-resolver.js'
import { serveApproval } from './serve-approval.js'
import { matchAgentAuxRoute, serveMatchedAuxRoute } from './serve-aux-routes.js'

/** The path every route matcher is written against; a handler's own prefix stands in for it. */
const ROUTE_PREFIX = '/api/agents'

const PATH_SEGMENT = /^[A-Za-z0-9._~-]+$/

function isPrefix(value: string): boolean {
  return (
    value.startsWith('/') &&
    value
      .slice(1)
      .split('/')
      .every((part) => PATH_SEGMENT.test(part))
  )
}

/** Options of {@link createLoopZeroHandler}. */
export interface LoopZeroHandlerOptions {
  /** The directory holding `agents/`. */
  readonly projectRoot: string
  /** Where the agents are served: `<prefix>/<name>`. Omitted ⇒ `/api/agents`. */
  readonly prefix?: string
  /** The agents directory, relative to `projectRoot`. Omitted ⇒ `agents`. */
  readonly agentsDir?: string
  /** Omitted ⇒ `strict`: a POST needs the `X-LoopZero-Action` header, which `useAgent` sends. */
  readonly csrf?: CsrfMode
  /**
   * Who is asking, for the policy an agent exports. Called at most once per request, and only when
   * something needs the answer. Omitted ⇒ everybody is anonymous.
   */
  readonly subject?: (request: Request) => RouteSubject | null | Promise<RouteSubject | null>
  /** The public origin, for the URLs an agent card carries. Omitted ⇒ the request's own. */
  readonly baseUrl?: string
}

/** What a host knows about one request that the `Request` does not carry. */
export interface LoopZeroCallOptions {
  /** Who is asking. Wins over the handler's `subject`. */
  readonly subject?: AgentSubjectResolver
}

/** Options of {@link LoopZeroHandler.serveNode}. */
export interface LoopZeroNodeCallOptions extends LoopZeroCallOptions {
  /** The whole URL, for a host that knows more than the `Host` header, such as the protocol. */
  readonly url?: string
  /** The body, for a host that already read and parsed it. */
  readonly parsedBody?: unknown
}

/** Serves an app's agents. Made by {@link createLoopZeroHandler}. */
export interface LoopZeroHandler {
  (request: Request, call?: LoopZeroCallOptions): Promise<Response>
  /** The prefix the agents are served under. */
  readonly prefix: string
  /**
   * Whether `pathname` is one of this handler's. A host asks first and passes the rest on: the
   * handler answers 404 to whatever it does not know.
   */
  owns(pathname: string): boolean
  /** The same over Node's request and response. Headers already set on `res` are kept. */
  serveNode(
    req: IncomingMessage,
    res: ServerResponse,
    call?: LoopZeroNodeCallOptions,
  ): Promise<void>
}

function jsonError(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status })
}

function nodeRequest(req: IncomingMessage, call: LoopZeroNodeCallOptions): Request {
  if (call.parsedBody === undefined) {
    const request = incomingMessageToWebRequest(req)
    return call.url === undefined ? request : new Request(call.url, request)
  }
  // Whoever parsed the body drained the stream, so the request is built without it.
  const { url, headers } = incomingMessageToHandlerRequest(req)
  headers.delete('content-length')
  headers.delete('content-encoding')
  headers.set('content-type', 'application/json')
  const body = JSON.stringify(call.parsedBody)
  return new Request(call.url ?? url, { method: req.method, headers, body })
}

/**
 * Serve the agents of a project from a server of your own.
 *
 * The directory is read once, here: a missing directory, or an agent that declares no policy,
 * throws now instead of answering 404 later. `loopzero.config.ts`, `server/` and plugins are not
 * read; rate limits, logging and who is asking are the host's. A failure the routes do not answer
 * themselves, such as an agent module that does not load, rejects.
 */
export function createLoopZeroHandler(options: LoopZeroHandlerOptions): LoopZeroHandler {
  const prefix = options.prefix ?? ROUTE_PREFIX
  if (!isPrefix(prefix)) {
    throw new TypeError(
      `createLoopZeroHandler: prefix must be a path such as "/ai", with no slash at the end (got ${JSON.stringify(prefix)})`,
    )
  }
  const projectRoot = resolve(options.projectRoot)
  const agentsDir = options.agentsDir ?? 'agents'
  const agents: AgentNode[] = scanAgents(projectRoot, agentsDir).map((agent) => ({
    ...agent,
    agentPath: `${prefix}/${agent.name}`,
  }))
  if (agents.length === 0) {
    throw new Error(`createLoopZeroHandler: no agents in ${resolve(projectRoot, agentsDir)}`)
  }
  const loadModule = createProductionLoader()
  const csrfMode = options.csrf ?? 'strict'
  const metadataPrefix = `${OAUTH_METADATA_PREFIX}${prefix}/`

  function owns(pathname: string): boolean {
    if (pathname.startsWith(`${prefix}/`) || pathname.startsWith(metadataPrefix)) return true
    const card = isAgentCardPath(pathname)
    return card !== null && agents.some((agent) => agent.name === card)
  }

  /** `pathname` as the matchers know it, with their prefix in place of this handler's. */
  function routePath(pathname: string): string {
    if (pathname.startsWith(metadataPrefix)) {
      return `${OAUTH_METADATA_PREFIX}${ROUTE_PREFIX}/${pathname.slice(metadataPrefix.length)}`
    }
    return pathname.startsWith(`${prefix}/`)
      ? `${ROUTE_PREFIX}${pathname.slice(prefix.length)}`
      : pathname
  }

  async function run(
    agent: AgentNode,
    request: Request,
    resolveSubject: AgentSubjectResolver,
  ): Promise<Response> {
    if (request.method !== 'POST') {
      return jsonError(405, 'METHOD_NOT_ALLOWED', 'Agent endpoints accept POST')
    }
    return mountAgent(await loadModule(agent.filePath), request, resolveModelApiKey, {
      source: agent.filePath,
      csrfMode,
      projectRoot,
      agentName: agent.name,
      resolveSubject,
    })
  }

  async function serve(request: Request, call: LoopZeroCallOptions = {}): Promise<Response> {
    const url = new URL(request.url)
    if (!owns(url.pathname)) return jsonError(404, 'NOT_FOUND', 'Not found')
    const path = routePath(url.pathname)
    const ask = call.subject ?? (() => options.subject?.(request) ?? null)
    const resolveSubject = memoizeSubject(ask) ?? ask

    if (isApprovalPath(path)) {
      if (request.method !== 'POST') {
        return jsonError(405, 'METHOD_NOT_ALLOWED', 'Approve endpoints accept POST')
      }
      return serveApproval(request, path, {
        agents,
        loadModule,
        csrfMode,
        projectRoot,
        resolveSubject,
      })
    }
    const agent = agents.find((candidate) => candidate.agentPath === url.pathname)
    if (agent !== undefined) return run(agent, request, resolveSubject)

    const deps = {
      agents,
      loadModule,
      baseUrl: options.baseUrl ?? url.origin,
      appVersion: appVersionOf(projectRoot),
      csrfMode,
      resolveApiKey: resolveModelApiKey,
      resolveSubject,
    }
    const route = await matchAgentAuxRoute(request.method, path, deps)
    return route === null
      ? jsonError(404, 'NOT_FOUND', 'Not found')
      : serveMatchedAuxRoute(route, request, deps)
  }

  return Object.assign(serve, {
    prefix,
    owns,
    async serveNode(
      req: IncomingMessage,
      res: ServerResponse,
      call: LoopZeroNodeCallOptions = {},
    ): Promise<void> {
      await writeWebResponseToServerResponse(await serve(nodeRequest(req, call), call), res)
    },
  })
}
