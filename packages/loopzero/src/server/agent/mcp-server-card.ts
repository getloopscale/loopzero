/**
 * The MCP Server Card an agent may publish beside its MCP route, as `modelcontextprotocol/ext-server-card`
 * defines it (Apache-2.0, read at commit 28db12c, 2026-11-19): `GET <mcp url>/server-card` answers
 * `application/mcp-server-card+json`, readable from any origin, cacheable, and validated by ETag.
 *
 * The card is public by design, so it is served only when the agent asks for it twice: it opts into
 * MCP (`export const mcp = true`) and declares the card (`export const mcpServerCard = { ... }`). Its
 * route skips the agent's `policy`; the MCP route itself keeps it.
 *
 * Web-standard only: this runs where `node:*` does not exist.
 */

import { version as LOOPZERO_VERSION } from '../../../package.json'

const SERVER_CARD_PATH = /^\/api\/agents\/([^/]+)\/mcp\/server-card$/
const SCHEMA_URL = 'https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json'
const MEDIA_TYPE = 'application/mcp-server-card+json'
const NAME_SHAPE = /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/

/** The CORS headers the extension requires on every answer of this route. */
const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET',
  'access-control-allow-headers': 'Content-Type, If-None-Match',
  'access-control-expose-headers': 'ETag',
} as const

/**
 * What an agent declares as `export const mcpServerCard`. The version and the address of the MCP
 * route are filled in by the framework.
 */
export interface McpServerCardDeclaration {
  /** Reverse-DNS server name with one slash, such as `com.example/triage`. */
  readonly name: string
  /** One to 100 characters. */
  readonly description: string
  /** Display name, one to 100 characters. */
  readonly title?: string
  readonly websiteUrl?: string
  readonly repository?: {
    readonly url: string
    readonly source: string
    readonly subfolder?: string
    readonly id?: string
  }
  readonly icons?: readonly {
    readonly src: string
    readonly mimeType?: string
    readonly sizes?: readonly string[]
    readonly theme?: 'light' | 'dark'
  }[]
}

/** Return the agent name when `urlPath` is an agent's server card path, else `null`. */
export function isMcpServerCardPath(urlPath: string): string | null {
  const match = SERVER_CARD_PATH.exec(urlPath)
  return match ? decodeURIComponent(match[1]) : null
}

/** The card a module declares, or `undefined` when it declares none. */
export function readMcpServerCard(mod: unknown): unknown {
  return (mod as { mcpServerCard?: unknown } | null | undefined)?.mcpServerCard
}

function cardProblem(card: unknown): string | null {
  if (card === null || typeof card !== 'object') return 'mcpServerCard must be an object'
  const { name, description, title } = card as Record<string, unknown>
  if (typeof name !== 'string' || name.length < 3 || name.length > 200 || !NAME_SHAPE.test(name)) {
    return `mcpServerCard.name must be a reverse-DNS name with one slash, such as "com.example/agent" (got ${JSON.stringify(name)})`
  }
  if (typeof description !== 'string' || description.length < 1 || description.length > 100) {
    return 'mcpServerCard.description must be a string of 1 to 100 characters'
  }
  if (
    title !== undefined &&
    (typeof title !== 'string' || title.length < 1 || title.length > 100)
  ) {
    return 'mcpServerCard.title must be a string of 1 to 100 characters'
  }
  return null
}

async function etagOf(body: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  return `"${hex}"`
}

function withoutTrailingSlashes(url: string): string {
  let end = url.length
  while (end > 0 && url[end - 1] === '/') end -= 1
  return url.slice(0, end)
}

/** Where the card points clients: the agent's MCP route under `baseUrl`, else under the request's origin. */
function mcpUrlOf(agentPath: string, baseUrl: string, request: Request): string {
  const origin = baseUrl === '' ? new URL(request.url).origin : withoutTrailingSlashes(baseUrl)
  return `${origin}${encodeURI(agentPath)}/mcp`
}

export interface McpServerCardContext {
  /** The path the agent is served on. */
  readonly agentPath: string
  readonly baseUrl: string
  /** The app's version; the loopzero version when the app has none. */
  readonly appVersion?: string
}

/**
 * Answer a request on an agent's server card path: 204 to the CORS preflight, 304 when the caller's
 * `If-None-Match` holds the current ETag, 200 with the card otherwise, and 500 naming the field when
 * the declared card breaks the extension's schema.
 */
export async function handleMcpServerCard(
  card: unknown,
  context: McpServerCardContext,
  request: Request,
): Promise<Response> {
  if (request.method.toUpperCase() === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS })
  }
  const problem = cardProblem(card)
  if (problem !== null) {
    return new Response(
      JSON.stringify({ error: { code: 'MCP_SERVER_CARD_INVALID', message: problem } }),
      { status: 500, headers: { 'content-type': 'application/json; charset=utf-8' } },
    )
  }
  const declared = card as McpServerCardDeclaration
  const body = JSON.stringify({
    $schema: SCHEMA_URL,
    ...declared,
    version: context.appVersion ?? LOOPZERO_VERSION,
    remotes: [
      { type: 'streamable-http', url: mcpUrlOf(context.agentPath, context.baseUrl, request) },
    ],
  })
  const etag = await etagOf(body)
  const headers = { ...CORS_HEADERS, 'cache-control': 'public, max-age=3600', etag }
  if (request.headers.get('if-none-match') === etag) {
    return new Response(null, { status: 304, headers })
  }
  return new Response(body, { status: 200, headers: { ...headers, 'content-type': MEDIA_TYPE } })
}
