/**
 * `loopzero-host/portals`: show an owner's dev server in the owner's browser, behind authentication.
 *
 * - `createPortalService`: one listener per portal, forwarding HTTP (streamed) and WebSocket upgrades
 *   to a loopback port in an allowlist or to a target the operator named. Nothing passes without the
 *   portal's cookie (bought with a one-time sign-in ticket) or the app's own credential.
 * - `portalAdminRoute`: list, open and close over HTTP for a CLI holding the app's token.
 * - `portalLaunchRoute`: send a browser that is signed in to the app into a portal.
 * - `createPortalTool`: the `portal` tool for an owner-only agent.
 */
export { PortalError } from './errors.js'
export type { PortalErrorCode } from './errors.js'
export { describePortAllowlist, parsePortAllowlist, portAllowed } from './allowlist.js'
export type { PortRange } from './allowlist.js'
export { createPortalService, PORTAL_TICKET_PARAM } from './portal-service.js'
export type {
  OpenedPortal,
  OpenPortalInput,
  PortalExposure,
  PortalService,
  PortalServiceOptions,
  PortalSummary,
  PortalTarget,
} from './portal-service.js'
export { portalAdminRoute, portalLaunchRoute } from './routes.js'
export type { PortalRouteOptions } from './routes.js'
export { createPortalTool } from './portal-tool.js'
export type { PortalToolOptions } from './portal-tool.js'
