/**
 * MCP revision 2026-07-28, served by the official `@modelcontextprotocol/server`.
 *
 * That revision has no `initialize`: each request names its own version and client, in its `_meta`
 * and in headers. The official server checks them and answers `server/discover`; what the methods
 * answer comes from the same functions the 2025 revisions use, so the approval and plugin rules
 * cannot differ between the two.
 */
import {
  createMcpHandler,
  type Implementation,
  isLegacyRequest,
  type ListToolsResult,
  McpServer,
  ProtocolError,
  type ServerCapabilities,
} from '@modelcontextprotocol/server'
import type { SkillsExtension } from '@modelcontextprotocol/server/ext/skills'
import { z } from 'zod'

export const MODERN_PROTOCOL_VERSION = '2026-07-28'

const ANY_PARAMS = z.looseObject({})

/** A refusal an MCP method answers with, as a JSON-RPC error. */
export class McpMethodError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message)
    this.name = 'McpMethodError'
  }
}

/** The methods a server answers, by name. A method returns its result, or a promise of it, or throws. */
export type McpMethods = Readonly<
  Record<string, (params: unknown, signal?: AbortSignal) => unknown>
>

export interface ModernServer {
  readonly serverInfo: Implementation
  readonly capabilities: ServerCapabilities
  readonly methods: McpMethods
  /** Skills to serve beside the methods. */
  readonly skills?: SkillsExtension
}

/** stdout belongs to the protocol when the agent is served over stdio. */
const logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: console.error,
  error: console.error,
}

/** The form revision 2026-07-28 gives a header value that may not be plain ASCII. */
function asHeader(value: string): string {
  return `=?base64?${Buffer.from(value).toString('base64')}?=`
}

/** The headers revision 2026-07-28 asks for, as the body implies them. */
function headersOf(body: unknown): Record<string, string> {
  const { method, params } = (body ?? {}) as {
    method?: unknown
    params?: { name?: unknown; uri?: unknown; taskId?: unknown; _meta?: Record<string, unknown> }
  }
  const target = params?.name ?? params?.uri ?? params?.taskId
  const version = params?._meta?.['io.modelcontextprotocol/protocolVersion']
  return {
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
    ...(typeof version === 'string' ? { 'mcp-protocol-version': version } : {}),
    ...(typeof method === 'string' ? { 'mcp-method': method } : {}),
    ...(typeof target === 'string' ? { 'mcp-name': asHeader(target) } : {}),
  }
}

/** The request as HTTP. A message that came over stdio, or alone, gets the headers its body implies. */
function asHttp(body: unknown, request: Request | undefined): Request {
  return new Request(request?.url ?? 'http://localhost/mcp', {
    method: 'POST',
    headers: request?.headers ?? headersOf(body),
    // The official server closes the exchange when this aborts, which aborts the method's signal.
    ...(request === undefined ? {} : { signal: request.signal }),
  })
}

/** Whether `body` is a request of revision 2026-07-28. */
export async function isModernRequest(body: unknown, request?: Request): Promise<boolean> {
  return !(await isLegacyRequest(asHttp(body, request), body))
}

/** Answer one 2026-07-28 request. `request` is the HTTP request it came in, when there was one. */
export async function answerModernRequest(
  served: ModernServer,
  body: unknown,
  request?: Request,
): Promise<Response> {
  const { id, method } = body as { id: unknown; method: string }
  if (method === 'subscriptions/listen') {
    // The official server would hold the stream open, and nothing here ever publishes to it.
    const error = { code: -32601, message: 'Method not found: this server sends no notifications' }
    return Response.json({ jsonrpc: '2.0', id, error })
  }
  const handler = createMcpHandler(() => serverFor(served, (body as { params?: unknown }).params), {
    legacy: 'reject',
    responseMode: 'json',
    logger,
  })
  try {
    const response = await handler.fetch(asHttp(body, request), { parsedBody: body })
    return new Response(await response.text(), response)
  } finally {
    await handler.close()
  }
}

function isSkillUri(uri: unknown): boolean {
  return typeof uri === 'string' && uri.toLowerCase().startsWith('skill://')
}

function serverFor(
  { serverInfo, capabilities, methods, skills }: ModernServer,
  sentParams: unknown,
): McpServer {
  const server = new McpServer(serverInfo, { capabilities })
  skills?.attach(server)
  for (const [method, answer] of Object.entries(methods)) {
    const respond = async (
      params: unknown,
      signal?: AbortSignal,
    ): Promise<Record<string, unknown>> => {
      try {
        return (await answer(params, signal)) as Record<string, unknown>
      } catch (error) {
        if (error instanceof McpMethodError) throw new ProtocolError(error.code, error.message)
        throw error
      }
    }
    if (method.startsWith('tasks/')) {
      // The official server takes `inputResponses` out of the params as its own, so the method
      // reads them as the client sent them.
      server.server.setRequestHandler(method, { params: ANY_PARAMS }, () => respond(sentParams))
      continue
    }
    if (skills !== undefined && method === 'resources/read') {
      // The skill files are resources too. The extension answers for its own.
      server.server.use(method, (request, ctx, next) =>
        isSkillUri(request.params?.uri) ? next(request, ctx) : respond(request.params),
      )
      continue
    }
    // `resources/list` belongs to the `resources` capability; without it the method does not exist.
    if (!Object.hasOwn(capabilities, method.split('/')[0])) continue
    // The tools come with a JSON Schema and their own checks, so they are not registered one by one.
    // The request's own signal aborts both when the HTTP client goes away and on
    // `notifications/cancelled`.
    server.server.setRequestHandler(
      method as 'tools/list',
      ({ params }, ctx) => respond(params, ctx.mcpReq.signal) as Promise<ListToolsResult>,
    )
  }
  return server
}
