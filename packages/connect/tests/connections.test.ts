import { describe, expect, it } from 'vitest'

import {
  type ConnectHandlerOptions,
  ConnectionProviderError,
  ConnectionRequiredError,
  type ConnectionStore,
  createConnectHandler,
  createInMemoryConnectionStore,
  defineConnections,
  oauthProvider,
} from '../src/index.js'
import { oauthStub } from './provider-stub.js'

const secret = 's'.repeat(32)
const app = 'https://app.example'

function setup(options: { expiresIn?: number; store?: ConnectionStore } = {}) {
  const stub = oauthStub(options)
  const { store = createInMemoryConnectionStore() } = options
  const mail = oauthProvider({
    authorizationUrl: 'https://mail.example/authorize?tenant=1',
    tokenUrl: 'https://mail.example/token',
    clientId: 'client',
    clientSecret: 'client-secret',
    scopes: ['mail.read', 'mail.send'],
    mcpUrl: 'https://mcp.mail.example/mcp',
    resource: 'https://mcp.mail.example/mcp',
    fetch: stub.fetch,
  })
  const connections = defineConnections({ providers: { mail }, store, secret })
  const visitor = (handlerOptions: Partial<ConnectHandlerOptions> = {}) => {
    const handle = createConnectHandler(connections, {
      userId: (request) => request.headers.get('x-user'),
      ...handlerOptions,
    })
    return async (path: string, user?: string) => {
      const headers: Record<string, string> = user === undefined ? {} : { 'x-user': user }
      const response = await handle(new Request(new URL(path, app), { headers }))
      return { status: response.status, location: response.headers.get('location') ?? '' }
    }
  }
  const visit = visitor()
  const connect = async (user: string) => {
    const { location } = await visit('/connect/mail/start?returnTo=/settings', user)
    return await visit(stub.consent(location, user), user)
  }
  const token = async (userId: string) =>
    (await connections.connectionTools({ userId })).mail?.headers.Authorization
  return { stub, store, connections, visitor, visit, connect, token, mail }
}

