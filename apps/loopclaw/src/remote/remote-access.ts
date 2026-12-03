import { randomBytes } from 'node:crypto'
import type { Server } from 'node:http'

import type { DevicePairing, SocketVerdict } from 'loopzero-agents/control'
import {
  createConversationFeed,
  isLocalPeer,
  remoteAccessAdminRoute,
  remoteIngress,
  remoteMemberIdOf,
  remoteReadOnlyGuard,
  remoteRoleGrant,
  remoteWatchRoute,
} from 'loopzero-host/remote-access'
import { bearerCheck } from 'loopzero-http/guards'
import {
  type AuthorityEvent,
  hasRemoteState,
  type MemberRecord,
  type RemoteGrant,
  type RemoteServer,
  type RemoteTransportFactory,
  startRemoteServer,
} from 'loopzero-remote'

import type { TurnAgent } from '../agent-port.js'
import { createContainer } from '../agent-container.js'
import type { ControlSocketOptions } from '../control-plane/control-socket.js'
import type { HttpHandler, PartialHandler } from '../control-plane/http-dispatch.js'
import { LoopClawConfigError } from '../control-plane/errors.js'
import { createTurnRunner } from '../control-plane/turn.js'
import type { AgentToolOptions } from '../tools/tool-registry.js'
import type { ToolSettings } from '../tools/tool-settings.js'
import { type GuestToolDeps, guestToolOptions } from './guest-tools.js'
import { readRemoteSettings, REMOTE_PATH, type RemoteSettings, WATCH_PATH } from './remote-settings.js'


const PEER_HEADER = 'x-loopzero-peer'

export interface RemoteAccessDeps {
  readonly settings: RemoteSettings
  readonly stateDir: string
  readonly token: string
  readonly devices: DevicePairing
  readonly tools: ToolSettings
  readonly agentFactory: (toolOptions: AgentToolOptions) => TurnAgent | Promise<TurnAgent>
  readonly secrets: readonly string[]
  readonly model?: string
  /** Set when a trusted proxy fronts the app: a loopback peer may then be anyone, so rebind and unlink answer nowhere. */
  readonly behindProxy: boolean
  readonly write: (line: string) => void
  readonly guestDeps?: GuestToolDeps
  /** Test seam: the tunnel transport. Default: iroh over the configured relay. */
  readonly transport?: RemoteTransportFactory
}

type SocketTurns = NonNullable<SocketVerdict['turns']>

export interface RemoteAccess {
  /** `/control/remote` and `/control/watch` ahead of `next`. */
  first(next: PartialHandler | undefined): PartialHandler
  /** The turns a paired device's socket gets: `undefined` for a device that is no remote member or an operator. */
  turnsForDevice(deviceId: string): SocketTurns | undefined
  /** Whether a paired device belongs to a read-only member (a viewer). */
  isReadOnlyDevice(deviceId: string): boolean
  /**
   * The `/control` socket options with remote access in them: the shared turns written to the watch
   * feed, each member's own turns, and read-only devices held to reading.
   */
  control(options: ControlSocketOptions): ControlSocketOptions
  /** The app's whole handler behind the read-only guard: a viewer's tunnel request may only read. */
  guard(handler: HttpHandler): HttpHandler
  /** Start the tunnel in front of the app's own HTTP server. */
  start(server: Server): Promise<void>
  close(): Promise<void>
}

/**
 * Remote access for LoopClaw: an approved member gets a paired-device credential over the encrypted
 * enrollment stream, so the tunnel carries the same `/control` socket a LAN device uses. A node
 * attaches as a worker; a guest's turns run with container-sandboxed tools only; removing a member
 * revokes its device and closes its tunnel.
 */
