/**
 * Remote access through `startLoopClaw` (OC-127): a viewer joined over the tunnel watches the
 * shared turns and is refused every write at the server, and a member connected when the owner
 * rebinds follows the move with no notice handed over. The real SDK runs the turns against the
 * loopback model stub; the tunnel is the in-process network that implements loopzero-remote's
 * published `RemoteTransport`. The browser case drives a real headless Chrome over the DevTools
 * protocol; it runs where one is installed, and always with LOOPCLAW_LIVE=1 (a missing one then fails).
 */
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { initRemoteState } from 'loopzero-remote'
import { joinRemote, openRemoteBrowserProxy, openRemoteForward, type PendingJoin, type RemoteForward, type RemoteTarget, readRemoteTarget } from 'loopzero-remote/join'
import { Agent } from 'loopzero-sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'

import type { TurnAgent } from '../src/agent-port.js'
import { type RunningLoopClaw, startLoopClaw } from '../src/composition.js'
import { type ControlPlaneHandle, listenControlPlane } from '../src/control-plane/listener.js'
import { remoteStateDir } from '../src/remote/remote-settings.js'
import { findChrome, launchCdpPage } from './support/cdp-browser.js'
import { createMemoryRemoteNetwork, type MemoryRemoteNetwork } from './support/memory-remote-network.js'
import { startModelStub, type ModelStub } from './session-model-stub.js'

const TOKEN = 'remote-viewer-owner-token-0123456789abcdef'
// Assembled at run time so no key-shaped literal sits in the source; the stub accepts any key.
const STUB_KEY = ['sk', 'stub', 'remote', 'viewer'].join('-')
const ANSWER = 'the shared answer is forty-two'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.unstubAllEnvs()
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

interface Instance {
  readonly app: RunningLoopClaw
  readonly base: string
  readonly kit: string
  readonly stub: ModelStub
  readonly network: MemoryRemoteNetwork
  readonly stderr: string[]
}

/** The app with remote access on, over the in-process network, its turns answered by the stub. */
async function startInstance(): Promise<Instance> {
  const root = tempDir('loopclaw-remote-viewer-')
  const state = join(root, 'state')
  const workspace = join(root, 'workspace')
  mkdirSync(state)
  mkdirSync(workspace)
  const { kit } = initRemoteState(remoteStateDir(state), Date.now())
  const stub = await startModelStub({ reply: () => ANSWER })
  cleanups.push(() => stub.close())
  const network = createMemoryRemoteNetwork()
  vi.stubEnv('HOME', state)
  const stderr: string[] = []
  let handle: ControlPlaneHandle | undefined
  const app = await startLoopClaw({
    cwd: workspace,
    env: {
      LOOPCLAW_MODEL: 'openrouter/stub',
      OPENROUTER_API_KEY: STUB_KEY,
      LOOPCLAW_PORT: '0',
      LOOPCLAW_CONTROL_TOKEN: TOKEN,
      LOOPCLAW_OWNERS: 'telegram:owner',
      LOOPCLAW_DM_POLICY: 'allowlist',
      LOOPCLAW_WORKSPACE: workspace,
      LOOPCLAW_STATE_DIR: state,
      LOOPCLAW_MEMORY: 'off',
      LOOPCLAW_MDNS: 'off',
      LOOPCLAW_REMOTE: 'on',
      LOOPCLAW_REMOTE_RELAY: 'https://relay.test',
    },
    agentFactory: () =>
      Agent.create({ apiKey: STUB_KEY, model: { id: 'openai/stub', url: stub.url }, local: { cwd: workspace, sessionDir: join(workspace, '.sessions') } }) as unknown as TurnAgent,
    remoteTransport: network.transport,
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [],
    stdout: () => undefined,
    stderr: (line) => void stderr.push(line),
    listen: async (options) => {
      handle = await listenControlPlane(options)
      return handle
    },
  })
  cleanups.push(async () => {
    await app.close()
  })
  if (handle === undefined) throw new Error('the control plane did not listen')
  const { port } = handle.address()
  return { app, base: `http://127.0.0.1:${String(port)}`, kit, stub, network, stderr }
}

