import type { CustomTool } from 'loopzero-sdk'
import type { BrowserAccess } from 'loopzero-host/browser-access'
import {
  createPortalService,
  createPortalTool,
  describePortAllowlist,
  parsePortAllowlist,
  PortalError,
  portalAdminRoute,
  portalLaunchRoute,
  type PortalService,
} from 'loopzero-host/portals'
import { bearerCheck } from 'loopzero-http/guards'

import { describeError, LoopClawConfigError } from '../control-plane/errors.js'
import type { HttpHandler, PartialHandler } from '../control-plane/http-dispatch.js'
import { WEBCHAT_ROUTE } from '../webchat/paths.js'

type Env = Readonly<Record<string, string | undefined>>

/** Where the owner lists, opens and closes portals, behind the control token (`loopclaw portals`). */
export const PORTALS_PATH = '/control/portals'
/** Under `/webchat`, so a paired browser's session cookie reaches it: `GET <path>/<id>` opens a portal. */
export const PORTAL_LAUNCH_PATH = `${WEBCHAT_ROUTE}/portals`

/** LoopClaw's portals: the framework's service, and what the owner is told may be opened. */
export interface LoopClawPortals {
  readonly service: PortalService
  readonly allowed: string
}

/** `name=url,name=url`: the operator's named targets. */
function parseTargets(value: string): Record<string, string> {
  const targets: Record<string, string> = {}
  for (const item of value.split(',').map((part) => part.trim()).filter((part) => part !== '')) {
    const at = item.indexOf('=')
    if (at <= 0)
      throw new LoopClawConfigError('LOOPCLAW_PORTAL_TARGETS must be name=http://host:port, separated by commas', {
        variable: 'LOOPCLAW_PORTAL_TARGETS',
      })
    targets[item.slice(0, at).trim()] = item.slice(at + 1).trim()
  }
  return targets
}

/**
 * Portals (OC-147), or `undefined` while `LOOPCLAW_PORTALS` is unset. `LOOPCLAW_PORTALS` is the
 * allowlist of loopback ports (`5173,3000-3010`); `LOOPCLAW_PORTAL_TARGETS` adds named origins
 * (`web=http://devbox.lan:3000`); `LOOPCLAW_PORTAL_HOST` is the host written in portal links. A portal
 * listens on the control plane's own bind address, and the control token is the credential it
 * accepts beside its sign-in cookie, so portals need `LOOPCLAW_CONTROL_TOKEN`. Read at start.
 */
export function openPortals(
  env: Env,
  control: { readonly host: string; readonly port: number; readonly token: string | undefined },
  log: (line: string) => void,
): LoopClawPortals | undefined {
  const spec = (env.LOOPCLAW_PORTALS ?? '').trim()
  if (spec === '') return undefined
  if (control.token === undefined)
    throw new LoopClawConfigError('LOOPCLAW_PORTALS needs LOOPCLAW_CONTROL_TOKEN: only the owner opens portals', {
      variable: 'LOOPCLAW_CONTROL_TOKEN',
    })
  const accepts = bearerCheck(control.token)
  const publicHost = (env.LOOPCLAW_PORTAL_HOST ?? '').trim()
  try {
    const ports = parsePortAllowlist(spec)
    const targets = parseTargets(env.LOOPCLAW_PORTAL_TARGETS ?? '')
    const service = createPortalService({
      ports,
      targets,
      bindHost: control.host,
      ...(publicHost === '' ? {} : { publicHost }),
      reservedPorts: [control.port],
      authorize: (headers) => accepts(headers.authorization),
      log: (line) => log(`loopclaw: ${line}`),
    })
    const names = Object.keys(targets)
    return {
      service,
      allowed: `loopback ports ${describePortAllowlist(ports)}${names.length === 0 ? '' : `; targets ${names.join(', ')}`}`,
    }
  } catch (error) {
    if (!(error instanceof PortalError)) throw error
    throw new LoopClawConfigError(`LOOPCLAW_PORTALS: ${describeError(error)}`, { variable: 'LOOPCLAW_PORTALS' })
  }
}

/** The `portal` tool for the owner's `/control` agent; none while portals are off. */
export function portalTools(portals: LoopClawPortals | undefined): CustomTool[] {
  return portals === undefined ? [] : [createPortalTool({ service: portals.service, allowed: portals.allowed })]
}

/** `/control/portals` ahead of `next`, behind the control token; `next` alone while portals are off. */
export function portalsFirst(
  token: string | undefined,
  portals: LoopClawPortals | undefined,
  next: PartialHandler | undefined,
): PartialHandler | undefined {
  if (token === undefined || portals === undefined) return next
  const accepts = bearerCheck(token)
  const admin = portalAdminRoute(portals.service, {
    path: PORTALS_PATH,
    authorize: (request) => accepts(request.headers.get('authorization') ?? undefined),
  })
  return async (request) => (await admin(request)) ?? next?.(request)
}

/**
 * `/webchat/portals/<id>` ahead of WebChat: a browser holding a paired session, or a request with the
 * control token, is sent into the portal with a fresh one-time link. Without WebChat, nothing.
 */
export function withPortalLaunch(
  webchat: HttpHandler | undefined,
  portals: LoopClawPortals | undefined,
  access: BrowserAccess | undefined,
  token: string | undefined,
): HttpHandler | undefined {
  if (webchat === undefined || portals === undefined || token === undefined) return webchat
  const accepts = bearerCheck(token)
  const launch = portalLaunchRoute(portals.service, {
    path: PORTAL_LAUNCH_PATH,
    authorize: (request) =>
      accepts(request.headers.get('authorization') ?? undefined) || access?.sessionOf(request) !== undefined,
  })
  return async (request) => (await launch(request)) ?? webchat(request)
}
