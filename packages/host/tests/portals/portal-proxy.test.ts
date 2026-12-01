/**
 * Portals over real sockets on loopback: a real dev server (HTTP and WebSocket), the portal's own
 * listener, and real clients. Nothing here is stubbed below the HTTP layer.
 */
import { once } from 'node:events'
import {
  createServer,
  type IncomingHttpHeaders,
  request as httpRequest,
  type Server,
} from 'node:http'
import { connect } from 'node:net'

import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'

import {
  createPortalService,
  createPortalTool,
  parsePortAllowlist,
  PORTAL_TICKET_PARAM,
  PortalError,
  type PortalService,
  portalAdminRoute,
  portalLaunchRoute,
} from '../../src/portals/index.js'

const TOKEN = 'owner-token-0123456789-abcdefghij-0123'

interface Seen {
  method: string | undefined
  url: string | undefined
  headers: IncomingHttpHeaders
  body: string
}

interface DevServer {
  readonly port: number
  readonly seen: Seen[]
  /** Resolve to let a held streaming response finish. */
  release: () => void
  close(): Promise<void>
}

/** A dev server: echoes requests, streams on `/stream`, sets a cookie on `/login`, redirects on `/go`, and echoes WebSocket messages. */
async function startDevServer(): Promise<DevServer> {
  const seen: Seen[] = []
  let release = (): void => undefined
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      seen.push({ method: request.method, url: request.url, headers: request.headers, body })
      if (request.url === '/stream') {
        response.writeHead(200, { 'content-type': 'text/plain' })
        response.write('first-chunk\n')
        release = () => response.end('last-chunk\n')
        return
      }
      if (request.url === '/login') {
        response.writeHead(200, { 'set-cookie': 'sid=abc123; Path=/; Domain=localhost; HttpOnly' })
        response.end('logged in')
        return
      }
      if (request.url === '/go') {
        response.writeHead(302, { location: `http://localhost:${port}/landed?x=1` })
        response.end()
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ path: request.url, body }))
    })
  })
  const sockets = new WebSocketServer({ server })
  sockets.on('connection', (socket, request) => {
    seen.push({ method: 'UPGRADE', url: request.url, headers: request.headers, body: '' })
    socket.on('message', (data) => socket.send(`echo:${String(data)}`))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as { port: number }).port
  return {
    port,
    seen,
    release: () => release(),
    close: () =>
      new Promise((resolve) => {
        for (const client of sockets.clients) client.terminate()
        sockets.close()
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

let dev: DevServer | undefined
let service: PortalService | undefined

afterEach(async () => {
  await service?.closeAll()
  await dev?.close()
  service = undefined
  dev = undefined
})

async function setup(extra: { reservedPorts?: number[] } = {}) {
  dev = await startDevServer()
  service = createPortalService({
    ports: parsePortAllowlist(String(dev.port)),
    bindHost: '127.0.0.1',
    reservedPorts: extra.reservedPorts ?? [],
    authorize: (headers) => headers.authorization === `Bearer ${TOKEN}`,
  })
  const opened = await service.open({ port: dev.port, title: 'Vite' })
  const origin = `http://127.0.0.1:${opened.listenPort}`
  return { dev, service, opened, origin }
}

/** Redeem the sign-in link and return the portal cookie (`name=value`). */
async function signIn(url: string): Promise<string> {
  const response = await fetch(url, { redirect: 'manual' })
  expect(response.status).toBe(303)
  const cookie = response.headers.get('set-cookie') ?? ''
  return cookie.split(';')[0]!
}

describe('portal access', () => {
  it('refuses a request with no credential with 401 and never reaches the dev server', async () => {
    const { dev, origin } = await setup()
    const response = await fetch(`${origin}/`)
    expect(response.status).toBe(401)
    expect(dev.seen).toHaveLength(0)
  })

  it('redeems a sign-in ticket once for an HttpOnly cookie and drops the ticket from the address', async () => {
    const { dev, opened } = await setup()
    const first = await fetch(opened.url, { redirect: 'manual' })
    expect(first.status).toBe(303)
    expect(first.headers.get('location')).toBe('/')
    const cookie = first.headers.get('set-cookie') ?? ''
    expect(cookie).toContain(`loopzero_portal_${opened.listenPort}=`)
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Lax')
    const again = await fetch(opened.url, { redirect: 'manual' })
    expect(again.status).toBe(401)
    expect(dev.seen).toHaveLength(0)
  })

  it('forwards with the cookie, to the dev server on loopback, without the ticket, the portal cookie or other cookies', async () => {
    const { dev, opened, origin } = await setup()
    const cookie = await signIn(opened.url)
    const response = await fetch(`${origin}/page?a=1&${PORTAL_TICKET_PARAM}=stale`, {
      headers: {
        cookie: `${cookie}; loopzero_browser_session=lzb1.x.y; other=1`,
        'x-forwarded-for': '6.6.6.6',
      },
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ path: '/page?a=1', body: '' })
    const seen = dev.seen[0]!
    expect(seen.headers.host).toBe(`localhost:${dev.port}`)
    expect(seen.headers.cookie).toBeUndefined()
    expect(seen.headers['x-forwarded-for']).not.toContain('6.6.6.6')
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  })

  it("accepts the app's bearer credential and removes it before forwarding", async () => {
    const { dev, origin } = await setup()
    const response = await fetch(`${origin}/x`, { headers: { authorization: `Bearer ${TOKEN}` } })
    expect(response.status).toBe(200)
    expect(dev.seen[0]!.headers.authorization).toBeUndefined()
    const wrong = await fetch(`${origin}/x`, { headers: { authorization: 'Bearer nope' } })
    expect(wrong.status).toBe(401)
  })

  it("namespaces the dev server's cookies and forwards only them back", async () => {
    const { dev, opened, origin } = await setup()
    const cookie = await signIn(opened.url)
    const login = await fetch(`${origin}/login`, { headers: { cookie } })
    const set = login.headers.get('set-cookie') ?? ''
    expect(set).toMatch(/^lzp_[0-9a-f]{16}_sid=abc123/)
    expect(set).not.toMatch(/domain=/i)
    const appCookie = set.split(';')[0]!
    await fetch(`${origin}/next`, { headers: { cookie: `${cookie}; ${appCookie}` } })
    expect(dev.seen[1]!.headers.cookie).toBe('sid=abc123')
  })

  it('rewrites a redirect to the dev server itself onto the portal', async () => {
    const { opened, origin } = await setup()
    const cookie = await signIn(opened.url)
    const response = await fetch(`${origin}/go`, { headers: { cookie }, redirect: 'manual' })
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe(`${origin}/landed?x=1`)
  })
})

describe('portal streaming', () => {
  it('streams a request body up and a response down before the dev server finishes', async () => {
    const { dev, opened, origin } = await setup()
    const cookie = await signIn(opened.url)
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('part-1,'))
        controller.enqueue(new TextEncoder().encode('part-2'))
        controller.close()
      },
    })
    const posted = await fetch(`${origin}/upload`, {
      method: 'POST',
      headers: { cookie },
      body,
      duplex: 'half',
    } as RequestInit)
    expect(await posted.json()).toEqual({ path: '/upload', body: 'part-1,part-2' })

    const streamed = await fetch(`${origin}/stream`, { headers: { cookie } })
    const reader = streamed.body!.getReader()
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toBe('first-chunk\n')
    dev.release()
    let rest = ''
    for (let next = await reader.read(); !next.done; next = await reader.read())
      rest += new TextDecoder().decode(next.value)
    expect(rest).toBe('last-chunk\n')
  })

  it('answers a waiting page with 502 while the dev server is down', async () => {
    const { dev, opened, origin } = await setup()
    const cookie = await signIn(opened.url)
    await dev.close()
    const response = await fetch(`${origin}/`, { headers: { cookie } })
    expect(response.status).toBe(502)
    expect(await response.text()).toContain('http-equiv="refresh"')
  })
})