async function owner(instance: Instance, method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${instance.base}${path}`, {
    method,
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

/** Invite, join over the tunnel and approve a member of `role`; returns its device dir and target. */
async function admit(instance: Instance, role: string): Promise<{ readonly dir: string; readonly target: RemoteTarget }> {
  const invite = (await (await owner(instance, 'POST', '/control/remote/invites', { kind: 'member', role, label: role })).json()) as { link: string }
  const dir = tempDir('loopclaw-remote-device-')
  let report: (pending: PendingJoin) => void = () => undefined
  const pending = new Promise<PendingJoin>((resolve) => (report = resolve))
  const joined = joinRemote({ link: invite.link, dir, transport: instance.network.transport, label: role, onPending: report })
  const { request_id, code } = await pending
  expect((await owner(instance, 'POST', '/control/remote/approve', { request_id, code })).status).toBe(200)
  return { dir, target: await joined }
}

async function forwardFor(instance: Instance, dir: string, onMoved?: (target: RemoteTarget) => void): Promise<RemoteForward> {
  const forward = await openRemoteForward({ dir, transport: instance.network.transport, ...(onMoved === undefined ? {} : { onMoved }) })
  cleanups.push(() => forward.close())
  return forward
}

/** A `/control` socket with `token`, and every frame it receives. */
async function controlSocket(url: string, token: string): Promise<{ readonly socket: WebSocket; readonly frames: Record<string, unknown>[] }> {
  const socket = new WebSocket(`${url.replace(/^http/, 'ws')}/control`, { headers: { authorization: `Bearer ${token}` } })
  const frames: Record<string, unknown>[] = []
  socket.on('message', (data) => frames.push(JSON.parse(String(data)) as Record<string, unknown>))
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve())
    socket.once('error', reject)
  })
  cleanups.push(() => socket.close())
  return { socket, frames }
}

/** Read a server-sent stream until `done` says the text so far is enough. */
async function readStream(response: Response, done: (text: string) => boolean): Promise<string> {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader()
  let text = ''
  const until = Date.now() + 20_000
  while (!done(text)) {
    if (Date.now() > until) throw new Error(`the watch stream did not deliver in time:\n${text}`)
    const chunk = await reader.read()
    if (chunk.done) throw new Error(`the watch stream ended early:\n${text}`)
    text += new TextDecoder().decode(chunk.value)
  }
  await reader.cancel()
  return text
}

describe('a viewer joined over the tunnel, through startLoopClaw', () => {
  it('watches the owner’s shared turn as it runs, its question and its answer', { timeout: 60_000 }, async () => {
    const instance = await startInstance()
    const viewer = await admit(instance, 'viewer')
    const forward = await forwardFor(instance, viewer.dir)
    const watching = await fetch(`${forward.url}/control/watch/events`, { headers: { authorization: `Bearer ${viewer.target.credential ?? ''}` } })
    expect(watching.status).toBe(200)

    const ownerSocket = await controlSocket(instance.base, TOKEN)
    ownerSocket.socket.send(JSON.stringify({ type: 'chat', message: 'what is the shared answer?' }))
    const seen = await readStream(watching, (text) => text.includes('"kind":"turn_ended"'))

    expect(seen).toContain('"message":"what is the shared answer?"')
    expect(seen).toContain(ANSWER.slice(0, 10))
    expect(seen).toContain('"kind":"turn_ended","ok":true')
  })

  it('refuses every write of the viewer at the control socket, and runs nothing', { timeout: 60_000 }, async () => {
    const instance = await startInstance()
    const viewer = await admit(instance, 'viewer')
    const forward = await forwardFor(instance, viewer.dir)
    const { socket, frames } = await controlSocket(forward.url, viewer.target.credential ?? '')
    const attempts = [
      { type: 'chat', message: 'run something' },
      { type: 'chat', message: 'in a session', session: 'main' },
      { type: 'interrupt', session: 'main' },
      { type: 'steer', session: 'main', message: 'go elsewhere' },
      { type: 'worker_hello', name: 'sneaky' },
      { type: 'pair_code' },
    ]
    for (const attempt of attempts) socket.send(JSON.stringify(attempt))
    await expect.poll(() => frames.length, { timeout: 10_000 }).toBe(attempts.length)

    expect(frames.map((frame) => frame.code)).toEqual(attempts.map(() => 'forbidden'))
    expect(instance.stub.requests).toHaveLength(0)
  })

  it('refuses every HTTP write of the viewer with read_only, even with the owner token', { timeout: 60_000 }, async () => {
    const instance = await startInstance()
    const viewer = await admit(instance, 'viewer')
    const forward = await forwardFor(instance, viewer.dir)
    const asOwner = await fetch(`${forward.url}/control/remote/invites`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'member', role: 'operator', label: 'escalation' }),
    })
    const anyRoute = await fetch(`${forward.url}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${viewer.target.credential ?? ''}` }, body: '{}' })

    expect(asOwner.status).toBe(403)
    expect(await asOwner.json()).toMatchObject({ error: 'read_only', role: 'viewer' })
    expect(anyRoute.status).toBe(403)
    expect(instance.stub.requests).toHaveLength(0)
  })

  it('lets an operator over the tunnel act, so the refusal is the viewer’s role and not the tunnel', { timeout: 60_000 }, async () => {
    const instance = await startInstance()
    const operator = await admit(instance, 'operator')
    const forward = await forwardFor(instance, operator.dir)
    const invite = await fetch(`${forward.url}/control/remote/invites`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'member', role: 'viewer', label: 'from the road' }),
    })
    expect(invite.status).toBe(201)
  })
})

describe('a rebind through startLoopClaw', () => {
  it('reaches a connected member over the tunnel, which follows it on its own', { timeout: 60_000 }, async () => {
    const instance = await startInstance()
    const viewer = await admit(instance, 'viewer')
    let followed: (target: RemoteTarget) => void = () => undefined
    const moved = new Promise<RemoteTarget>((resolve) => (followed = resolve))
    const forward = await forwardFor(instance, viewer.dir, followed)
    const auth = { authorization: `Bearer ${viewer.target.credential ?? ''}` }
    expect((await fetch(`${forward.url}/control/watch/entries`, { headers: auth })).status).toBe(200)

    const rebind = await owner(instance, 'POST', '/control/remote/rebind', { kit: instance.kit })
    expect(rebind.status).toBe(200)
    const result = (await rebind.json()) as { notified: number; binding: { body: { server_key: string; binding_seq: number } } }

    expect(result.notified).toBe(1)
    expect((await moved).binding.body.server_key).toBe(result.binding.body.server_key)
    expect(readRemoteTarget(viewer.dir)?.binding.body.binding_seq).toBe(2)
    await expect.poll(async () => (await fetch(`${forward.url}/control/watch/entries`, { headers: auth }).catch(() => undefined))?.status, { timeout: 15_000 }).toBe(200)
  })
})

const CHROME = findChrome()
const BROWSER = CHROME !== undefined || process.env.LOOPCLAW_LIVE === '1'

describe.skipIf(!BROWSER)('a browser on the viewer’s machine, through startLoopClaw', () => {
  it('opens the watch page through the device’s loopback proxy, sees the shared answer, and cannot write', { timeout: 90_000 }, async () => {
    if (CHROME === undefined) throw new Error('LOOPCLAW_LIVE=1 needs a Chrome or Chromium: set LOOPCLAW_TEST_CHROME')
    const instance = await startInstance()
    const viewer = await admit(instance, 'viewer')
    const proxy = await openRemoteBrowserProxy({ dir: viewer.dir, transport: instance.network.transport, startPath: '/control/watch' })
    cleanups.push(() => proxy.close())
    const page = await launchCdpPage(CHROME)
    cleanups.push(() => page.close())

    await page.navigate(proxy.launchUrl)
    await expect.poll(() => page.evaluate<string>('document.getElementById("state")?.textContent ?? ""'), { timeout: 20_000 }).toBe('live')
    const ownerSocket = await controlSocket(instance.base, TOKEN)
    ownerSocket.socket.send(JSON.stringify({ type: 'chat', message: 'tell the viewers' }))
    await expect.poll(() => page.evaluate<string>('document.getElementById("feed").innerText'), { timeout: 30_000 }).toContain(ANSWER)

    const feedText = await page.evaluate<string>('document.getElementById("feed").innerText')
    expect(feedText).toContain('tell the viewers')
    expect(await page.evaluate<string>('location.pathname')).toBe('/control/watch')
    // The credential stays in the device: the page holds only the proxy's HttpOnly session cookie.
    expect(await page.evaluate<string>('document.cookie')).toBe('')
    const write = await page.evaluate<string>(
      "fetch('/control/remote/invites', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'member', role: 'operator', label: 'x' }) }).then(async (r) => r.status + ' ' + (await r.json()).error)",
    )
    expect(write).toBe('403 read_only')
  })
})
