/**
 * Serve A2A protocol 1.0 (and 0.3 through the official compatibility layer) over Web `Request` and
 * `Response`, on top of the official `@a2a-js/sdk` server core.
 *
 * The SDK owns the protocol: method dispatch, the task lifecycle, streaming, resubscription, push
 * notifications and the error codes. It ships an express binding only, so this module is the Web
 * binding, ported from the SDK's `server/express/json_rpc_handler.ts`: content type check, body
 * bound, version negotiation, and the rule that a stream which fails before its first event answers
 * as a JSON-RPC error instead of a 200 event stream.
 */
import {
  A2A_VERSION_HEADER,
  Extensions,
  formatSSEErrorEvent,
  formatSSEEvent,
  HTTP_EXTENSION_HEADER,
  SSE_HEADERS,
} from '@a2a-js/sdk'
import { LegacyJsonRpcTransportHandler } from '@a2a-js/sdk/compat/v0_3/server'
import {
  defaultServerCallContextBuilder,
  JsonRpcTransportHandler,
  validateVersion,
  type A2ARequestHandler,
  type ServerCallContext,
  type User,
} from '@a2a-js/sdk/server'

/** What a request with no `A2A-Version` header speaks, per the specification. */
const ABSENT_VERSION = '0.3'
const LEGACY_EXTENSION_HEADER = 'x-a2a-extensions'
const LEGACY_RESUBSCRIBE = 'tasks/resubscribe'
const DEFAULT_MAX_BODY_BYTES = 1024 * 1024

const PARSE_ERROR = -32700
const INTERNAL_ERROR = -32603
const CONTENT_TYPE_NOT_SUPPORTED = -32005

export interface A2AWebHandlerOptions {
  readonly requestHandler: A2ARequestHandler
  /**
   * Who is calling. The SDK scopes every stored task and push configuration to this user, so two
   * callers never see each other's tasks. Omitted, every caller is the same anonymous user.
   */
  readonly user?: (request: Request) => User | undefined | Promise<User | undefined>
  /**
   * Also answer A2A 0.3 requests (no `A2A-Version` header, or `0.3`). The agent card must then
   * list a `0.3` JSON-RPC interface too. Default true, so a peer still on 0.3 keeps working.
   */
  readonly legacyCompat?: boolean
  /** The largest body read, in bytes; a larger one answers 413. Default 1 MiB. */
  readonly maxBodyBytes?: number
}

/**
 * What one request adds to its call context. The executor sees the same context
 * (`requestContext.context`), so `state` reaches the turn the request runs.
 */
export interface A2ARequestScope {
  /** The caller, in place of `options.user`. */
  readonly user?: User
  readonly state?: Readonly<Record<string, unknown>>
}

type RpcId = string | number | null
interface RpcError {
  code: number
  message: string
  data?: unknown
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function rpcError(id: RpcId, error: RpcError, status = 200): Response {
  return json({ jsonrpc: '2.0', id, error }, status)
}

/** Read at most `limit` bytes; `null` when the body is larger. */
async function readBounded(request: Request, limit: number): Promise<string | null> {
  if (request.body === null) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

/** The request's JSON-RPC id, echoed on an error; a missing or malformed one answers as `null`. */
// eslint-disable-next-line sonarjs/function-return-type -- JSON-RPC 2.0 defines the id as a string, a number or null
function idOf(body: unknown): RpcId {
  const id = (body as { id?: unknown } | null)?.id
  return typeof id === 'string' || typeof id === 'number' ? id : null
}

function methodOf(body: unknown): unknown {
  return (body as { method?: unknown } | null)?.method
}

function isStream(value: unknown): value is AsyncGenerator<unknown, void, undefined> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === 'function'
  )
}

const encoder = new TextEncoder()

/** An SSE `Response` over `iterator`, its first result already read. */
function sseResponse(
  first: IteratorResult<unknown>,
  iterator: AsyncIterator<unknown>,
  onError: (error: unknown) => unknown,
): Response {
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        if (first.done !== true) controller.enqueue(encoder.encode(formatSSEEvent(first.value)))
        for (;;) {
          const next = await iterator.next()
          if (next.done === true) break
          controller.enqueue(encoder.encode(formatSSEEvent(next.value)))
        }
      } catch (error) {
        controller.enqueue(encoder.encode(formatSSEErrorEvent(onError(error))))
      } finally {
        controller.close()
      }
    },
    async cancel() {
      await iterator.return?.(undefined)
    },
  })
  return new Response(stream, { status: 200, headers: SSE_HEADERS })
}

/** An SSE `Response` holding one error event. */
function sseErrorResponse(error: unknown): Response {
  return new Response(encoder.encode(formatSSEErrorEvent(error)), {
    status: 200,
    headers: SSE_HEADERS,
  })
}

/** The request's protocol version, and the error mapping that version speaks. */
interface Negotiated {
  readonly requestedVersion: string | undefined
  readonly useLegacy: boolean
  readonly mapError: (error: unknown) => RpcError
}

