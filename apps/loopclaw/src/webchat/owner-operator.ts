import type { BrowserAccess } from 'loopzero-host/browser-access'

import { ADMIN_RPC_PATH } from '../control-plane/admin-rpc-route.js'
import { BROWSERS_PATH } from '../control-plane/browsers-route.js'
import type { HttpHandler, PartialHandler } from '../control-plane/http-dispatch.js'
import { WEBCHAT_ROUTE } from './paths.js'

/** The admin RPC as an owner's browser reaches it: under `/webchat`, where its session cookie is sent. */
export const WEBCHAT_OPERATOR_RPC = `${WEBCHAT_ROUTE}/operator/rpc`
/** The browser-access admin route (list, approve, revoke) as an owner's browser reaches it. */
export const WEBCHAT_OPERATOR_BROWSERS = `${WEBCHAT_ROUTE}/operator/browsers`

const NO_STORE = { 'cache-control': 'no-store' }

/** The control-plane path a `/webchat/operator/...` path stands for, or `undefined` for any other path. */
function controlPathOf(pathname: string): string | undefined {
  if (pathname === WEBCHAT_OPERATOR_RPC) return ADMIN_RPC_PATH
  if (pathname === WEBCHAT_OPERATOR_BROWSERS || pathname.startsWith(`${WEBCHAT_OPERATOR_BROWSERS}/`))
    return `${BROWSERS_PATH}${pathname.slice(WEBCHAT_OPERATOR_BROWSERS.length)}`
  return undefined
}

/**
 * The operator pages for an owner's browser session (getloopscale/loopzero#55): a browser that holds a
 * session (paired by an owner, signed in by a `loopclaw open` link, or a Telegram Mini App of an
 * owner) calls the admin RPC and the browsers route under `/webchat/operator/`, and the server makes
 * the call with the control token, which never reaches the browser. The WebChat token does not open
 * these routes: it may be handed to someone to chat. A state-changing call another site makes is
 * refused, since `sessionOf` ignores the cookie then. Every other request goes to `webchat`, and
 * with WebChat off (`undefined`) there is no page and no cookie, so nothing is added.
 */
export function withOwnerOperator(
  access: BrowserAccess | undefined,
  controlToken: string | undefined,
  control: PartialHandler | undefined,
  webchat: HttpHandler | undefined,
): HttpHandler | undefined {
  if (webchat === undefined) return undefined
  const next = webchat
  return async (request) => {
    const target = controlPathOf(new URL(request.url).pathname)
    if (target === undefined) return next(request)
    if (controlToken === undefined || control === undefined || access === undefined)
      return Response.json(
        { error: 'off', message: 'The operator pages need LOOPCLAW_CONTROL_TOKEN and LOOPCLAW_STATE_DIR.' },
        { status: 404, headers: NO_STORE },
      )
    if (access.sessionOf(request) === undefined)
      return Response.json(
        { error: 'unauthorized', message: 'Sign this browser in as the owner: run loopclaw open.' },
        { status: 401, headers: NO_STORE },
      )
    const headers = new Headers(request.headers)
    headers.delete('cookie')
    headers.set('authorization', `Bearer ${controlToken}`)
    const hasBody = request.method !== 'GET' && request.method !== 'HEAD'
    const forwarded = new Request(new URL(target, request.url), {
      method: request.method,
      headers,
      ...(hasBody ? { body: await request.arrayBuffer() } : {}),
    })
    return (await control(forwarded)) ?? Response.json({ error: 'not_found' }, { status: 404, headers: NO_STORE })
  }
}
