import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { RemoteEnrollmentError } from '../src/errors.js'
import { bindIrohTransport } from '../src/iroh/endpoint.js'
import {
  joinRemote,
  openRemoteForward,
  type PendingJoin,
  readRemoteTarget,
  retargetRemote,
} from '../src/join/index.js'
import { createRecoveryKit } from '../src/recovery-kit.js'
import { type RemoteServer, startRemoteServer } from '../src/server.js'
import { hasRemoteState, initRemoteState } from '../src/state-store.js'
import { CLOSE_CODES, type RemoteTransportFactory } from '../src/transport.js'

// Real iroh endpoints on loopback with relays disabled: no third-party network is touched.
const serverTransport: RemoteTransportFactory = (seed) =>
  bindIrohTransport(seed, {
    relay: { kind: 'disabled' },
    role: 'server',
    bindAddress: '127.0.0.1:0',
  })
const clientTransport: RemoteTransportFactory = (seed) =>
  bindIrohTransport(seed, {
    relay: { kind: 'disabled' },
    role: 'client',
    bindAddress: '127.0.0.1:0',
  })

interface Instance {
  readonly dir: string
  readonly kit: string
  readonly server: RemoteServer
  readonly http: Server
  readonly peers: string[]
  readonly events: string[]
}

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'lz-remote-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function startInstance(): Promise<Instance> {
  const dir = tempDir()
  const { kit } = initRemoteState(dir, Date.now())
  const peers: string[] = []
  const events: string[] = []
  // The app the tunnel serves: it answers with the peer address the HTTP server saw.
  const http = createServer((request, response) => {
    peers.push(request.socket.remoteAddress ?? '')
    response.end(`hello ${request.socket.remoteAddress ?? ''}`)
  })
  const server = await startRemoteServer({
    dir,
    transport: serverTransport,
    onTunnelStream: (socket) => http.emit('connection', socket),
    grant: async (member) => ({
      credential: `credential-for-${member.member_id}`,
      app_ref: `device-${member.member_id}`,
    }),
    onEvent: (event) => events.push(event.type),
  })
  cleanups.push(() => server.close())
  return { dir, kit, server, http, peers, events }
}

async function joinWithCode(
  link: string,
  label = 'build node',
): Promise<{ dir: string; pending: Promise<PendingJoin>; joined: ReturnType<typeof joinRemote> }> {
  const dir = tempDir()
  let report: (pending: PendingJoin) => void = () => undefined
  const pending = new Promise<PendingJoin>((resolve) => (report = resolve))
  const joined = joinRemote({
    link,
    dir,
    transport: clientTransport,
    label,
    description: { platform: 'linux', capabilities: ['worker'] },
    onPending: report,
  })
  joined.catch(() => undefined)
  // A join that fails before it is pending rejects here instead of leaving the test waiting.
  const settled = Promise.race([
    pending,
    joined.then(() => {
      throw new Error('joined without waiting for the owner')
    }),
  ])
  settled.catch(() => undefined)
  return { dir, pending: settled, joined }
}