describe('portal websocket', () => {
  it('carries a WebSocket to the dev server with the cookie and refuses one without it', async () => {
    const { dev, opened, origin } = await setup()
    const cookie = await signIn(opened.url)
    const wsUrl = `${origin.replace('http:', 'ws:')}/hmr?token=1`
    const socket = new WebSocket(wsUrl, { headers: { cookie } })
    await once(socket, 'open')
    socket.send('ping')
    const [reply] = (await once(socket, 'message')) as [Buffer]
    expect(String(reply)).toBe('echo:ping')
    expect(dev.seen.find((entry) => entry.method === 'UPGRADE')?.url).toBe('/hmr?token=1')
    expect(dev.seen.find((entry) => entry.method === 'UPGRADE')?.headers.cookie).toBeUndefined()
    socket.close()

    const refused = new WebSocket(wsUrl)
    const [, response] = (await once(refused, 'unexpected-response')) as [
      unknown,
      { statusCode: number },
    ]
    expect(response.statusCode).toBe(401)
  })

  it('ends an open WebSocket and stops answering once the portal closes', async () => {
    const { service, opened, origin } = await setup()
    const cookie = await signIn(opened.url)
    const socket = new WebSocket(`${origin.replace('http:', 'ws:')}/hmr`, { headers: { cookie } })
    await once(socket, 'open')
    const closed = once(socket, 'close')
    expect(await service.close(opened.id)).toBe(true)
    await closed
    await expect(fetch(`${origin}/`, { headers: { cookie } })).rejects.toThrow()
  })
})