function negotiate(request: Request, legacyEnabled: boolean): Negotiated {
  const requestedVersion = request.headers.get(A2A_VERSION_HEADER) ?? undefined
  const useLegacy = legacyEnabled && (requestedVersion ?? ABSENT_VERSION) === ABSENT_VERSION
  const mapError = (error: unknown): RpcError =>
    useLegacy
      ? LegacyJsonRpcTransportHandler.mapToLegacyJSONRPCError(error)
      : JsonRpcTransportHandler.mapToJSONRPCError(error)
  return { requestedVersion, useLegacy, mapError }
}

/** The parsed body, or the response that refuses it. */
async function readRpcBody(
  request: Request,
  limit: number,
): Promise<{ body: unknown } | { refusal: Response }> {
  const contentType = request.headers.get('content-type')
  const mediaType = contentType?.split(';', 1)[0]?.trim().toLowerCase()
  if (contentType !== null && mediaType !== 'application/json') {
    return {
      refusal: rpcError(null, {
        code: CONTENT_TYPE_NOT_SUPPORTED,
        message: `Unsupported Content-Type "${contentType}"; expected application/json.`,
      }),
    }
  }
  const text = await readBounded(request, limit)
  if (text === null) return { refusal: new Response(null, { status: 413 }) }
  try {
    return { body: JSON.parse(text) as unknown }
  } catch {
    return { refusal: rpcError(null, { code: PARSE_ERROR, message: 'Invalid JSON payload.' }) }
  }
}

async function callContext(
  request: Request,
  negotiated: Negotiated,
  options: A2AWebHandlerOptions,
  scope: A2ARequestScope,
): Promise<ServerCallContext> {
  const user = scope.user ?? (await options.user?.(request))
  const extensionsHeader = negotiated.useLegacy
    ? (request.headers.get(LEGACY_EXTENSION_HEADER) ?? request.headers.get(HTTP_EXTENSION_HEADER))
    : request.headers.get(HTTP_EXTENSION_HEADER)
  const context = defaultServerCallContextBuilder({
    extensions: Extensions.parseServiceParameter(extensionsHeader ?? undefined),
    user,
    headers: Object.fromEntries(request.headers),
    requestedVersion: negotiated.requestedVersion,
  })
  validateVersion(context.requestedVersion, await options.requestHandler.getAgentCard(), 'JSONRPC')
  for (const [key, value] of Object.entries(scope.state ?? {})) context.state.set(key, value)
  return context
}

/** Turn what the transport returned into a `Response`. */
async function respond(result: unknown, body: unknown, negotiated: Negotiated): Promise<Response> {
  if (!isStream(result)) return json(result)
  const asError = (error: unknown): unknown => ({
    jsonrpc: '2.0',
    id: idOf(body),
    error: negotiated.mapError(error),
  })
  const iterator = result[Symbol.asyncIterator]()
  // A 0.3 resubscribe always answers as an event stream, as the SDK's own binding does. Any other
  // stream that fails before its first event answers as a plain JSON-RPC error.
  const alwaysStream = negotiated.useLegacy && methodOf(body) === LEGACY_RESUBSCRIBE
  let first: IteratorResult<unknown>
  try {
    first = await iterator.next()
  } catch (error) {
    return alwaysStream ? sseErrorResponse(asError(error)) : json(asError(error))
  }
  return sseResponse(first, iterator, asError)
}

/**
 * A `(request) => Response` that answers A2A JSON-RPC at whatever path the caller mounts it on.
 * Only POST is answered; the agent card is served separately, at its well-known path.
 */
export function createA2AWebHandler(
  options: A2AWebHandlerOptions,
): (request: Request, scope?: A2ARequestScope) => Promise<Response> {
  const transport = new JsonRpcTransportHandler(options.requestHandler)
  const legacy =
    options.legacyCompat === false
      ? undefined
      : new LegacyJsonRpcTransportHandler(options.requestHandler)
  const limit = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES

  return async (request, scope = {}) => {
    if (request.method !== 'POST') {
      return new Response(null, { status: 405, headers: { allow: 'POST' } })
    }
    const negotiated = negotiate(request, legacy !== undefined)
    const read = await readRpcBody(request, limit)
    if ('refusal' in read) return read.refusal

    let context: ServerCallContext
    try {
      context = await callContext(request, negotiated, options, scope)
    } catch (error) {
      const mapped = negotiated.mapError(error)
      return rpcError(idOf(read.body), mapped, mapped.code === INTERNAL_ERROR ? 500 : 200)
    }

    const handler = negotiated.useLegacy && legacy !== undefined ? legacy : transport
    const result: unknown = await handler.handle(read.body as never, context)
    const response = await respond(result, read.body, negotiated)
    const activated = context.activatedExtensions
    if (activated !== undefined && activated.length > 0) {
      const name = negotiated.useLegacy ? LEGACY_EXTENSION_HEADER : HTTP_EXTENSION_HEADER
      response.headers.set(name, activated.join(', '))
    }
    return response
  }
}
