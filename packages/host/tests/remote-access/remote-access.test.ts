import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  initRemoteState,
  type MemberRecord,
  parseInviteLink,
  type RemoteServer,
  type RemoteStream,
  RemoteStreamDuplex,
  type RemoteTransport,
  startRemoteServer,
} from 'loopzero-remote'
import { afterEach, describe, expect, it } from 'vitest'

import {
  assertGuestSandbox,
  isLocalPeer,
  remoteAccessAdminRoute,
  RemoteAccessHostError,
  RemoteGuestSandboxUnavailableError,
  remoteIngress,
  remoteMemberIdOf,
  remoteRoleGrant,
} from '../../src/remote-access/index.js'

/** A transport with no peers: the owner route is exercised without a network. */
function idleTransport(): RemoteTransport {
  let release: () => void = () => undefined
  const closed = new Promise<void>((resolve) => (release = resolve))
  return {
    endpointId: 'a'.repeat(64),
    addressHints: () => ({ relayUrl: 'https://relay.example.org/', addresses: [] }),
    accept: async () => {
      await closed
      return undefined
    },
    connect: async () => {
      throw new Error('the idle transport dials nothing')
    },
    close: async () => release(),
  }
}

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function remoteServer(): Promise<{ remote: RemoteServer; kit: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'lz-host-remote-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const { kit } = initRemoteState(dir, Date.now())
  const remote = await startRemoteServer({
    dir,
    transport: async () => idleTransport(),
    onTunnelStream: () => undefined,
  })
  cleanups.push(() => remote.close())
  return { remote, kit }
}