describe('portal targets', () => {
  it('refuses a port outside the allowlist, a reserved port and an unknown target', async () => {
    const { service, dev } = await setup()
    await expect(service.open({ port: dev.port + 1 })).rejects.toMatchObject({
      code: 'target_not_allowed',
    })
    await expect(service.open({ target: 'web' })).rejects.toMatchObject({
      code: 'target_not_allowed',
    })
    await expect(service.open({ port: dev.port, path: '//evil.example' })).rejects.toMatchObject({
      code: 'invalid_input',
    })
    await expect(service.open({})).rejects.toBeInstanceOf(PortalError)
    const reserved = createPortalService({
      ports: parsePortAllowlist('1-65535'),
      reservedPorts: [8787],
    })
    await expect(reserved.open({ port: 8787 })).rejects.toMatchObject({
      code: 'target_not_allowed',
    })
  })

  it('refuses a portal to its own listener port', async () => {
    const { service, opened, dev } = await setup()
    const wide = createPortalService({
      ports: parsePortAllowlist(`${dev.port},${opened.listenPort}`),
    })
    const first = await wide.open({ port: dev.port })
    await expect(wide.open({ port: first.listenPort })).rejects.toMatchObject({
      code: 'target_not_allowed',
    })
    await wide.closeAll()
    expect(service.list()).toHaveLength(1)
  })

  it('never lets an absolute-form request line name another host', async () => {
    const { dev, opened } = await setup()
    const response = await new Promise<number>((resolve, reject) => {
      const outgoing = httpRequest({
        host: '127.0.0.1',
        port: opened.listenPort,
        path: 'http://other.invalid:9/secret?q=1',
        headers: { authorization: `Bearer ${TOKEN}`, host: 'other.invalid:9' },
      })
      outgoing.on('response', (incoming) => {
        incoming.resume()
        resolve(incoming.statusCode ?? 0)
      })
      outgoing.on('error', reject)
      outgoing.end()
    })
    expect(response).toBe(200)
    expect(dev.seen[0]!.url).toBe('/secret?q=1')
    expect(dev.seen[0]!.headers.host).toBe(`localhost:${dev.port}`)
  })

  it('does not serve CONNECT, so it is never an open proxy', async () => {
    const { dev, opened } = await setup()
    const socket = connect(opened.listenPort, '127.0.0.1')
    await once(socket, 'connect')
    socket.write(
      `CONNECT 127.0.0.1:${dev.port} HTTP/1.1\r\nHost: 127.0.0.1:${dev.port}\r\nAuthorization: Bearer ${TOKEN}\r\n\r\n`,
    )
    let answer = ''
    socket.on('data', (chunk: Buffer) => (answer += chunk.toString()))
    await once(socket, 'close')
    expect(answer).not.toContain(' 200 ')
    expect(dev.seen).toHaveLength(0)
  })
})

