/**
 * OAuth for an agent's MCP route, on the resource server side of the MCP authorization spec: the
 * protected resource metadata (RFC 9728) at
 * `/.well-known/oauth-protected-resource/api/agents/<name>/mcp`, and the 401 with
 * `WWW-Authenticate: Bearer resource_metadata="..."` that tells an MCP client where to find it.
 *
 * Opt-in, like the server card: the agent opts into MCP (`export const mcp = true`) and names its
 * authorization servers (`export const mcpOAuth = { authorizationServers: [...] }`). Checking the
 * token is still the application's job, in `server/context.ts`, and the agent's `policy` still
 * decides; this module only makes the refusal of an anonymous caller say how to sign in.
 *
 * Web-standard only: this runs where `node:*` does not exist.
 */

/** RFC 9728 puts the metadata under this prefix, followed by the path of the resource. */
export const OAUTH_METADATA_PREFIX = '/.well-known/oauth-protected-resource'

const METADATA_PATH = /^\/\.well-known\/oauth-protected-resource\/api\/agents\/([^/]+)\/mcp$/

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET',
  'access-control-allow-headers': 'Content-Type',
} as const

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8' } as const

/** What an agent declares as `export const mcpOAuth`. */
export interface McpOAuthDeclaration {
  /** Issuer URLs of the authorization servers whose tokens the app accepts. At least one. */
  readonly authorizationServers: readonly string[]
  /** Scopes a token for this agent may carry; sent as `scopes_supported` and in the challenge. */
  readonly scopes?: readonly string[]
  /** A human-readable name for the resource (`resource_name`). */
  readonly resourceName?: string
}

/** The agent name when `urlPath` is an agent's protected resource metadata path, else `null`. */
export function isMcpOAuthMetadataPath(urlPath: string): string | null {
  const match = METADATA_PATH.exec(urlPath)
  return match ? decodeURIComponent(match[1]) : null
}

/** The declaration a module exports, or `undefined` when it exports none. */
export function readMcpOAuth(mod: unknown): unknown {
  return (mod as { mcpOAuth?: unknown } | null | undefined)?.mcpOAuth
}

function isStringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && item !== '')
}

function declarationProblem(declared: unknown): string | null {
  if (declared === null || typeof declared !== 'object') return 'mcpOAuth must be an object'
  const { authorizationServers, scopes, resourceName } = declared as Record<string, unknown>
  if (!isStringList(authorizationServers) || authorizationServers.length === 0) {
    return 'mcpOAuth.authorizationServers must list at least one authorization server URL'
  }
  if (scopes !== undefined && !isStringList(scopes)) {
    return 'mcpOAuth.scopes must be a list of non-empty strings'
  }
  if (resourceName !== undefined && typeof resourceName !== 'string') {
    return 'mcpOAuth.resourceName must be a string'
  }
  return null
}

function invalid(problem: string): Response {
  return new Response(JSON.stringify({ error: { code: 'MCP_OAUTH_INVALID', message: problem } }), {
    status: 500,
    headers: JSON_TYPE,
  })
}

function withoutTrailingSlashes(url: string): string {
  let end = url.length
  while (end > 0 && url[end - 1] === '/') end -= 1
  return url.slice(0, end)
}

/** Where the agent's MCP route and its metadata live. */
export interface McpOAuthContext {
  readonly agentName: string
  /** The path the agent is served on. */
  readonly agentPath: string
  /** The app's public origin; the request's origin when empty. */
  readonly baseUrl: string
}

function urlsOf(
  context: McpOAuthContext,
  request: Request,
): { resource: string; metadata: string } {
  const origin =
    context.baseUrl === '' ? new URL(request.url).origin : withoutTrailingSlashes(context.baseUrl)
  const path = `${encodeURI(context.agentPath)}/mcp`
  return {
    resource: `${origin}${path}`,
    metadata: `${origin}${OAUTH_METADATA_PREFIX}${path}`,
  }
}

/** Answer the metadata path: 204 to the CORS preflight, the RFC 9728 document otherwise. */
export function handleMcpOAuthMetadata(
  declared: unknown,
  context: McpOAuthContext,
  request: Request,
): Response {
  if (request.method.toUpperCase() === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS })
  }
  const problem = declarationProblem(declared)
  if (problem !== null) return invalid(problem)
  const { authorizationServers, scopes, resourceName } = declared as McpOAuthDeclaration
  const body = {
    resource: urlsOf(context, request).resource,
    authorization_servers: authorizationServers,
    ...(scopes === undefined ? {} : { scopes_supported: scopes }),
    bearer_methods_supported: ['header'],
    ...(resourceName === undefined ? {} : { resource_name: resourceName }),
  }
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { ...CORS_HEADERS, ...JSON_TYPE, 'cache-control': 'public, max-age=3600' },
  })
}

/** The 401 an anonymous MCP caller gets, naming where the resource metadata is. */
export function mcpOAuthChallenge(
  declared: unknown,
  context: McpOAuthContext,
  request: Request,
): Response {
  const problem = declarationProblem(declared)
  if (problem !== null) return invalid(problem)
  const { scopes } = declared as McpOAuthDeclaration
  const scope = scopes === undefined || scopes.length === 0 ? '' : `, scope="${scopes.join(' ')}"`
  return new Response(
    JSON.stringify({
      error: {
        code: 'UNAUTHENTICATED',
        message: `Agent "${context.agentName}" requires an OAuth access token; the WWW-Authenticate header names where to get one.`,
      },
    }),
    {
      status: 401,
      headers: {
        ...JSON_TYPE,
        'www-authenticate': `Bearer resource_metadata="${urlsOf(context, request).metadata}"${scope}`,
      },
    },
  )
}
