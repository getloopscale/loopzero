/**
 * `loopzero-host/remote-access`: put a `loopzero-remote` tunnel in front of an app's HTTP server.
 *
 * - Ingress: each tunnel stream becomes a connection on the app's own `http.Server`, labelled
 *   `remote:<member id>`, so the app's peer header tells tunnel traffic from local traffic.
 * - Roles: what an operator, a guest and a node may do, and the guest's container-sandbox check
 *   (refused with a typed error, never run on the host instead).
 * - An owner route to invite, approve, deny, remove, rebind and unlink.
 *
 * Needs the optional peer `loopzero-remote`.
 */
export { remoteAccessAdminRoute } from './admin-route.js'
export type { RemoteAccessAdminOptions } from './admin-route.js'
export { RemoteAccessHostError, RemoteGuestSandboxUnavailableError } from './errors.js'
export type { RemoteAccessHostErrorCode } from './errors.js'
export { remoteIngress } from './ingress.js'
export type { ConnectionSink } from './ingress.js'
export {
  CONTAINER_SANDBOX_BACKENDS,
  DEFAULT_REMOTE_ROLES,
  REMOTE_PEER_PREFIX,
  assertGuestSandbox,
  isLocalPeer,
  isRemotePeer,
  remoteMemberIdOf,
  remoteRoleGrant,
} from './policy.js'
export type { GuestSandboxReport, RemoteRoleGrant, RemoteRolePolicy } from './policy.js'
