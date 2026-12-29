import { describe, expect, it } from 'vitest'

import {
  createConnectHandler,
  createInMemoryConnectionStore,
  defineConnections,
  mcpProvider,
  type McpProviderOptions,
} from '../src/index.js'
import { oauthStub } from './provider-stub.js'

const app = 'https://app.example'
const url = 'https://mcp.notes.example/mcp'

interface Published {
  resource?: Record<string, unknown>
  server?: Record<string, unknown>
  challenge?: string
}

/** An MCP server and its authorization server, which publish where to sign in as the MCP specification asks. */
function notes(published: Published = {}, options: Partial<McpProviderOptions> = {}) {
  const tokens = oauthStub({ expiresIn: 60 })
  const registrations: Record<string, unknown>[] = []
  const asked: string[] = []
  const documents: Record<string, unknown> = {
    'https://mcp.notes.example/where-to-sign-in': {
      resource: url,
      authorization_servers: ['https://login.notes.example/tenant'],
      scopes_supported: ['notes'],
      ...published.resource,
    },
    'https://login.notes.example/.well-known/oauth-authorization-server/tenant': {
      issuer: 'https://login.notes.example/tenant',
      authorization_endpoint: 'https://login.notes.example/authorize',
      token_endpoint: 'https://login.notes.example/token',
      registration_endpoint: 'https://login.notes.example/register',
      token_endpoint_auth_methods_supported: ['client_secret_post'],
      code_challenge_methods_supported: ['S256'],
      ...published.server,
    },
  }
  const challenge =
    published.challenge ??
    'Bearer realm="OAuth", resource_metadata="https://mcp.notes.example/where-to-sign-in"'
  const fetcher = (async (address: string, init: RequestInit = {}) => {
    asked.push(address)
    if (address === url) {
      return new Response('', { status: 401, headers: { 'www-authenticate': challenge } })
    }
    if (address === 'https://login.notes.example/register') {
      registrations.push(JSON.parse(String(init.body)) as Record<string, unknown>)
      return Response.json({ client_id: 'client', client_secret: 'client-secret' }, { status: 201 })
    }
    if (address === 'https://login.notes.example/token') return tokens.fetch(address, init)
    const document = documents[address]
    return document ? Response.json(document) : new Response('', { status: 404 })
  }) as typeof fetch
  const provider = mcpProvider({ url, clientName: 'Notes bot', fetch: fetcher, ...options })
  const connections = defineConnections({
    providers: { notes: provider },
    store: createInMemoryConnectionStore(),
    secret: 's'.repeat(32),
  })
  const handle = createConnectHandler(connections, { userId: () => 'ana' })
  const visit = async (path: string) =>
    (await handle(new Request(new URL(path, app)))).headers.get('location') ?? ''
  return { connections, visit, tokens, registrations, asked }
}

describe('an MCP server that says where to sign in', () => {
  it('registers the app, asks for consent and gives the tools', async () => {
    const { connections, visit, tokens, registrations } = notes()

    const page = await visit('/connect/notes/start')
    expect(page.startsWith('https://login.notes.example/authorize?')).toBe(true)
    expect(Object.fromEntries(new URL(page).searchParams)).toMatchObject({
      client_id: 'client',
      scope: 'notes',
      resource: url,
      code_challenge_method: 'S256',
    })
    expect(registrations).toMatchObject([
      { client_name: 'Notes bot', redirect_uris: [`${app}/connect/notes/callback`] },
    ])
    expect(await visit(tokens.consent(page, 'ana'))).toBe(`${app}/?connected=notes`)
    // The stub's access ends in a minute, so this is already a refreshed one.
    expect(await connections.connectionTools({ userId: 'ana' })).toEqual({
      notes: { type: 'http', url, headers: { Authorization: 'Bearer access-ana-2' } },
    })
    // And the refreshed one can be refreshed again.
    expect((await connections.connectionTools({ userId: 'ana' })).notes?.headers).toEqual({
      Authorization: 'Bearer access-ana-3',
    })
  })

  it('uses the client it is given, and the scopes it is told', async () => {
    const client = { id: 'mine', secret: 'client-secret' }
    const { visit, registrations } = notes(
      { server: { registration_endpoint: undefined } },
      { client, scopes: ['read'], authorizationParams: { access_type: 'offline' } },
    )

    const page = new URL(await visit('/connect/notes/start')).searchParams
    expect(page.get('client_id')).toBe('mine')
    expect(page.get('scope')).toBe('read')
    expect(page.get('access_type')).toBe('offline')
    expect(registrations).toEqual([])
  })

  it('prefers the scopes the server asks for in its refusal', async () => {
    const challenge =
      'Bearer resource_metadata="https://mcp.notes.example/where-to-sign-in", scope="a b"'
    const page = await notes({ challenge }).visit('/connect/notes/start')
    expect(new URL(page).searchParams.get('scope')).toBe('a b')
  })

  it.each<[string, Published, string]>([
    ['takes no new apps', { server: { registration_endpoint: undefined } }, 'client_required'],
    ['has no sign-in to offer', { challenge: 'Bearer' }, 'no_sign_in'],
    ['speaks for another server', { resource: { resource: 'https://bank.example' } }, 'no_sign_in'],
    ['is not the issuer named', { server: { issuer: 'https://other.example' } }, 'no_sign_in'],
    ['cannot protect the code', { server: { code_challenge_methods_supported: [] } }, 'no_pkce'],
    [
      'sends the token to an open address',
      { server: { token_endpoint: 'http://login.notes.example/token' } },
      'unsafe_address',
    ],
    [
      'points at this computer',
      { server: { registration_endpoint: 'http://localhost:9000/register' } },
      'unsafe_address',
    ],
  ])('goes back with a reason when the server %s', async (_what, published, code) => {
    expect(await notes(published).visit('/connect/notes/start')).toBe(
      `${app}/?connect_error=${code}`,
    )
  })

  it('refuses an answer that came from another authorization server', async () => {
    const { visit, tokens } = notes()
    const back = tokens.consent(await visit('/connect/notes/start'), 'ana')
    expect(await visit(`${back}&iss=https%3A%2F%2Fevil.example`)).toBe(
      `${app}/?connect_error=wrong_issuer`,
    )
  })
})
