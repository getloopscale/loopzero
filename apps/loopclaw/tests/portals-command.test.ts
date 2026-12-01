/**
 * OC-147: the owner opens a portal with `loopclaw portals` against a running control plane, and a
 * browser reaches a real dev server (HTTP and WebSocket) through it with the sign-in link only.
 */
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'

import { afterEach, describe, expect, it } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'

import { COMMAND_NAMES, runCli } from '../src/cli.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { serveHandler } from '../src/control-plane/http-dispatch.js'
import { type ControlPlaneHandle, listenControlPlane } from '../src/control-plane/listener.js'
import { type LoopClawPortals, openPortals, PORTAL_LAUNCH_PATH, portalsFirst, withPortalLaunch } from '../src/portals/portal-wiring.js'
import { harness } from './support/cli-harness.js'

const OWNER_TOKEN = 'owner-token-for-the-portals-command-tests-1'

let handle: ControlPlaneHandle | undefined
let portals: LoopClawPortals | undefined
let dev: Server | undefined

afterEach(async () => {
  await portals?.service.closeAll()
  await handle?.close()
  if (dev !== undefined) {
    dev.closeAllConnections()
    await new Promise((resolve) => dev!.close(resolve))
  }
  handle = undefined
  portals = undefined
  dev = undefined
})

/** A dev server answering its path over HTTP and echoing over WebSocket, on a free loopback port. */
async function startDev(): Promise<number> {
  dev = createServer((request, response) => response.end(`dev:${request.url ?? ''}:${request.headers.authorization ?? 'no-auth'}`))
  new WebSocketServer({ server: dev }).on('connection', (socket) => socket.on('message', (data) => socket.send(`echo:${String(data)}`)))
  dev.listen(0, '127.0.0.1')
  await once(dev, 'listening')
  return (dev.address() as { port: number }).port
}

async function start(devPort: number): Promise<void> {
  portals = openPortals({ LOOPCLAW_PORTALS: String(devPort) }, { host: '127.0.0.1', port: 0, token: OWNER_TOKEN }, () => undefined)
  const notFound = (): Promise<Response> => Promise.resolve(new Response(null, { status: 404 }))
  const webchat = (): Promise<Response> => Promise.resolve(new Response('webchat'))
  handle = await listenControlPlane({
    handler: serveHandler(notFound, withPortalLaunch(webchat, portals, undefined, OWNER_TOKEN), undefined, portalsFirst(OWNER_TOKEN, portals, undefined)),
    port: 0,
    host: '127.0.0.1',
    stderr: () => undefined,
  })
}

async function portalsCli(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  const h = harness()
  const env = { ...h.io.env, LOOPCLAW_CONTROL_TOKEN: OWNER_TOKEN, LOOPCLAW_PORT: String(handle!.address().port) }
  const code = await runCli(['portals', ...args], { ...h.io, env })
  return { code, out: h.stdout(), err: h.stderr() }
}

