import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { RemoteGuestSandboxUnavailableError } from 'loopzero-host/remote-access'
import { initRemoteState } from 'loopzero-remote'
import { joinRemote, type PendingJoin, type RemoteTarget } from 'loopzero-remote/join'
import { afterEach, describe, expect, it } from 'vitest'

import { openDevicePairing } from '../src/control-plane/control-wiring.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { guestToolOptions, probeGuestSandbox } from '../src/remote/guest-tools.js'
import { createRemoteAccess, type RemoteAccess, remoteAccessFor } from '../src/remote/remote-access.js'
import { readRemoteSettings, remoteStateDir } from '../src/remote/remote-settings.js'
import { resolveToolSettings, type ToolSettings } from '../src/tools/tool-settings.js'
import { createMemoryRemoteNetwork } from './support/memory-remote-network.js'

const TOKEN = 'owner-control-token-of-at-least-32-chars'
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'loopclaw-remote-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function toolsIn(dir: string, backend?: string): ToolSettings {
  return resolveToolSettings({ ...(backend === undefined ? {} : { LOOPCLAW_SANDBOX_BACKEND: backend }) }, dir)
}

describe('readRemoteSettings', () => {
  const env = { LOOPCLAW_REMOTE: 'on', LOOPCLAW_REMOTE_RELAY: 'https://relay.example.org' }

  it('is off unless LOOPCLAW_REMOTE=on', () => {
    expect(readRemoteSettings({}, '/state', TOKEN)).toBeUndefined()
    expect(readRemoteSettings({ LOOPCLAW_REMOTE: 'off' }, '/state', TOKEN)).toBeUndefined()
    expect(() => readRemoteSettings({ LOOPCLAW_REMOTE: 'yes' }, '/state', TOKEN)).toThrow(LoopClawConfigError)
  })

  it('needs a state directory and a control token', () => {
    expect(() => readRemoteSettings(env, undefined, TOKEN)).toThrow(/LOOPCLAW_STATE_DIR/)
    expect(() => readRemoteSettings(env, '/state', undefined)).toThrow(/LOOPCLAW_CONTROL_TOKEN/)
  })

  it('refuses to start without a relay choice, naming both', () => {
    expect(() => readRemoteSettings({ LOOPCLAW_REMOTE: 'on' }, '/state', TOKEN)).toThrow(/relay URL.*'n0-public'.*LOOPCLAW_REMOTE_RELAY/)
  })

  it('takes n0-public only when named, and http only when allowed', () => {
    expect(readRemoteSettings({ LOOPCLAW_REMOTE: 'on', LOOPCLAW_REMOTE_RELAY: 'n0-public' }, '/state', TOKEN)).toEqual({ dir: '/state/remote', relay: 'n0-public' })
    expect(() => readRemoteSettings({ LOOPCLAW_REMOTE: 'on', LOOPCLAW_REMOTE_RELAY: 'http://relay:3340' }, '/state', TOKEN)).toThrow(LoopClawConfigError)
    expect(
      readRemoteSettings({ LOOPCLAW_REMOTE: 'on', LOOPCLAW_REMOTE_RELAY: 'http://relay:3340', LOOPCLAW_REMOTE_RELAY_ALLOW_HTTP: 'on' }, '/state', TOKEN)?.relay,
    ).toEqual({ url: 'http://relay:3340', allowInsecureHttp: true })
  })

  it('stops the start when the identity was never created', () => {
    const state = tempDir()
    expect(() =>
      remoteAccessFor({
        env,
        stateDir: state,
        token: TOKEN,
        devices: openDevicePairing({ dir: state, write: () => undefined }),
        tools: toolsIn(tempDir()),
        agentFactory: () => Promise.reject(new Error('no agent in this test')),
        secrets: [],
        behindProxy: false,
        write: () => undefined,
      }),
    ).toThrow(/run loopclaw id init first/)
  })
})

interface Running {
  readonly access: RemoteAccess
  readonly devices: ReturnType<typeof openDevicePairing>
  readonly http: Server
  readonly lines: string[]
}

async function running(transport: ReturnType<typeof createMemoryRemoteNetwork>['transport']): Promise<Running> {
  const state = tempDir()
  initRemoteState(remoteStateDir(state), Date.now())
  const devices = openDevicePairing({ dir: state, write: () => undefined })
  const lines: string[] = []
  const access = createRemoteAccess({
    settings: { dir: remoteStateDir(state), relay: { url: 'https://relay.test' } },
    stateDir: state,
    token: TOKEN,
    devices,
    tools: toolsIn(tempDir()),
    agentFactory: () => Promise.reject(new Error('no agent in this test')),
    secrets: [],
    behindProxy: false,
    write: (line) => lines.push(line),
    transport,
  })
  const http = createServer((_request, response) => response.end('ok'))
  await access.start(http)
  cleanups.push(() => access.close())
  return { access, devices, http, lines }
}

