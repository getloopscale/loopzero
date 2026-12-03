import {
  RemoteAccessHostError,
  RemoteGuestSandboxUnavailableError,
  RemoteReadOnlyError,
} from './errors.js'

/** The label the tunnel gives each stream's socket, as `x-loopzero-peer` carries it. */
export const REMOTE_PEER_PREFIX = 'remote:'
const MEMBER_ID = /^m-[0-9a-f]{12}$/

/** The member id a request came through the tunnel for, or `undefined` for any other request. */
export function remoteMemberIdOf(peer: string | null | undefined): string | undefined {
  if (!peer?.startsWith(REMOTE_PEER_PREFIX)) return undefined
  const id = peer.slice(REMOTE_PEER_PREFIX.length)
  return MEMBER_ID.test(id) ? id : undefined
}

/** Whether the peer label names the tunnel at all, well formed or not. */
export function isRemotePeer(peer: string | null | undefined): boolean {
  return peer?.startsWith(REMOTE_PEER_PREFIX) === true
}

// eslint-disable-next-line sonarjs/no-hardcoded-ip -- the loopback addresses are what this check is about
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/**
 * Whether the request was made on this machine: its peer (stamped by the server from the socket,
 * never from the client) is a loopback address. Tunnel traffic is never local.
 */
export function isLocalPeer(peer: string | null | undefined): boolean {
  return peer !== null && peer !== undefined && !isRemotePeer(peer) && LOOPBACK.has(peer)
}

/** What a member's role lets it do through the tunnel. */
export interface RemoteRoleGrant {
  /** `full`: turns like a paired device. `sandboxed`: turns whose tools run in a container sandbox only. `none`: no turns. */
  readonly turns: 'full' | 'sandboxed' | 'none'
  /** Whether it may attach as a worker node. */
  readonly worker: boolean
  /** Whether it may watch the shared conversation and its turns' output. Default false. */
  readonly watch?: boolean
  /**
   * Read-only: nothing it sends through the tunnel may change anything. No chat, interrupt or steer,
   * no tool approval, no worker turns, no owner action, and over HTTP only GET, HEAD and OPTIONS.
   * Default false.
   */
  readonly readOnly?: boolean
}

/** The roles an invite may name, and what each grants. */
export type RemoteRolePolicy = Readonly<Record<string, RemoteRoleGrant>>

export const DEFAULT_REMOTE_ROLES: RemoteRolePolicy = {
  operator: { turns: 'full', worker: false, watch: true },
  guest: { turns: 'sandboxed', worker: false },
  node: { turns: 'none', worker: true },
  viewer: { turns: 'none', worker: false, watch: true, readOnly: true },
}

/** The HTTP methods a read-only member may use: they read and never change state. */
export const READ_ONLY_METHODS: readonly string[] = ['GET', 'HEAD', 'OPTIONS']

/**
 * Refuse `action` for a read-only role: throws {@link RemoteReadOnlyError}. A role the policy does
 * not name is refused as {@link remoteRoleGrant} refuses it.
 */
export function assertRemoteWrite(
  role: string,
  action: string,
  policy: RemoteRolePolicy = DEFAULT_REMOTE_ROLES,
): void {
  if (remoteRoleGrant(role, policy).readOnly === true)
    throw new RemoteReadOnlyError(
      `remote role ${role} is read-only and may not ${action}`,
      role,
      action,
    )
}

/** What the read-only guard needs: how to find a tunnel request's member role. */
export interface RemoteReadOnlyGuardOptions {
  /** The role of the member with this id, or `undefined` when there is none (a removed member). */
  readonly roleOf: (memberId: string) => string | undefined
  /** The peer label the server stamped on the request (`x-loopzero-peer`). */
  readonly peerOf: (request: Request) => string | null | undefined
  readonly policy?: RemoteRolePolicy
}

/**
 * Wrap an app's whole request handler so that a request through the tunnel from a read-only member
 * may only read: any other method answers 403 `{"error": "read_only"}` before the app sees it, so
 * no route of the app (an approval callback, an admin call, a form) can be reached to write. A
 * tunnel request whose member is gone answers 403 `unknown_member`. Local requests pass untouched.
 */
export function remoteReadOnlyGuard<R extends Response | undefined>(
  handler: (request: Request) => Promise<R>,
  options: RemoteReadOnlyGuardOptions,
): (request: Request) => Promise<R | Response> {
  const policy = options.policy ?? DEFAULT_REMOTE_ROLES
  return async (request) => {
    const peer = options.peerOf(request)
    if (!isRemotePeer(peer)) return handler(request)
    const memberId = remoteMemberIdOf(peer)
    const role = memberId === undefined ? undefined : options.roleOf(memberId)
    if (role === undefined)
      return Response.json(
        { error: 'unknown_member', message: 'This tunnel request names no current member.' },
        { status: 403, headers: { 'cache-control': 'no-store' } },
      )
    if (READ_ONLY_METHODS.includes(request.method)) return handler(request)
    try {
      assertRemoteWrite(role, `${request.method} ${new URL(request.url).pathname}`, policy)
    } catch (error) {
      // A read-only role, or a role the policy does not name: either way, nothing is written.
      if (!(error instanceof RemoteAccessHostError)) throw error
      return Response.json(
        { error: error.code, role, message: error.message },
        { status: 403, headers: { 'cache-control': 'no-store' } },
      )
    }
    return handler(request)
  }
}

/** The grant for a role; a role the policy does not name is refused, never defaulted. */
export function remoteRoleGrant(
  role: string,
  policy: RemoteRolePolicy = DEFAULT_REMOTE_ROLES,
): RemoteRoleGrant {
  const grant = Object.hasOwn(policy, role) ? policy[role] : undefined
  if (grant === undefined)
    throw new RemoteAccessHostError(
      'unknown_role',
      `remote role ${role} is not in the policy (${Object.keys(policy).join(', ')})`,
    )
  return grant
}

/** What an app reports about the sandbox a guest's tools would run in. */
export interface GuestSandboxReport {
  /** The backend kind, e.g. `docker`, `podman`, `local`. */
  readonly backend: string
  /** Whether the backend answered a readiness check. */
  readonly ready: boolean
  /** Why it is not ready, when it is not. */
  readonly detail?: string
}

/** Backends that isolate a guest's tools from the host. */
export const CONTAINER_SANDBOX_BACKENDS: readonly string[] = ['docker', 'podman']

/**
 * Refuse a guest turn unless its tools would run in a ready container sandbox. Throws
 * {@link RemoteGuestSandboxUnavailableError}; there is no host fallback.
 */
export function assertGuestSandbox(report: GuestSandboxReport): void {
  if (!CONTAINER_SANDBOX_BACKENDS.includes(report.backend))
    throw new RemoteGuestSandboxUnavailableError(
      `a guest's tools run only in a container sandbox (${CONTAINER_SANDBOX_BACKENDS.join(' or ')}), and this app's sandbox backend is ${report.backend}`,
      report.backend,
    )
  const why = report.detail === undefined ? '' : `: ${report.detail}`
  if (!report.ready)
    throw new RemoteGuestSandboxUnavailableError(
      `the ${report.backend} sandbox for guests is not ready${why}`,
      report.backend,
    )
}
