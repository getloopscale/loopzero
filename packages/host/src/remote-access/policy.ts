import { RemoteAccessHostError, RemoteGuestSandboxUnavailableError } from './errors.js'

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
}

/** The roles an invite may name, and what each grants. */
export type RemoteRolePolicy = Readonly<Record<string, RemoteRoleGrant>>

export const DEFAULT_REMOTE_ROLES: RemoteRolePolicy = {
  operator: { turns: 'full', worker: false },
  guest: { turns: 'sandboxed', worker: false },
  node: { turns: 'none', worker: true },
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