describe('connecting an account', () => {
  it('sends the user to the consent page and back to where they were', async () => {
    const { visit, connect, connections, stub } = setup()
    const { status, location } = await visit('/connect/mail/start', 'ana')

    expect(status).toBe(302)
    expect(Object.fromEntries(new URL(location).searchParams)).toMatchObject({
      tenant: '1',
      response_type: 'code',
      client_id: 'client',
      redirect_uri: `${app}/connect/mail/callback`,
      scope: 'mail.read mail.send',
      resource: 'https://mcp.mail.example/mcp',
      code_challenge_method: 'S256',
    })
    expect(await connect('ana')).toEqual({
      status: 302,
      location: `${app}/settings?connected=mail`,
    })
    expect(stub.requests.at(-1)?.get('resource')).toBe('https://mcp.mail.example/mcp')
    expect(await connections.list('ana')).toMatchObject([{ provider: 'mail', connected: true }])
    expect(await connections.list('bia')).toEqual([{ provider: 'mail', connected: false }])
  })

  it('gives the tools of a connected account, and names the provider of one that is not', async () => {
    const { connect, connections } = setup()
    await connect('ana')

    expect(await connections.connectionTools({ userId: 'ana' })).toEqual({
      mail: {
        type: 'http',
        url: 'https://mcp.mail.example/mcp',
        headers: { Authorization: 'Bearer access-ana-1' },
      },
    })
    const refused = connections.connectionTools({ userId: 'bia' })
    await expect(refused).rejects.toBeInstanceOf(ConnectionRequiredError)
    await expect(refused).rejects.toMatchObject({ provider: 'mail', reason: 'missing' })
    expect(await connections.connectionTools({ userId: 'bia', providers: [] })).toEqual({})
  })

  it("does not connect another person's account to whoever opens the link", async () => {
    const { visit, stub, connections } = setup()
    const { location } = await visit('/connect/mail/start', 'mallory')
    const link = stub.consent(location, 'mallory')

    expect((await visit(link, 'ana')).status).toBe(400)
    expect((await visit(link, 'mallory')).status).toBe(400)
    expect(await connections.list('ana')).toEqual([{ provider: 'mail', connected: false }])
  })

  it('takes a link back once, and only with a state it gave', async () => {
    const { visit, stub } = setup()
    const { location } = await visit('/connect/mail/start', 'ana')
    const link = stub.consent(location, 'ana')

    expect((await visit(link, 'ana')).status).toBe(302)
    expect((await visit(link, 'ana')).status).toBe(400)
    expect((await visit('/connect/mail/callback?code=code-ana&state=x', 'ana')).status).toBe(400)
    expect((await visit('/connect/mail/callback?code=code-ana', 'ana')).status).toBe(400)
  })

  it('takes the user back from the provider when the session cookie is SameSite=Strict', async () => {
    const { connections, stub, visit } = setup()
    // A browser leaves a strict cookie out of a visit that another site started.
    const handle = createConnectHandler(connections, {
      userId: (request) => (request.headers.get('sec-fetch-site') === 'same-origin' ? 'ana' : null),
    })
    const from = async (site: string, link: string) =>
      await handle(new Request(link, { headers: { 'sec-fetch-site': site } }))
    const { location } = await visit('/connect/mail/start', 'ana')
    const link = `${stub.consent(location, 'ana')}&note=%22%3Cb%3E`

    const page = await from('cross-site', link)
    expect(page.status).toBe(200)
    expect(page.headers.get('content-type')).toContain('text/html')
    const next = /url=([^"]+)"/.exec(await page.text())?.[1]?.replaceAll('&amp;', '&') ?? ''
    expect(new URL(next, link).href).toBe(link)

    expect((await from('same-origin', link)).headers.get('location')).toBe(`${app}/?connected=mail`)
    expect((await from('none', link)).status).toBe(401)
  })

  it('returns to this app and to nowhere else', async () => {
    const { visit, stub } = setup()
    for (const target of [
      'https://evil.example',
      '//evil.example',
      '/\\evil.example',
      '/.//evil.example',
    ]) {
      const path = `/connect/mail/start?returnTo=${encodeURIComponent(target)}`
      const { location } = await visit(path, 'ana')
      const back = await visit(stub.consent(location, 'ana'), 'ana')
      expect(new URL(back.location, app).origin).toBe(app)
      expect(back.location.startsWith(`${app}/`)).toBe(true)
    }
  })

  it('tells the user and the app when consent is refused or the provider is down', async () => {
    const { visit, visitor, stub, connections } = setup()
    const errors: ConnectionProviderError[] = []
    const told = visitor({ onError: (error) => errors.push(error) })
    const first = await visit('/connect/mail/start', 'ana')
    const state = new URL(first.location).searchParams.get('state') ?? ''
    const refused = await told(`/connect/mail/callback?error=access_denied&state=${state}`, 'ana')
    expect(refused.location).toBe(`${app}/?connect_error=access_denied`)

    const second = await visit('/connect/mail/start', 'ana')
    stub.state.down = true
    const failed = await told(stub.consent(second.location, 'ana'), 'ana')
    expect(failed.location).toBe(`${app}/?connect_error=http_502`)
    expect(errors.map(({ code }) => code)).toEqual(['access_denied', 'http_502'])
    expect(await connections.list('ana')).toEqual([{ provider: 'mail', connected: false }])
  })

  it('answers 401 to nobody and 404 to a provider it does not have', async () => {
    const { visit, visitor } = setup()

    expect((await visit('/connect/mail/start')).status).toBe(401)
    expect((await visit('/connect/constructor/start', 'ana')).status).toBe(404)
    expect((await visit('/connect/mail', 'ana')).status).toBe(404)
    const proxied = await visitor({ origin: 'https://public.example/' })(
      '/connect/mail/start',
      'ana',
    )
    expect(new URL(proxied.location).searchParams.get('redirect_uri')).toBe(
      'https://public.example/connect/mail/callback',
    )
  })
})

describe('keeping an account connected', () => {
  it('refreshes a token about to end once, however many runs ask for it', async () => {
    const { connect, token, stub } = setup({ expiresIn: 301 })
    await connect('ana')
    // Five minutes before the end is when a token is refreshed, and this one is now a second past that.
    await new Promise((resolve) => setTimeout(resolve, 1100))

    const tokens = await Promise.all(Array.from({ length: 8 }, () => token('ana')))
    expect(new Set(tokens)).toEqual(new Set(['Bearer access-ana-2']))
    expect(stub.state.issued).toBe(2)
  })

  it('asks the user to connect again when the provider ends the grant', async () => {
    const { connect, token, connections, stub } = setup({ expiresIn: 60 })
    await connect('ana')
    stub.refreshTokens.clear()

    await expect(token('ana')).rejects.toMatchObject({ provider: 'mail', reason: 'expired' })
    expect(await connections.list('ana')).toEqual([{ provider: 'mail', connected: false }])
  })

  it('keeps the connection when the provider is down', async () => {
    const { connect, token, stub } = setup({ expiresIn: 60 })
    await connect('ana')
    stub.state.down = true
    await expect(token('ana')).rejects.toBeInstanceOf(ConnectionProviderError)

    stub.state.down = false
    expect(await token('ana')).toBe('Bearer access-ana-2')
  })

  it('does not bring back an account disconnected during a refresh', async () => {
    const { connect, token, connections } = setup({ expiresIn: 60 })
    await connect('ana')
    const refreshing = token('ana')
    await new Promise((resolve) => setTimeout(resolve, 2))
    await connections.disconnect('ana', 'mail')
    await refreshing

    expect(await connections.list('ana')).toEqual([{ provider: 'mail', connected: false }])
  })

  it('keeps the tokens encrypted, and bound to their user', async () => {
    const { connect, store, connections, mail } = setup()
    await connect('ana')
    const row = await store.getConnection('ana', 'mail')
    expect(JSON.stringify(row)).not.toContain('access-ana')

    await store.saveConnection({ ...row!, userId: 'bia' })
    await expect(connections.connectionTools({ userId: 'bia' })).rejects.toMatchObject({
      reason: 'unreadable',
    })
    const other = defineConnections({ providers: { mail }, store, secret: 'o'.repeat(32) })
    await expect(other.connectionTools({ userId: 'ana' })).rejects.toMatchObject({
      reason: 'unreadable',
    })
  })

  it('refuses addresses without TLS, short secrets and names that are not a path', () => {
    const { store, mail } = setup()
    const options = { clientId: 'c', mcpUrl: 'https://a.example', tokenUrl: 'http://a.example' }
    const authorizationUrl = 'https://a.example'
    expect(() => oauthProvider({ ...options, authorizationUrl })).toThrow('tokenUrl')
    expect(() => defineConnections({ providers: { mail }, store, secret: 'short' })).toThrow('32')
    expect(() => defineConnections({ providers: { 'a/b': mail }, store, secret })).toThrow('a/b')
  })
})