describe('enrollment and the tunnel over iroh', () => {
  it('admits a node only after the owner types the code it shows, then serves HTTP through the forward', async () => {
    const instance = await startInstance()
    const { link } = instance.server.createInvite({
      kind: 'node',
      role: 'node',
      label: 'node invite',
      ttlMs: 600_000,
    })
    const device = await joinWithCode(link)
    const pending = await device.pending
    expect(pending.code).toMatch(/^\d{6}$/)
    expect(instance.server.pending()).toHaveLength(1)

    const wrong = pending.code === '000000' ? '000001' : '000000'
    await expect(instance.server.approve(pending.request_id, wrong)).rejects.toMatchObject({
      reason: 'code_mismatch',
    })
    await instance.server.approve(pending.request_id, pending.code)
    const target = await device.joined
    expect(target).toMatchObject({ kind: 'node', role: 'node' })
    expect(target.credential).toBe(`credential-for-${target.member_id}`)

    const forward = await openRemoteForward({ dir: device.dir, transport: clientTransport })
    cleanups.push(() => forward.close())
    const response = await fetch(`${forward.url}/anything`)
    expect(await response.text()).toBe(`hello remote:${target.member_id}`)
    expect(instance.events).toEqual(['request_pending', 'member_added'])
  }, 60_000)

  it('ends the forward with the revoked code when the owner removes the member', async () => {
    const instance = await startInstance()
    const { link } = instance.server.createInvite({
      kind: 'member',
      role: 'guest',
      label: 'friend',
      ttlMs: 600_000,
    })
    const device = await joinWithCode(link, 'laptop')
    const pending = await device.pending
    await instance.server.approve(pending.request_id, pending.code)
    const target = await device.joined
    const forward = await openRemoteForward({ dir: device.dir, transport: clientTransport })
    cleanups.push(() => forward.close())
    expect((await fetch(forward.url)).status).toBe(200)

    instance.server.revoke(target.member_id)
    const end = await forward.refused
    expect(end.code).toBe(CLOSE_CODES.revoked)
    expect(instance.events).toContain('member_removed')
  }, 60_000)

  it('refuses a key that was never admitted with the not-a-member code', async () => {
    const instance = await startInstance()
    const { link } = instance.server.createInvite({
      kind: 'node',
      role: 'node',
      label: 'node invite',
      ttlMs: 600_000,
    })
    const device = await joinWithCode(link)
    const pending = await device.pending
    await instance.server.approve(pending.request_id, pending.code)
    await device.joined
    const stranger = tempDir()
    // The stranger holds a copy of the target but its own key.
    const { writeFileSync } = await import('node:fs')
    writeFileSync(join(stranger, 'target.json'), JSON.stringify(readRemoteTarget(device.dir)))
    const forward = await openRemoteForward({ dir: stranger, transport: clientTransport })
    cleanups.push(() => forward.close())
    await fetch(forward.url).catch(() => undefined)
    expect((await forward.refused).code).toBe(CLOSE_CODES.not_a_member)
  }, 60_000)

  it('burns the invite when a second device redeems it, telling both and the owner', async () => {
    const instance = await startInstance()
    const { link } = instance.server.createInvite({
      kind: 'node',
      role: 'node',
      label: 'node invite',
      ttlMs: 600_000,
    })
    const honest = await joinWithCode(link, 'honest')
    await honest.pending
    const thief = await joinWithCode(link, 'thief')
    await expect(thief.joined).rejects.toMatchObject({ reason: 'burned' })
    await expect(honest.joined).rejects.toBeInstanceOf(RemoteEnrollmentError)
    await expect(honest.joined).rejects.toMatchObject({ reason: 'burned' })
    expect(instance.events).toContain('invite_burned')
    expect(instance.server.pending()).toHaveLength(0)
  }, 60_000)

  it('tells the device when the owner denies it', async () => {
    const instance = await startInstance()
    const { link } = instance.server.createInvite({
      kind: 'node',
      role: 'node',
      label: 'node invite',
      ttlMs: 600_000,
    })
    const device = await joinWithCode(link)
    const pending = await device.pending
    instance.server.deny(pending.request_id)
    await expect(device.joined).rejects.toMatchObject({ reason: 'denied' })
  }, 60_000)

  it('moves to new keys with the recovery kit, and a device follows the notice', async () => {
    const instance = await startInstance()
    const { link } = instance.server.createInvite({
      kind: 'node',
      role: 'node',
      label: 'node invite',
      ttlMs: 600_000,
    })
    const device = await joinWithCode(link)
    const pending = await device.pending
    await instance.server.approve(pending.request_id, pending.code)
    const before = await device.joined

    await expect(instance.server.rebind(createRecoveryKit().text)).rejects.toMatchObject({
      reason: 'other_instance',
    })
    const { notice, binding } = await instance.server.rebind(instance.kit)
    expect(binding.body.binding_seq).toBe(2)
    expect(binding.body.server_key).not.toBe(before.binding.body.server_key)
    const after = retargetRemote(device.dir, notice)
    expect(after.binding.body.server_key).toBe(binding.body.server_key)
    expect(() => retargetRemote(device.dir, notice)).toThrow(/older/)

    const forward = await openRemoteForward({ dir: device.dir, transport: clientTransport })
    cleanups.push(() => forward.close())
    expect(await (await fetch(forward.url)).text()).toBe(`hello remote:${before.member_id}`)
  }, 60_000)

  it('unlinks: everyone is removed and the identity is gone', async () => {
    const instance = await startInstance()
    const { link } = instance.server.createInvite({
      kind: 'node',
      role: 'node',
      label: 'node invite',
      ttlMs: 600_000,
    })
    const device = await joinWithCode(link)
    const pending = await device.pending
    await instance.server.approve(pending.request_id, pending.code)
    await device.joined
    const { removed } = await instance.server.unlink()
    expect(removed).toBe(1)
    expect(hasRemoteState(instance.dir)).toBe(false)
    expect(() =>
      instance.server.createInvite({ kind: 'node', role: 'node', label: 'x', ttlMs: 1000 }),
    ).toThrow(/closed/)
  }, 60_000)
})
