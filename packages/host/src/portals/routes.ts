import { PortalError, type PortalErrorCode } from './errors.js'
import type { OpenPortalInput, PortalService } from './portal-service.js'

export interface PortalRouteOptions {
  /** The route's path, e.g. `/control/portals`. */
  readonly path: string
  /** Whether the request comes from an owner. Called before anything else; a refusal is 401. */
  readonly authorize: (request: Request) => boolean
}

const NO_STORE = { 'cache-control': 'no-store' }
const MAX_BODY_BYTES = 4096
const PORTAL_ID = /^(p\d{1,5}|t-[a-z0-9][a-z0-9-]{0,31})$/

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { ...NO_STORE, ...headers } })

/** The HTTP status each refusal answers with. */
const STATUS: Readonly<Record<PortalErrorCode, number>> = {
  invalid_option: 500,
  invalid_input: 400,
  target_not_allowed: 403,
  unknown_portal: 404,
  too_many_portals: 409,
  listen_failed: 503,
}

function checkedPath(path: string): void {
  if (!path.startsWith('/') || path.endsWith('/'))
    throw new PortalError(
      'invalid_option',
      'a portal route path must start with "/" and not end with one',
    )
}

function openInput(body: unknown): OpenPortalInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw new PortalError('invalid_input', 'expected a JSON object such as {"port": 5173}')
  const { port, target, title, path } = body as Record<string, unknown>
  const optionalString = (name: string, value: unknown): string | undefined => {
    if (value === undefined) return undefined
    if (typeof value !== 'string')
      throw new PortalError('invalid_input', `${name} must be a string`)
    return value
  }
  if (port !== undefined && typeof port !== 'number')
    throw new PortalError('invalid_input', 'port must be a number')
  const named = optionalString('target', target)
  const label = optionalString('title', title)
  const at = optionalString('path', path)
  return {
    ...(port === undefined ? {} : { port }),
    ...(named === undefined ? {} : { target: named }),
    ...(label === undefined ? {} : { title: label }),
    ...(at === undefined ? {} : { path: at }),
  }
}

async function openPortal(service: PortalService, request: Request): Promise<Response> {
  const text = await request.text()
  if (text.length > MAX_BODY_BYTES) return json(413, { error: 'too_large' })
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return json(400, {
      error: 'invalid_input',
      message: 'expected a JSON body such as {"port": 5173}',
    })
  }
  try {
    return json(201, await service.open(openInput(body)))
  } catch (error) {
    if (!(error instanceof PortalError)) throw error
    return json(STATUS[error.code], { error: error.code, message: error.message })
  }
}

/**
 * The owner's side of portals over HTTP, for a CLI that holds the app's master token:
 *
 * - `GET <path>`: `{ portals }`, the open portals (no ticket);
 * - `POST <path>` with `{"port": 5173}` or `{"target": "web"}`, and optional `title` and `path`:
 *   open one, answered 201 with its sign-in link (`url`), or a refusal `{ error, message }`;
 * - `DELETE <path>/<id>`: close one.
 *
 * It answers its own paths only (`undefined` for the rest), each after `authorize`.
 */
export function portalAdminRoute(
  service: PortalService,
  options: PortalRouteOptions,
): (request: Request) => Promise<Response | undefined> {
  const { path } = options
  checkedPath(path)
  return async (request) => {
    const { pathname } = new URL(request.url)
    if (pathname !== path && !pathname.startsWith(`${path}/`)) return undefined
    if (!options.authorize(request))
      return json(401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' })
    if (pathname === path) {
      if (request.method === 'GET') return json(200, { portals: service.list() })
      if (request.method === 'POST') return openPortal(service, request)
      return json(405, { error: 'method' }, { allow: 'GET, POST' })
    }
    const id = pathname.slice(path.length + 1)
    if (!PORTAL_ID.test(id)) return json(404, { error: 'unknown_portal' })
    if (request.method !== 'DELETE') return json(405, { error: 'method' }, { allow: 'DELETE' })
    return (await service.close(id))
      ? new Response(null, { status: 204, headers: NO_STORE })
      : json(404, { error: 'unknown_portal', message: 'No open portal has that id.' })
  }
}

const SIGN_IN_REFUSED = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Sign-in needed</title></head>
<body><p>Open this link from a browser already signed in to the app.</p></body></html>
`

/**
 * `GET <path>/<id>`: send a signed-in browser into a portal. `authorize` decides who is signed in
 * (the app's browser session or its bearer token); such a request is answered 303 to a fresh
 * one-time sign-in link on the host name the browser used, so the portal never takes the app's own
 * credential. Any other request is 401; an unknown id is 404.
 */
export function portalLaunchRoute(
  service: PortalService,
  options: PortalRouteOptions,
): (request: Request) => Promise<Response | undefined> {
  const { path } = options
  checkedPath(path)
  return (request) => {
    const url = new URL(request.url)
    if (!url.pathname.startsWith(`${path}/`)) return Promise.resolve(undefined)
    const id = url.pathname.slice(path.length + 1)
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return Promise.resolve(json(405, { error: 'method' }, { allow: 'GET' }))
    if (!options.authorize(request))
      return Promise.resolve(
        new Response(SIGN_IN_REFUSED, {
          status: 401,
          headers: { ...NO_STORE, 'content-type': 'text/html; charset=utf-8' },
        }),
      )
    const link = PORTAL_ID.test(id) ? service.signInLink(id, url.hostname) : undefined
    if (link === undefined)
      return Promise.resolve(
        json(404, { error: 'unknown_portal', message: 'No open portal has that id.' }),
      )
    return Promise.resolve(
      new Response(null, {
        status: 303,
        headers: { ...NO_STORE, location: link.url, 'referrer-policy': 'no-referrer' },
      }),
    )
  }
}