async function owner(access: RemoteAccess, method: string, path: string, body?: unknown, peer = '127.0.0.1'): Promise<Response> {
  const handler = access.first(undefined)
  const response = await handler(
    new Request(`http://instance${path}`, {
      method,
      headers: { authorization: `Bearer ${TOKEN}`, 'x-loopzero-peer': peer },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  )
  if (response === undefined) throw new Error(`${path} was not answered`)
  return response
}

async function enroll(run: Running, transport: ReturnType<typeof createMemoryRemoteNetwork>['transport'], kind: 'node' | 'member', role: string): Promise<RemoteTarget> {
  const made = (await (await owner(run.access, 'POST', '/control/remote/invites', kind === 'node' ? { kind, role: 'node', label: 'box' } : { kind, role, label: 'friend' })).json()) as { link: string }
  let reportPending: (pending: PendingJoin) => void = () => undefined
  const pending = new Promise<PendingJoin>((resolve) => (reportPending = resolve))
  const joined = joinRemote({ link: made.link, dir: tempDir(), transport, label: 'box', onPending: reportPending })
  const { request_id, code } = await pending
  expect((await owner(run.access, 'POST', '/control/remote/approve', { request_id, code })).status).toBe(200)
  return joined
}

describe('LoopClaw remote access', () => {
  it('pairs an admitted node as a device whose credential the instance accepts, with no turns of its own', async () => {
    const network = createMemoryRemoteNetwork()
    const run = await running(network.transport)
    const target = await enroll(run, network.transport, 'node', 'node')
    expect(target.credential).toBeDefined()
    const device = run.devices.deviceFor(`Bearer ${target.credential ?? ''}`)
    expect(device?.name).toBe('box')
    expect(run.access.turnsForDevice(device?.id ?? '')).toBe('none')
  })

  it('gives an operator the shared turns and a guest a runner of its own', async () => {
    const network = createMemoryRemoteNetwork()
    const run = await running(network.transport)
    const operator = await enroll(run, network.transport, 'member', 'operator')
    const guest = await enroll(run, network.transport, 'member', 'guest')
    const operatorId = run.devices.deviceFor(`Bearer ${operator.credential ?? ''}`)?.id ?? ''
    const guestId = run.devices.deviceFor(`Bearer ${guest.credential ?? ''}`)?.id ?? ''
    expect(run.access.turnsForDevice(operatorId)).toBeUndefined()
    expect(typeof run.access.turnsForDevice(guestId)).toBe('function')
  })

  it('revokes the device credential when the owner removes the member', async () => {
    const network = createMemoryRemoteNetwork()
    const run = await running(network.transport)
    const target = await enroll(run, network.transport, 'node', 'node')
    expect(run.devices.accepts(`Bearer ${target.credential ?? ''}`)).toBe(true)
    expect((await owner(run.access, 'DELETE', `/control/remote/members/${target.member_id}`)).status).toBe(204)
    await expect.poll(() => run.devices.accepts(`Bearer ${target.credential ?? ''}`)).toBe(false)
  })

  it('refuses unlink through the tunnel and from a peer that is not this machine', async () => {
    const network = createMemoryRemoteNetwork()
    const run = await running(network.transport)
    expect((await owner(run.access, 'POST', '/control/remote/unlink', {}, 'remote:m-0123456789ab')).status).toBe(403)
    expect((await owner(run.access, 'POST', '/control/remote/unlink', {}, '192.168.1.20')).status).toBe(403)
  })
})

describe('the guest sandbox', () => {
  it('refuses a guest when the app does not run a container backend, with no host fallback', async () => {
    const tools = toolsIn(tempDir())
    await expect(guestToolOptions(tools, tempDir(), 'm-0123456789ab')).rejects.toBeInstanceOf(RemoteGuestSandboxUnavailableError)
  })

  it('refuses a guest when the docker daemon does not answer', async () => {
    const tools = toolsIn(tempDir(), 'docker')
    const deps = { dockerProbe: async () => ({ ok: false, detail: 'Cannot connect to the Docker daemon' }) }
    expect(await probeGuestSandbox(tools, deps)).toMatchObject({ backend: 'docker', ready: false })
    await expect(guestToolOptions(tools, tempDir(), 'm-0123456789ab', deps)).rejects.toThrow(/Cannot connect to the Docker daemon/)
  })

  it('gives a guest the shell and file tools over a directory of its own when docker answers', async () => {
    const tools = toolsIn(tempDir(), 'docker')
    const state = tempDir()
    const options = await guestToolOptions(tools, state, 'm-0123456789ab', { dockerProbe: async () => ({ ok: true, detail: '' }) })
    const names = options.tools.map((tool) => tool.name)
    expect(names).toContain('shell_exec')
    expect(names).toContain('write_file')
    expect(names).not.toContain('delegate')
    expect(options.mcpServers).toBeUndefined()
  })
})
