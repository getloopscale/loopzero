import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { type CdpSession, openCdpSession } from '../../src/browser/cdp-session.js'
import {
  type BlockedLiveConnection,
  type BrowserConnection,
  type BrowserGate,
  createSharedBrowser,
  type HeldBrowserRequest,
  mayChangeSomething,
  startBrowserGate,
} from '../../src/browser/index.js'

const hasChromium = (() => {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache/ms-playwright')
  return (
    existsSync(cache) && readdirSync(cache).some((d) => d.startsWith('chromium_headless_shell-'))
  )
})()

const asked = (method: string, path: string, resourceType = 'Document') =>
  mayChangeSomething({
    method,
    url: `https://shop.test${path}`,
    headers: {},
    hasBody: false,
    resourceType,
    targetId: '',
    pageUrl: '',
  })

describe('mayChangeSomething', () => {
  it.each([
    ['POST', '/search'],
    ['delete', '/items/3'],
    ['GET', '/items/3/delete'],
    ['GET', '/account?action=removeItem&id=3'],
    ['GET', '/%64elete/3'],
  ])('holds %s %s', (method, path) => {
    expect(asked(method, path)).toBe(true)
  })

  it.each([
    ['GET', '/items/3'],
    ['GET', '/deleted-scenes-of-the-year'],
    ['HEAD', '/items/3/delete'],
    ['GET', '/?q=100%'],
    ['GET', '/blog/post/3'],
  ])('lets %s %s go', (method, path) => {
    expect(asked(method, path)).toBe(false)
  })

  it('lets the files of a page go whatever they are called', () => {
    expect(asked('GET', '/js/send.js', 'Script')).toBe(false)
    expect(asked('GET', '/icons/delete.svg', 'Image')).toBe(false)
    expect(asked('GET', '/items/3/delete', 'Image')).toBe(true)
  })
})