const OWNER = 'Bearer owner-token'
function routeFor(
  remote: RemoteServer,
  local = true,
): (request: Request) => Promise<Response | undefined> {
  return remoteAccessAdminRoute(remote, {
    path: '/control/remote',
    authorize: (request) => request.headers.get('authorization') === OWNER,
    isLocal: () => local,
  })
}
const call = (method: string, path: string, body?: unknown, auth = OWNER): Request =>
  new Request(`http://app.local${path}`, {
    method,
    headers: { authorization: auth, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

describe('remoteAccessAdminRoute', () => {
  it('answers only its own paths, and only to the owner', async () => {
    const { remote } = await remoteServer()
    const route = routeFor(remote)
    expect(await route(call('GET', '/other'))).toBeUndefined()
    expect((await route(call('GET', '/control/remote', undefined, 'Bearer someone')))?.status).toBe(
      401,
    )
    const listed = await route(call('GET', '/control/remote'))
    expect(listed?.status).toBe(200)
    expect(await listed?.json()).toMatchObject({
      status: { members: 0, pending: 0, binding_seq: 1 },
      pending: [],
      members: [],
    })
  })

  it('makes a single-use invite link for a role the policy names', async () => {
    const { remote } = await remoteServer()
    const response = await routeFor(remote)(
      call('POST', '/control/remote/invites', { kind: 'node', role: 'node', label: 'build box' }),
    )
    expect(response?.status).toBe(201)
    const { link } = (await response?.json()) as { link: string }
    expect(parseInviteLink(link)).toMatchObject({
      kind: 'node',
      role: 'node',
      relay_url: 'https://relay.example.org/',
    })
  })

  it('refuses a role the policy does not name and a malformed body', async () => {
    const { remote } = await remoteServer()
    const route = routeFor(remote)
    expect(
      (
        await route(
          call('POST', '/control/remote/invites', { kind: 'member', role: 'admin', label: 'x' }),
        )
      )?.status,
    ).toBe(400)
    expect(
      (await route(call('POST', '/control/remote/approve', { request_id: 'r' })))?.status,
    ).toBe(400)
    const notJson = new Request('http://app.local/control/remote/deny', {
      method: 'POST',
      headers: { authorization: OWNER },
      body: '{',
    })
    expect((await route(notJson))?.status).toBe(400)
  })

  it('answers 404 for an unknown request or member', async () => {
    const { remote } = await remoteServer()
    const route = routeFor(remote)
    expect(
      (
        await route(
          call('POST', '/control/remote/approve', { request_id: 'f'.repeat(32), code: '123456' }),
        )
      )?.status,
    ).toBe(404)
    expect((await route(call('DELETE', '/control/remote/members/m-0123456789ab')))?.status).toBe(
      404,
    )
  })

  it('refuses rebind and unlink from anywhere but this machine', async () => {
    const { remote, kit } = await remoteServer()
    const remoteRoute = routeFor(remote, false)
    expect((await remoteRoute(call('POST', '/control/remote/rebind', { kit })))?.status).toBe(403)
    expect((await remoteRoute(call('POST', '/control/remote/unlink')))?.status).toBe(403)
  })

  it('rebinds with the kit from this machine and returns the notice devices follow', async () => {
    const { remote, kit } = await remoteServer()
    const response = await routeFor(remote)(call('POST', '/control/remote/rebind', { kit }))
    expect(response?.status).toBe(200)
    const body = (await response?.json()) as {
      notice: string
      binding: { body: { binding_seq: number } }
    }
    expect(body.binding.body.binding_seq).toBe(2)
    expect(body.notice).toMatch(/^loopzero-remote:\/\/retarget#/)
  })
})

describe('peer labels', () => {
  it('reads the member id only from a well-formed tunnel label', () => {
    expect(remoteMemberIdOf('remote:m-0123456789ab')).toBe('m-0123456789ab')
    expect(remoteMemberIdOf('remote:m-XYZ')).toBeUndefined()
    expect(remoteMemberIdOf('127.0.0.1')).toBeUndefined()
    expect(remoteMemberIdOf(undefined)).toBeUndefined()
  })

  it('takes only loopback as local, never the tunnel', () => {
    expect(isLocalPeer('127.0.0.1')).toBe(true)
    expect(isLocalPeer('::1')).toBe(true)
    expect(isLocalPeer('192.168.1.4')).toBe(false)
    expect(isLocalPeer('remote:m-0123456789ab')).toBe(false)
    expect(isLocalPeer(null)).toBe(false)
  })
})

describe('roles and the guest sandbox', () => {
  it('grants each default role its own reach and refuses an unknown one', () => {
    expect(remoteRoleGrant('operator')).toEqual({ turns: 'full', worker: false, watch: true })
    expect(remoteRoleGrant('guest')).toEqual({ turns: 'sandboxed', worker: false })
    expect(remoteRoleGrant('node')).toEqual({ turns: 'none', worker: true })
    expect(() => remoteRoleGrant('constructor')).toThrow(RemoteAccessHostError)
  })

  it('refuses a guest turn without a ready container sandbox, with no host fallback', () => {
    expect(() => assertGuestSandbox({ backend: 'local', ready: true })).toThrow(
      RemoteGuestSandboxUnavailableError,
    )
    expect(() =>
      assertGuestSandbox({ backend: 'docker', ready: false, detail: 'daemon not running' }),
    ).toThrow(/daemon not running/)
    expect(() => assertGuestSandbox({ backend: 'podman', ready: true })).not.toThrow()
  })
})

/** One side of a tunnel stream in memory: `send` feeds what the server reads, `received` is what it wrote. */
function memoryStream(): RemoteStream & {
  send(text: string): void
  readonly received: Promise<string>
} {
  const queue: Uint8Array[] = []
  let wake: (() => void) | undefined
  let written = ''
  let done: ((text: string) => void) | undefined
  const received = new Promise<string>((resolve) => {
    done = resolve
  })
  return {
    send(text) {
      queue.push(new TextEncoder().encode(text))
      wake?.()
    },
    received,
    async read() {
      while (queue.length === 0) await new Promise<void>((resolve) => (wake = resolve))
      return queue.shift()
    },
    async write(chunk) {
      written += new TextDecoder().decode(chunk)
    },
    async finish() {
      done?.(written)
    },
    reset() {
      done?.(written)
    },
  }
}

describe('remoteIngress', () => {
  it('hands a tunnel stream to the HTTP server, which sees the member label as its peer', async () => {
    const seen: string[] = []
    const http = createServer((request, response) => {
      seen.push(request.socket.remoteAddress ?? '')
      response.end('ok')
    })
    const stream = memoryStream()
    remoteIngress(http)(new RemoteStreamDuplex(stream, 'remote:m-0123456789ab'), {} as MemberRecord)
    stream.send('GET / HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n')
    expect(await stream.received).toMatch(/^HTTP\/1\.1 200[\s\S]*ok$/)
    expect(seen).toEqual(['remote:m-0123456789ab'])
  })
})
