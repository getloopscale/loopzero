import type { BrowserAccess } from './routes.js'

export interface BrowserAccessAdminOptions {
  /** The route's path, e.g. `/control/browsers`. */
  readonly path: string
  /**
   * Whether the request comes from an owner: the app's master-token check, never a browser
   * session. Called before anything else; a refusal is 401.
   */
  readonly authorize: (request: Request) => boolean
}

const NO_STORE = { 'cache-control': 'no-store' }
const SESSION_ID = /^[0-9a-f]{12}$/
const MAX_BODY_BYTES = 1024

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { ...NO_STORE, ...headers } })

/** How each refused approval answers: the status and what the owner is told. */
const APPROVAL_REFUSALS = {
  unknown_code: [404, 'No browser is waiting with that code.'],
  expired: [410, 'That code expired; ask the browser for a new one.'],
  already_used: [409, 'That code was already approved.'],
  rate_limited: [429, 'Too many wrong codes; wait a minute.'],
} as const

/** `POST <path>/approve`: approve the pairing code in the body. */
async function approve(access: BrowserAccess, request: Request): Promise<Response> {
  if (request.method !== 'POST') return json(405, { error: 'method' }, { allow: 'POST' })
  if (access.pairing === undefined)
    return json(404, { error: 'off', message: 'Browser pairing is off.' })
  const text = await request.text()
  if (text.length > MAX_BODY_BYTES) return json(413, { error: 'too_large' })
  let code: unknown
  try {
    code = (JSON.parse(text) as { code?: unknown } | null)?.code
  } catch {
    return json(400, { error: 'malformed', message: 'Expected {"code": "ABCD-EFGH"}.' })
  }
  if (typeof code !== 'string' || code.length > 32)
    return json(400, { error: 'malformed', message: 'Expected {"code": "ABCD-EFGH"}.' })
  const result = access.pairing.approve(code)
  if (result.ok) return json(200, { approved: true, label: result.label })
  const [status, message] = APPROVAL_REFUSALS[result.reason]
  return json(
    status,
    { error: result.reason, message },
    result.retryAfterMs === undefined
      ? {}
      : { 'retry-after': String(Math.ceil(result.retryAfterMs / 1000)) },
  )
}

/**
 * The owner's side of browser access over HTTP, for a CLI that holds the app's master token:
 *
 * - `GET <path>`: `{ sessions, pending }`, the live browser sessions and the pairing requests waiting;
 * - `POST <path>/approve` with `{"code": "ABCD-EFGH"}`: approve a pairing code;
 * - `POST <path>/link`: `{ ticket, expiresAt }`, a one-use sign-in ticket for `paths.link`;
 * - `DELETE <path>/<session id>`: revoke a session.
 *
 * It answers its own paths only (`undefined` for the rest). Every request passes `authorize`
 * first, so a browser session can never approve another browser.
 */
export function browserAccessAdminRoute(
  access: BrowserAccess,
  options: BrowserAccessAdminOptions,
): (request: Request) => Promise<Response | undefined> {
  const { path } = options
  const approvePath = `${path}/approve`
  return async (request) => {
    const { pathname } = new URL(request.url)
    if (pathname !== path && !pathname.startsWith(`${path}/`)) return undefined
    if (!options.authorize(request))
      return json(401, { error: 'unauthorized' }, { 'www-authenticate': 'Bearer' })
    if (pathname === path) {
      if (request.method !== 'GET') return json(405, { error: 'method' }, { allow: 'GET' })
      return json(200, {
        sessions: access.sessions.list(),
        pending: access.pairing?.pending() ?? [],
      })
    }
    if (pathname === approvePath) return approve(access, request)
    if (pathname === `${path}/link`) {
      if (request.method !== 'POST') return json(405, { error: 'method' }, { allow: 'POST' })
      if (access.signInLinks === undefined)
        return json(404, { error: 'off', message: 'Sign-in links are off.' })
      return json(201, access.signInLinks.issue())
    }
    const id = pathname.slice(path.length + 1)
    if (!SESSION_ID.test(id)) return json(404, { error: 'not_found' })
    if (request.method !== 'DELETE') return json(405, { error: 'method' }, { allow: 'DELETE' })
    return (await access.sessions.revoke(id))
      ? new Response(null, { status: 204, headers: NO_STORE })
      : json(404, { error: 'not_found', message: 'No live browser session has that id.' })
  }
}
