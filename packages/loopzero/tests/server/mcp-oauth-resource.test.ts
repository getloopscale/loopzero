import { describe, expect, it } from 'vitest'

import {
  matchAgentAuxRoute,
  serveMatchedAuxRoute,
} from '../../src/server/agent/serve-aux-routes.js'

type AuxRouteDeps = Parameters<typeof matchAgentAuxRoute>[2]

/** The OAuth protected resource metadata (RFC 9728) an agent publishes for its MCP route. */
const AGENT = { name: 'triage', filePath: '/agents/triage.ts', agentPath: '/api/agents/triage' }
const MCP_URL = 'https://shop.example/api/agents/triage/mcp'
const METADATA_URL =
  'https://shop.example/.well-known/oauth-protected-resource/api/agents/triage/mcp'

function depsFor(mod: unknown, subject: unknown = null): AuxRouteDeps {
  return {
    agents: [AGENT],
    loadModule: async () => mod,
    baseUrl: 'https://shop.example',
    resolveSubject: async () => subject as never,
  }
}

/** Admits only an authenticated caller. */
const PROTECTED = {
  mcp: true,
  tools: [],
  agents: {},
  policy: ({ subject }: { subject: unknown }) => subject !== null,
  mcpOAuth: { authorizationServers: ['https://auth.example'], scopes: ['agents:run'] },
}

async function serve(
  method: string,
  url: string,
  mod: unknown,
  init: RequestInit = {},
  subject: unknown = null,
) {
  const deps = depsFor(mod, subject)
  const route = await matchAgentAuxRoute(method, new URL(url).pathname, deps)
  if (route === null) return null
  return serveMatchedAuxRoute(route, new Request(url, { method, ...init }), deps)
}

const INITIALIZE = {
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
}

describe('MCP OAuth protected resource', () => {
  it('unauthenticated mcp request gets a www-authenticate header pointing at resource metadata', async () => {
    const response = await serve('POST', MCP_URL, PROTECTED, INITIALIZE)

    expect(response?.status).toBe(401)
    expect(response?.headers.get('www-authenticate')).toBe(
      `Bearer resource_metadata="${METADATA_URL}", scope="agents:run"`,
    )
  })

  it('serves the resource metadata without credentials', async () => {
    const response = await serve('GET', METADATA_URL, PROTECTED)

    expect(response?.status).toBe(200)
    expect(response?.headers.get('access-control-allow-origin')).toBe('*')
    expect(await response?.json()).toEqual({
      resource: MCP_URL,
      authorization_servers: ['https://auth.example'],
      scopes_supported: ['agents:run'],
      bearer_methods_supported: ['header'],
    })
  })

  it('keeps 403 for an authenticated caller the policy refuses', async () => {
    const refusing = { ...PROTECTED, policy: () => false }

    const response = await serve('POST', MCP_URL, refusing, INITIALIZE, { id: 'user-1' })

    expect(response?.status).toBe(403)
    expect(response?.headers.get('www-authenticate')).toBeNull()
  })

  it('keeps 403 without a challenge for an agent that declares no mcpOAuth', async () => {
    const { mcpOAuth: _omitted, ...plain } = PROTECTED

    const response = await serve('POST', MCP_URL, plain, INITIALIZE)

    expect(response?.status).toBe(403)
    expect(response?.headers.get('www-authenticate')).toBeNull()
  })

  it('does not serve resource metadata for an agent that declares no mcpOAuth', async () => {
    const { mcpOAuth: _omitted, ...plain } = PROTECTED

    expect(await serve('GET', METADATA_URL, plain)).toBeNull()
  })

  it('refuses an mcpOAuth declaration without an authorization server', async () => {
    const broken = { ...PROTECTED, mcpOAuth: { authorizationServers: [] } }

    const response = await serve('GET', METADATA_URL, broken)

    expect(response?.status).toBe(500)
    expect(JSON.stringify(await response?.json())).toContain('authorizationServers')
  })

  it('challenges a caller whose token the app rejected', async () => {
    const deps = {
      ...depsFor(PROTECTED),
      resolveSubject: () =>
        Promise.reject(
          Object.assign(new Error('the bearer token expired'), {
            code: 'AUTH_REQUIRED',
            status: 401,
          }),
        ),
    }
    const route = await matchAgentAuxRoute('POST', new URL(MCP_URL).pathname, deps)
    if (route === null) throw new Error('the mcp route did not match')

    const response = await serveMatchedAuxRoute(
      route,
      new Request(MCP_URL, { method: 'POST', ...INITIALIZE }),
      deps,
    )

    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toBe(
      `Bearer resource_metadata="${METADATA_URL}", scope="agents:run"`,
    )
  })

  it('answers 401 for a rejected token on an agent that declares no mcpOAuth', async () => {
    const { mcpOAuth: _omitted, ...plain } = PROTECTED
    const deps = {
      ...depsFor(plain),
      resolveSubject: () =>
        Promise.reject(
          Object.assign(new Error('the bearer token expired'), {
            code: 'AUTH_REQUIRED',
            status: 401,
          }),
        ),
    }
    const route = await matchAgentAuxRoute('POST', new URL(MCP_URL).pathname, deps)
    if (route === null) throw new Error('the mcp route did not match')

    const response = await serveMatchedAuxRoute(
      route,
      new Request(MCP_URL, { method: 'POST', ...INITIALIZE }),
      deps,
    )

    expect(response.status).toBe(401)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe(
      'AUTH_REQUIRED',
    )
  })
})