describe('loopclaw portals', () => {
  it('is a command', () => {
    expect(COMMAND_NAMES).toContain('portals')
  })

  it('opens a portal whose one-time link lets a browser reach the dev server over HTTP and WebSocket', async () => {
    const devPort = await startDev()
    await start(devPort)
    const opened = await portalsCli('open', String(devPort), '--title', 'Vite')
    expect(opened.code).toBe(0)
    const link = /^(http:\/\/\S+)$/m.exec(opened.out)?.[1]
    expect(link).toBeDefined()
    expect(await (await fetch(new URL(link!).origin)).text()).toContain('sign-in link')

    const signIn = await fetch(link!, { redirect: 'manual' })
    expect(signIn.status).toBe(303)
    const cookie = (signIn.headers.get('set-cookie') ?? '').split(';')[0]!
    const origin = new URL(link!).origin
    expect(await (await fetch(`${origin}/app`, { headers: { cookie } })).text()).toBe('dev:/app:no-auth')

    const socket = new WebSocket(`${origin.replace('http:', 'ws:')}/hmr`, { headers: { cookie } })
    await once(socket, 'open')
    socket.send('hi')
    const [reply] = (await once(socket, 'message')) as [Buffer]
    expect(String(reply)).toBe('echo:hi')
    socket.close()

    const listed = await portalsCli('list')
    expect(listed.out).toContain(`p${devPort}  Vite  ${origin}/  loopback-only`)
    expect((await portalsCli('close', `p${devPort}`)).out).toBe(`Closed p${devPort}\n`)
    expect((await portalsCli('list')).out).toBe('no portal is open\n')
  })

  it('refuses a port outside LOOPCLAW_PORTALS with exit 1 and the reason', async () => {
    const devPort = await startDev()
    await start(devPort)
    const refused = await portalsCli('open', String(devPort + 1))
    expect(refused.code).toBe(1)
    expect(refused.err).toContain(`port ${devPort + 1} is not allowed`)
  })

  it("accepts the control token on the portal and never forwards it to the dev server", async () => {
    const devPort = await startDev()
    await start(devPort)
    const opened = await portals!.service.open({ port: devPort })
    const response = await fetch(`http://127.0.0.1:${opened.listenPort}/x`, { headers: { authorization: `Bearer ${OWNER_TOKEN}` } })
    expect(await response.text()).toBe('dev:/x:no-auth')
  })

  it('sends a request holding the control token into the portal from the WebChat launch path, and refuses one without', async () => {
    const devPort = await startDev()
    await start(devPort)
    const opened = await portals!.service.open({ port: devPort })
    const base = `http://127.0.0.1:${handle!.address().port}${PORTAL_LAUNCH_PATH}/${opened.id}`
    expect((await fetch(base, { redirect: 'manual' })).status).toBe(401)
    const sent = await fetch(base, { redirect: 'manual', headers: { authorization: `Bearer ${OWNER_TOKEN}` } })
    expect(sent.status).toBe(303)
    expect(sent.headers.get('location')).toContain(`127.0.0.1:${opened.listenPort}/?loopzero_portal_ticket=`)
  })

  it('says portals are off when the instance has none', async () => {
    const notFound = (): Promise<Response> => Promise.resolve(new Response(null, { status: 404 }))
    handle = await listenControlPlane({ handler: serveHandler(notFound, undefined), port: 0, host: '127.0.0.1', stderr: () => undefined })
    const off = await portalsCli('list')
    expect(off.code).toBe(1)
    expect(off.err).toContain('set LOOPCLAW_PORTALS')
  })
})

describe('openPortals', () => {
  it('is off without LOOPCLAW_PORTALS', () => {
    expect(openPortals({}, { host: '127.0.0.1', port: 8787, token: OWNER_TOKEN }, () => undefined)).toBeUndefined()
  })

  it('refuses portals without a control token, naming the variable', () => {
    expect(() => openPortals({ LOOPCLAW_PORTALS: '5173' }, { host: '127.0.0.1', port: 8787, token: undefined }, () => undefined)).toThrow(
      expect.objectContaining({ variable: 'LOOPCLAW_CONTROL_TOKEN' }) as LoopClawConfigError,
    )
  })

  it('refuses a malformed allowlist, naming LOOPCLAW_PORTALS', () => {
    expect(() => openPortals({ LOOPCLAW_PORTALS: '80-20' }, { host: '127.0.0.1', port: 8787, token: OWNER_TOKEN }, () => undefined)).toThrow(
      expect.objectContaining({ variable: 'LOOPCLAW_PORTALS' }) as LoopClawConfigError,
    )
  })

  it('never lets a portal reach the control plane port, even when the allowlist names it', async () => {
    const opened = openPortals({ LOOPCLAW_PORTALS: '8787' }, { host: '127.0.0.1', port: 8787, token: OWNER_TOKEN }, () => undefined)
    await expect(opened!.service.open({ port: 8787 })).rejects.toMatchObject({ code: 'target_not_allowed' })
  })
})
