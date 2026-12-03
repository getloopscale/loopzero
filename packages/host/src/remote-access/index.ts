/**
 * `loopzero-host/remote-access`: put a `loopzero-remote` tunnel in front of an app's HTTP server.
 *
 * - Ingress: each tunnel stream becomes a connection on the app's own `http.Server`, labelled
 *   `remote:<member id>`, so the app's peer header tells tunnel traffic from local traffic.
 * - Roles: what an operator, a guest, a node and a viewer may do, the guest's container-sandbox
 *   check (refused with a typed error, never run on the host instead), and the read-only guard that
 *   refuses a viewer every write before the app sees it.
 * - An owner route to invite, approve, deny, remove, rebind and unlink.
 * - A conversation feed and a read-only watch route, for members who may watch the shared turns.
 *
 * Needs the optional peer `loopzero-remote`.
 */
export { remoteAccessAdminRoute } from './admin-route.js'
export type { RemoteAccessAdminOptions } from './admin-route.js'
export {
  RemoteAccessHostError,
  RemoteGuestSandboxUnavailableError,
  RemoteReadOnlyError,
} from './errors.js'
export { createConversationFeed } from './conversation-feed.js'
export type {
  ConversationEntry,
  ConversationFeed,
  ConversationFeedOptions,
  FeedOutcome,
  FeedRunner,
  FeedSessions,
} from './conversation-feed.js'
export { remoteWatchRoute, watchPageHtml } from './watch-route.js'
export type { RemoteWatchRouteOptions } from './watch-route.js'
export type { RemoteAccessHostErrorCode } from './errors.js'
export { remoteIngress } from './ingress.js'
export type { ConnectionSink } from './ingress.js'
export {
  CONTAINER_SANDBOX_BACKENDS,
  DEFAULT_REMOTE_ROLES,
  READ_ONLY_METHODS,
  REMOTE_PEER_PREFIX,
  assertGuestSandbox,
  assertRemoteWrite,
  isLocalPeer,
  isRemotePeer,
  remoteMemberIdOf,
  remoteReadOnlyGuard,
  remoteRoleGrant,
} from './policy.js'
export type {
  GuestSandboxReport,
  RemoteReadOnlyGuardOptions,
  RemoteRoleGrant,
  RemoteRolePolicy,
} from './policy.js'