export function createRemoteAccess(deps: RemoteAccessDeps): RemoteAccess {
  // Checked before the listener binds: the kit is shown once by `loopclaw id init`, never in a log.
  if (!hasRemoteState(deps.settings.dir))
    throw new LoopClawConfigError(`LOOPCLAW_REMOTE=on but ${deps.settings.dir} holds no identity: run loopclaw id init first`, { variable: 'LOOPCLAW_REMOTE' })
  let remote: RemoteServer | undefined
  const guestRunners = new Map<string, SocketTurns>()
  const accepts = bearerCheck(deps.token)
  const feed = createConversationFeed({ report: (line) => deps.write(`loopclaw: remote: ${line}`) })

  function memberOfDevice(deviceId: string): MemberRecord | undefined {
    if (remote === undefined) return undefined
    return remote
      .members()
      .map(({ member_id }) => remote?.member(member_id))
      .find((record) => record?.app_ref === deviceId)
  }

  /** The owner, or a paired device whose member's role may watch. */
  function mayWatch(request: Request): boolean {
    const authorization = request.headers.get('authorization') ?? undefined
    if (accepts(authorization)) return true
    if (!deps.devices.accepts(authorization)) return false
    const device = deps.devices.deviceFor(authorization)
    const member = device === undefined ? undefined : memberOfDevice(device.id)
    return member !== undefined && remoteRoleGrant(member.role).watch === true
  }

  const watch = remoteWatchRoute(feed, { path: WATCH_PATH, authorize: mayWatch })

  async function grant(member: MemberRecord): Promise<RemoteGrant> {
    const credential = randomBytes(32).toString('base64url')
    const requested = deps.devices.request(deps.devices.issueCode(), member.label, credential)
    if (!requested.ok) throw new Error(`cannot pair the device of remote member ${member.member_id}: ${requested.reason}`)
    const approved = await deps.devices.approve(requested.id)
    if (!approved.ok) throw new Error(`cannot approve the device of remote member ${member.member_id}: ${approved.reason}`)
    return { credential, app_ref: requested.id }
  }

  function onEvent(event: AuthorityEvent): void {
    if (event.type === 'invite_burned')
      deps.write(`loopclaw: remote: invite ${event.invite_id} was redeemed by two devices and is burned; make a new one`)
    if (event.type === 'member_added') deps.write(`loopclaw: remote: ${event.member_id} joined as ${event.role}`)
    if (event.type === 'member_removed') {
      guestRunners.delete(event.member_id)
      if (event.app_ref !== undefined)
        void deps.devices.revokeDevice(event.app_ref).then((ok) => {
          if (!ok) deps.write(`loopclaw: remote: the device of ${event.member_id} was not revoked; revoke ${event.app_ref ?? ''} with loopclaw devices`)
        })
    }
  }

  function guestRunner(member: MemberRecord): SocketTurns {
    const known = guestRunners.get(member.member_id)
    if (known !== undefined) return known
    const { withAgent } = createContainer<TurnAgent>({
      factory: async () => deps.agentFactory(await guestToolOptions(deps.tools, deps.stateDir, member.member_id, deps.guestDeps)),
    })
    const runner = createTurnRunner(withAgent, deps.secrets, deps.model)
    guestRunners.set(member.member_id, runner)
    return runner
  }

  const access: RemoteAccess = {
    first(next) {
      return async (request) => {
        const watched = await watch(request)
        if (watched !== undefined) return watched
        const { pathname } = new URL(request.url)
        if (pathname !== REMOTE_PATH && !pathname.startsWith(`${REMOTE_PATH}/`)) return next?.(request)
        if (remote === undefined) return Response.json({ error: 'starting', message: 'Remote access is starting.' }, { status: 503 })
        const current = remote
        const route = remoteAccessAdminRoute(current, {
          path: REMOTE_PATH,
          authorize: (req) => accepts(req.headers.get('authorization') ?? undefined),
          isLocal: (req) => !deps.behindProxy && isLocalPeer(req.headers.get(PEER_HEADER)),
          remoteRoleOf: (req) => {
            const memberId = remoteMemberIdOf(req.headers.get(PEER_HEADER))
            return memberId === undefined ? undefined : current.member(memberId)?.role
          },
        })
        return route(request)
      }
    },
    turnsForDevice(deviceId) {
      const member = memberOfDevice(deviceId)
      if (member === undefined) return undefined
      const reach = remoteRoleGrant(member.role)
      if (reach.turns === 'full') return undefined
      return reach.turns === 'none' ? 'none' : guestRunner(member)
    },
    isReadOnlyDevice(deviceId) {
      const member = memberOfDevice(deviceId)
      return member !== undefined && remoteRoleGrant(member.role).readOnly === true
    },
    control(options) {
      return {
        ...options,
        runTurn: feed.watchRunner(options.runTurn),
        ...(options.sessions === undefined ? {} : { sessions: feed.watchSessions(options.sessions) }),
        deviceTurns: (deviceId) => access.turnsForDevice(deviceId),
        deviceReadOnly: (deviceId) => access.isReadOnlyDevice(deviceId),
      }
    },
    guard(handler) {
      return remoteReadOnlyGuard(handler, {
        peerOf: (request) => request.headers.get(PEER_HEADER),
        roleOf: (memberId) => remote?.member(memberId)?.role,
      })
    },
    async start(server) {
      const { createIrohTransportFactory, N0_PUBLIC_RELAY_WARNING } = await import('loopzero-remote/iroh')
      if (deps.settings.relay === 'n0-public') deps.write(`loopclaw: ${N0_PUBLIC_RELAY_WARNING}`)
      remote = await startRemoteServer({
        dir: deps.settings.dir,
        transport: deps.transport ?? createIrohTransportFactory({ relay: deps.settings.relay, role: 'server', log: (line) => deps.write(`loopclaw: ${line}`) }),
        onTunnelStream: remoteIngress(server),
        grant,
        onEvent,
        log: (line) => deps.write(`loopclaw: ${line}`),
      })
      const status = remote.status()
      deps.write(`loopclaw: remote access on (instance ${status.root_fingerprint}, relay ${status.relay_url ?? 'none'}, ${String(status.members)} members)`)
    },
    async close() {
      await remote?.close()
    },
  }
  return access
}

