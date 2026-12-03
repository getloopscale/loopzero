import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { bindIrohTransport } from '../../src/iroh/endpoint.js'
import { joinRemote, type PendingJoin, type RemoteTarget } from '../../src/join/index.js'
import { type RemoteServer, startRemoteServer } from '../../src/server.js'
import { initRemoteState } from '../../src/state-store.js'
import type { RemoteTransportFactory } from '../../src/transport.js'

// Real iroh endpoints on loopback with relays disabled: no third-party network is touched.
export const serverTransport: RemoteTransportFactory = (seed) =>
  bindIrohTransport(seed, {
    relay: { kind: 'disabled' },
    role: 'server',
    bindAddress: '127.0.0.1:0',
  })
export const clientTransport: RemoteTransportFactory = (seed) =>
  bindIrohTransport(seed, {
    relay: { kind: 'disabled' },
    role: 'client',
    bindAddress: '127.0.0.1:0',
  })

export interface IrohInstance {
  readonly dir: string
  readonly kit: string
  readonly server: RemoteServer
  readonly http: Server
  /** Every request the app's server received, with the peer it saw. */
  readonly seen: { readonly peer: string; readonly request: IncomingMessage }[]
  readonly logs: string[]
}

/** Cleanups the test file runs after each case, last registered first. */
export type Cleanups = (() => Promise<void> | void)[]

export function tempDir(cleanups: Cleanups, prefix = 'lz-remote-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

/**
 * An instance whose app answers `hello <peer>` (or `handler`'s answer), serving the tunnel with a
 * credential per member. `previousKeyGraceMs` is passed through to `startRemoteServer`.
 */
export async function startIrohInstance(
  cleanups: Cleanups,
  options: {
    readonly previousKeyGraceMs?: number
    readonly handler?: RequestListener
    readonly dir?: string
  } = {},
): Promise<IrohInstance> {
  const dir = options.dir ?? tempDir(cleanups)
  const { kit } = initRemoteState(dir, Date.now())
  const seen: IrohInstance['seen'][number][] = []
  const logs: string[] = []
  const http = createServer((request, response) => {
    seen.push({ peer: request.socket.remoteAddress ?? '', request })
    if (options.handler !== undefined) {
      options.handler(request, response)
      return
    }
    response.end(`hello ${request.socket.remoteAddress ?? ''}`)
  })
  const server = await startRemoteServer({
    dir,
    transport: serverTransport,
    onTunnelStream: (socket) => http.emit('connection', socket),
    grant: (member) =>
      Promise.resolve({
        credential: `credential-for-${member.member_id}`,
        app_ref: `device-${member.member_id}`,
      }),
    log: (line) => logs.push(line),
    ...(options.previousKeyGraceMs === undefined
      ? {}
      : { previousKeyGraceMs: options.previousKeyGraceMs }),
  })
  cleanups.push(() => server.close())
  return { dir, kit, server, http, seen, logs }
}

/** Invite, join and approve one member; returns its device directory and target. */
export async function admitMember(
  cleanups: Cleanups,
  instance: IrohInstance,
  role = 'viewer',
): Promise<{ readonly dir: string; readonly target: RemoteTarget }> {
  const { link } = instance.server.createInvite({
    kind: 'member',
    role,
    label: role,
    ttlMs: 600_000,
  })
  const dir = tempDir(cleanups)
  let report: (pending: PendingJoin) => void = () => undefined
  const pending = new Promise<PendingJoin>((resolve) => (report = resolve))
  const joined = joinRemote({
    link,
    dir,
    transport: clientTransport,
    label: role,
    onPending: report,
  })
  joined.catch(() => undefined)
  const { request_id, code } = await pending
  await instance.server.approve(request_id, code)
  return { dir, target: await joined }
}