describe('portal routes and tool', () => {
  it('opens, lists and closes over the admin route only with the owner credential', async () => {
    dev = await startDevServer()
    service = createPortalService({ ports: parsePortAllowlist(String(dev.port)) })
    const admin = portalAdminRoute(service, {
      path: '/control/portals',
      authorize: (request) => request.headers.get('authorization') === `Bearer ${TOKEN}`,
    })
    const auth = { authorization: `Bearer ${TOKEN}` }
    expect((await admin(new Request('http://app/control/portals')))?.status).toBe(401)
    const opened = await admin(
      new Request('http://app/control/portals', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ port: dev.port }),
      }),
    )
    expect(opened?.status).toBe(201)
    const body = (await opened!.json()) as { id: string; url: string }
    expect(body.id).toBe(`p${dev.port}`)
    expect(body.url).toContain(PORTAL_TICKET_PARAM)
    const refused = await admin(
      new Request('http://app/control/portals', {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ port: 1 }),
      }),
    )
    expect(refused?.status).toBe(403)
    const listed = (await (await admin(
      new Request('http://app/control/portals', { headers: auth }),
    ))!.json()) as { portals: unknown[] }
    expect(JSON.stringify(listed)).not.toContain(PORTAL_TICKET_PARAM)
    expect(
      (
        await admin(
          new Request(`http://app/control/portals/${body.id}`, { method: 'DELETE', headers: auth }),
        )
      )?.status,
    ).toBe(204)
    expect(service.list()).toHaveLength(0)
    expect(await admin(new Request('http://app/other'))).toBeUndefined()
  })

  it('sends a signed-in browser into the portal with a fresh ticket on the host it used', async () => {
    const { service, opened } = await setup()
    const launch = portalLaunchRoute(service, {
      path: '/webchat/portals',
      authorize: (request) => request.headers.get('cookie') === 'session=ok',
    })
    expect(
      (await launch(new Request(`http://127.0.0.1:8787/webchat/portals/${opened.id}`)))?.status,
    ).toBe(401)
    const sent = await launch(
      new Request(`http://127.0.0.1:8787/webchat/portals/${opened.id}`, {
        headers: { cookie: 'session=ok' },
      }),
    )
    expect(sent?.status).toBe(303)
    const location = sent!.headers.get('location')!
    expect(
      location.startsWith(`http://127.0.0.1:${opened.listenPort}/?${PORTAL_TICKET_PARAM}=`),
    ).toBe(true)
    expect(await signIn(location)).toContain('loopzero_portal_')
    expect(
      (
        await launch(
          new Request('http://127.0.0.1:8787/webchat/portals/p1', {
            headers: { cookie: 'session=ok' },
          }),
        )
      )?.status,
    ).toBe(404)
  })

  it('answers the portal tool with JSON and refusals as ok: false with a code', async () => {
    dev = await startDevServer()
    service = createPortalService({ ports: parsePortAllowlist(String(dev.port)) })
    const tool = createPortalTool({ service })
    const run = async (input: Record<string, unknown>) =>
      JSON.parse(String(await tool.handler(input, undefined as never))) as Record<string, unknown>
    const opened = await run({ action: 'open', port: dev.port })
    expect(opened).toMatchObject({ ok: true, portal: { id: `p${dev.port}` } })
    expect(await run({ action: 'list' })).toMatchObject({
      ok: true,
      portals: [{ id: `p${dev.port}` }],
    })
    expect(await run({ action: 'open', port: 1 })).toMatchObject({
      ok: false,
      code: 'target_not_allowed',
    })
    expect(await run({ action: 'close', id: `p${dev.port}` })).toEqual({
      ok: true,
      closed: `p${dev.port}`,
    })
    expect(await run({ action: 'close', id: `p${dev.port}` })).toMatchObject({
      ok: false,
      code: 'unknown_portal',
    })
  })
})