/** What `remoteAccessFor` takes from the composition. */
export interface RemoteAccessInputs extends Omit<RemoteAccessDeps, 'settings' | 'stateDir' | 'token' | 'devices'> {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly stateDir: string | undefined
  readonly token: string | undefined
  readonly devices: DevicePairing | undefined
}

/** Remote access when `LOOPCLAW_REMOTE=on`, else `undefined`; a configuration it cannot run with stops the start. */
export function remoteAccessFor(inputs: RemoteAccessInputs): RemoteAccess | undefined {
  const { env, stateDir, token, devices, ...rest } = inputs
  const settings = readRemoteSettings(env, stateDir, token)
  if (settings === undefined || stateDir === undefined || token === undefined) return undefined
  if (devices === undefined) throw new LoopClawConfigError('LOOPCLAW_REMOTE=on needs device pairing, which needs LOOPCLAW_STATE_DIR and LOOPCLAW_CONTROL_TOKEN', { variable: 'LOOPCLAW_REMOTE' })
  return createRemoteAccess({ ...rest, settings, stateDir, token, devices })
}

/** The `/control` socket options with remote access in them, when it is on. */
export function remoteControl(remote: RemoteAccess | undefined, options: ControlSocketOptions): ControlSocketOptions {
  return remote === undefined ? options : remote.control(options)
}

/** The app's whole handler behind the read-only guard, when remote access is on. */
export function remoteGuard(remote: RemoteAccess | undefined, handler: HttpHandler): HttpHandler {
  return remote === undefined ? handler : remote.guard(handler)
}

/** `/control/remote` and `/control/watch` ahead of `next` when remote access is on. */
export function remoteFirst(remote: RemoteAccess | undefined, next: PartialHandler | undefined): PartialHandler | undefined {
  return remote === undefined ? next : remote.first(next)
}

/**
 * Start the tunnel in front of the bound listener. A tunnel that cannot start closes the listener and
 * fails the start; the handle returned closes the tunnel before the listener.
 */
export async function startRemoteAccess<H extends { readonly server: Server; close(): Promise<void> }>(remote: RemoteAccess | undefined, handle: H): Promise<H> {
  if (remote === undefined) return handle
  try {
    await remote.start(handle.server)
  } catch (error) {
    await handle.close()
    throw error
  }
  return {
    ...handle,
    close: async () => {
      try {
        await remote.close()
      } finally {
        await handle.close()
      }
    },
  }
}