describe.skipIf(!hasChromium)('startBrowserGate', () => {
  /** What reached the server and could have changed something there. */
  let arrived: string[]
  const server = createServer((request, response) => {
    const { method = '', url = '' } = request
    let body = ''
    request.on('data', (part: Buffer) => (body += part.toString()))
    request.on('end', () => {
      if (method !== 'GET' && method !== 'OPTIONS') arrived.push(`${method} ${url} ${body}`.trim())
      if (url.includes('delete')) arrived.push(`GET ${url}`)
      if (url === '/moved') {
        response.writeHead(307, { location: '/landed' }).end()
        return
      }
      const script = url.startsWith('/worker.js')
      response.writeHead(200, {
        'content-type': script ? 'text/javascript' : 'text/html',
        'access-control-allow-origin': '*',
      })
      const post = `fetch(self.location.origin + '/worker', { method: 'POST' })`
      const live = `new WebSocket(self.location.origin.replace('http', 'ws') + '/worker-live')`
      response.end(
        script ? `${post}.catch(() => {}); try { ${live} } catch {}` : '<h1>Shop</h1><a>x</a>',
      )
    })
  })
  server.on('upgrade', ({ url, headers }, socket) => {
    arrived.push(`LIVE ${String(url)}`)
    // eslint-disable-next-line sonarjs/hashing -- RFC 6455 fixes the hash of the handshake
    const accept = createHash('sha1')
      .update(`${String(headers['sec-websocket-key'])}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64')
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )
    socket.on('error', () => undefined)
  })

  const profile = mkdtempSync(join(tmpdir(), 'gate-'))
  const browser = createSharedBrowser(profile)
  let connection: BrowserConnection
  /** Another one for each test, so that no worker of the one before is still there. */
  let origin: string
  let port: number
  let tests = 0
  beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    port = (server.address() as AddressInfo).port
    connection = await browser.connect()
  }, 30_000)
  afterAll(async () => {
    await browser.close()
    server.closeAllConnections()
    server.close()
    rmSync(profile, { recursive: true, force: true })
  })

  let gate: BrowserGate
  let held: HeldBrowserRequest[]
  let blocked: BlockedLiveConnection[]
  let approved: boolean
  /** Another client of the same browser, as the agent is. */
  let agent: CdpSession
  const run = async (expression: string): Promise<unknown> => {
    const answer = (await agent.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    })) as { result: { value?: unknown }; exceptionDetails?: { exception?: unknown } }
    if (answer.exceptionDetails !== undefined) {
      throw new Error(JSON.stringify(answer.exceptionDetails))
    }
    return answer.result.value
  }
  const open = async (url: string): Promise<void> => {
    await agent.send('Page.navigate', { url })
    await vi.waitFor(async () => {
      expect(await run('document.readyState + location.href')).toBe(`complete${url}`)
    })
  }
  beforeEach(async () => {
    origin = `http://shop${String(tests++)}.localhost:${String(port)}`
    arrived = []
    held = []
    blocked = []
    approved = false
    gate = await startBrowserGate(connection, {
      onRequest: (request) => held.push(request),
      onLiveBlocked: (one) => blocked.push(one),
    })
    agent = await openCdpSession(connection)
    await open(`${origin}/`)
  })
  afterEach(async () => {
    agent.close()
    await gate.close()
    expect(arrived.filter((one) => one.includes('/buy') && !approved)).toEqual([])
  })

  const POST = `{ method: 'POST', body: 'x' }`
  it.each([
    [
      'a form',
      `document.body.innerHTML = '<form method=post action=/buy><input name=n value=1>'; document.forms[0].submit()`,
    ],
    [
      'a form in a new tab',
      `document.body.innerHTML = '<form method=post action=/buy target=_blank>'; document.forms[0].submit()`,
    ],
    ['fetch', `void fetch('/buy', ${POST}).catch(() => {})`],
    [
      'a request that outlives the page',
      `void fetch('/buy', { ...${POST}, keepalive: true }).catch(() => {})`,
    ],
    ['XMLHttpRequest', `{ const x = new XMLHttpRequest(); x.open('PUT', '/buy'); x.send('x') }`],
    ['a beacon', `navigator.sendBeacon('/buy', 'x')`],
    [
      'a ping',
      `document.body.innerHTML = '<a href="#x" ping="/buy">x</a>'; document.querySelector('a').click()`,
    ],
    [
      'a frame',
      `{ const f = document.createElement('iframe'); document.body.append(f); void f.contentWindow.fetch('/buy', ${POST}).catch(() => {}) }`,
    ],
    [
      'a frame of its own making',
      `{ const f = document.createElement('iframe'); f.srcdoc = '<script>fetch("' + location.origin + '/buy", { method: "POST", mode: "no-cors" })</script>'; document.body.append(f) }`,
    ],
    [
      'a new tab',
      `{ const w = open('about:blank'); void w.fetch(location.origin + '/buy', ${POST}).catch(() => {}) }`,
    ],
    ['a worker', `new Worker('/worker.js')`],
    ['a shared worker', `new SharedWorker('/worker.js?' + Math.random())`],
    [
      'a worker made of text',
      `new Worker(URL.createObjectURL(new Blob(['fetch("' + location.origin + '/buy", { method: "POST", mode: "no-cors" })'])))`,
    ],
    [
      'a service worker',
      `navigator.serviceWorker.register('/worker.js?' + Math.random()).then(() => 1)`,
    ],
    ['a link that deletes', `void fetch('/items/3/delete').catch(() => {})`],
  ])('holds what a page sends with %s', async (way, script) => {
    await run(script)
    await vi.waitFor(() => {
      expect(held.length).toBeGreaterThan(0)
    }, 5000)
    if (way === 'fetch') expect(held[0]?.pageUrl).toBe(`${origin}/`)
    await new Promise((later) => setTimeout(later, 300))
    expect(arrived).toEqual([])
    await Promise.all(held.map((one) => one.drop()))
    await new Promise((later) => setTimeout(later, 100))
    expect(arrived).toEqual([])
  })

  it('holds what a page made of text sends', async () => {
    const page = `<form method=post action="${origin}/buy"></form><script>document.forms[0].submit()</script>`
    await agent.send('Page.navigate', { url: `data:text/html,${encodeURIComponent(page)}` })
    await vi.waitFor(() => {
      expect(held).toMatchObject([{ method: 'POST', url: `${origin}/buy` }])
    })
    expect(arrived).toEqual([])
  })

  it.each([
    ['a page', `new WebSocket(ADDRESS)`],
    ['the constructor behind the constructor', `new WebSocket.prototype.constructor(ADDRESS)`],
    ['a class of its own', `new (class extends WebSocket {})(ADDRESS)`],
    [
      'a new frame',
      `{ const f = document.createElement('iframe'); document.body.append(f); new f.contentWindow.WebSocket(ADDRESS) }`,
    ],
    ['a new tab', `new (open('about:blank').WebSocket)(ADDRESS)`],
    ['a tab of a tab', `new (open('about:blank').open('about:blank').WebSocket)(ADDRESS)`],
    [
      'a tab the document opens',
      `new (document.open('about:blank', '_blank', '').WebSocket)(ADDRESS)`,
    ],
    [
      'a form that names a tab',
      `{ document.body.innerHTML = '<a target=named href=about:blank>x</a>'; document.querySelector('a').click(); new (open('', 'named').WebSocket)(ADDRESS) }`,
    ],
    [
      'a worker',
      `new Worker(URL.createObjectURL(new Blob(['new WebSocket(' + JSON.stringify(ADDRESS) + ')'])))`,
    ],
    [
      'an address that changes its mind',
      `{ let n = 0; new WebSocket({ toString: () => n++ ? ADDRESS : 'wss://example.com' }) }`,
    ],
  ])('refuses a live connection from %s', async (way, script) => {
    const address = `${origin.replace('http', 'ws')}/live`
    await run(script.replaceAll('ADDRESS', JSON.stringify(address)))
    await vi.waitFor(() => {
      expect(blocked.length).toBeGreaterThan(0)
    }, 5000)
    await new Promise((later) => setTimeout(later, 300))
    expect(arrived).toEqual([])
  })

  it('allows a live connection to a host on the list, from the next page', async () => {
    await gate.setLiveHosts([new URL(origin).host])
    await open(`${origin}/again`)
    await run(`new WebSocket(location.origin.replace('http', 'ws') + '/live')`)
    await vi.waitFor(() => {
      expect(arrived).toEqual(['LIVE /live'])
    })
  })

  it('sends what was let go once, and says how the server answered', async () => {
    const answer = run(`fetch('/buy', ${POST}).then((r) => r.status)`)
    await vi.waitFor(() => {
      expect(held).toHaveLength(1)
    })
    expect(held[0]).toMatchObject({ method: 'POST', url: `${origin}/buy`, body: 'x' })

    approved = true
    const [first, second] = await Promise.all([held[0]?.send(), held[0]?.send()])
    await held[0]?.drop()

    expect([first, second]).toEqual([
      { sent: true, status: 200 },
      { sent: true, status: 200 },
    ])
    expect(await answer).toBe(200)
    expect(arrived).toEqual(['POST /buy x'])
  })

  it('lets a redirect inside an approved request go with it', async () => {
    void run(`fetch('/moved', ${POST}).then((r) => r.status)`)
    await vi.waitFor(() => {
      expect(held).toHaveLength(1)
    })
    await held[0]?.send()
    await vi.waitFor(() => {
      expect(arrived).toEqual(['POST /moved x', 'POST /landed x'])
    })
    expect(held).toHaveLength(1)
  })

  it('says that nothing was sent when the page gave up', async () => {
    await run(
      `{ const stop = new AbortController(); void fetch('/buy', { ...${POST}, signal: stop.signal }).catch(() => {}); globalThis.stop = stop }`,
    )
    await vi.waitFor(() => {
      expect(held).toHaveLength(1)
    })
    await run('stop.abort()')
    expect(await held[0]?.send()).toEqual({ sent: false })
    expect(arrived).toEqual([])
  })

  it('keeps the page of a refused form on screen', async () => {
    await run(
      `document.body.innerHTML = '<form method=post action=/buy><b>Cart</b>'; document.forms[0].submit()`,
    )
    await vi.waitFor(() => {
      expect(held).toHaveLength(1)
    })
    await held[0]?.drop()
    expect(await run('document.body.innerText')).toContain('Cart')
  })
})
