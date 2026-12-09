import type { BrowserPairing } from './browser-pairing.js'
import { BrowserAccessError } from './errors.js'
import { createKeyedRateLimiter, type KeyedRateLimiter } from './keyed-rate-limit.js'
import {
  MINI_APP_BOOT_JS,
  miniAppHeaders,
  type MiniAppPolicyOptions,
  type MiniAppShellOptions,
  renderMiniAppShell,
} from './mini-app-page.js'
import type { BrowserSession, BrowserSessionStore } from './session-store.js'
import type { SignInLinks } from './sign-in-links.js'
import type { TelegramMiniAppSignIn } from './telegram-mini-app.js'

/** The Mini App page: the shell's app-specific parts and its policy. */
export type MiniAppPageOptions = Omit<
  MiniAppShellOptions,
  'bootScript' | 'signInPath' | 'sessionPath'
> &
  MiniAppPolicyOptions

export interface BrowserAccessOptions {
  readonly sessions: BrowserSessionStore
  /** Pairing by code; without it the pairing routes answer 404. */
  readonly pairing?: BrowserPairing
  /** Telegram Mini App sign-in; without it the Telegram routes answer 404. */
  readonly telegram?: TelegramMiniAppSignIn
  /** One-use sign-in links an owner mints with the master token; `paths.link` redeems them. */
  readonly signInLinks?: SignInLinks
  /** The Mini App page served at `<base>/telegram`; needs `telegram`. */
  readonly miniAppPage?: MiniAppPageOptions
  /** The prefix of every route and the session cookie's path, e.g. `/webchat`. Default: none. */
  readonly basePath?: string
  /** The session cookie's name. Default: `loopzero_browser_session`. */
  readonly cookieName?: string
  /**
   * Whether the pairing cookies carry `Secure`. `auto` (default): when the request is HTTPS or says
   * it came through an HTTPS proxy. The Mini App's cookie always does, since Telegram needs HTTPS.
   */
  readonly secureCookie?: boolean | 'auto'
  /** Epoch milliseconds, for a cookie's `Max-Age`; pass the clock the session store uses. */
  readonly now?: () => number
  /**
   * A coarse place for the client that sent `request` (`Lisbon, Portugal`), appended to a pairing
   * request's label as `from <place>`, so the owner approving a code and the session list show where
   * the browser connected from. `undefined` leaves the label as it is. Build it from
   * `loopzero-host/geolocation` and the request's peer address.
   */
  readonly placeOf?: (request: Request) => string | undefined
  /**
   * The address of the client that sent `request`, which the Telegram sign-in route is rate limited
   * by. Pass the peer address the app's server records (behind a proxy, the one the trusted proxy
   * names). `undefined`, or no function at all, counts the request under one shared `unknown` key,
   * so an app that cannot tell clients apart still caps the sign-in attempts it checks.
   */
  readonly clientAddressOf?: (request: Request) => string | undefined
  /**
   * The rate limit of the Telegram sign-in route, per client address (`clientAddressOf`): at most
   * `limit` attempts per `windowMs`, with at most `maxTrackedKeys` addresses remembered. A request
   * past the limit is answered 429 with `Retry-After` before its body is read. Default: 10 attempts
   * a minute, 4,096 addresses.
   */
  readonly signInRateLimit?: {
    readonly limit?: number
    readonly windowMs?: number
    readonly maxTrackedKeys?: number
  }
}

/** The sign-in rate limit when none is given: OpenClaw's Mini App route allows 10 a minute per address. */
export const DEFAULT_SIGN_IN_RATE_LIMIT = {
  limit: 10,
  windowMs: 60_000,
  maxTrackedKeys: 4096,
} as const

/** The key requests whose client address is not known share. */
const UNKNOWN_CLIENT = 'unknown'

/** The paths `createBrowserAccess` answers, spelled once for the page and the tests. */
export interface BrowserAccessPaths {
  /** `GET`: the session this browser holds (200) or 401. `DELETE`: end it. */
  readonly session: string
  /** `POST`: a new pairing code for this browser. `DELETE`: cancel it. */
  readonly pair: string
  /** `POST`: the session, once the code is approved (200), still pending (202) or gone (410). */
  readonly claim: string
  /**
   * `POST {"initData": "...", "launchTicket"?: "..."}`: sign in as a Telegram Mini App. A
   * `launchTicket` (from a launch button's URL fragment) must be spent for the signed user.
   */
  readonly telegram: string
  /** `GET`: the Mini App's boot script. */
  readonly bootScript: string
  /** `GET`: the Mini App page, the URL the bot's menu button opens. */
  readonly miniApp: string
  /** `POST {"ticket": "..."}`: sign in with a one-use link's ticket (200), or 410 when it is spent or expired. */
  readonly link: string
}

export interface BrowserAccess {
  readonly sessions: BrowserSessionStore
  readonly pairing: BrowserPairing | undefined
  readonly signInLinks: SignInLinks | undefined
  readonly paths: BrowserAccessPaths
  /** Answers the paths above, and `undefined` for every other request. */
  handle(request: Request): Promise<Response | undefined>
  /**
   * The live session the request's cookie names, or `undefined`. A state-changing request a browser
   * marks as cross-site (`Sec-Fetch-Site`) is never let in by its cookie.
   */
  sessionOf(request: Request): BrowserSession | undefined
}

const NO_STORE = { 'cache-control': 'no-store' }
const MAX_SIGN_IN_BYTES = 16_384
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { ...NO_STORE, ...headers } })

const refusal = (
  status: number,
  error: string,
  message: string,
  headers: Record<string, string> = {},
) => json(status, { error, message }, headers)

/** The value of cookie `name`, or `undefined`. */
function cookieValue(request: Request, name: string): string | undefined {
  const header = request.headers.get('cookie')
  if (header === null) return undefined
  for (const part of header.split(';')) {
    const at = part.indexOf('=')
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim()
  }
  return undefined
}

/** A request the browser says came from another site; a same-origin page sends `same-origin`. */
function isCrossSite(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site')
  return site !== null && site !== 'same-origin' && site !== 'none'
}

/** What a User-Agent names, most specific first: Edge also says Chrome, Chrome also says Safari. */
const BROWSER_MARKS: readonly (readonly [string, string])[] = [
  ['Edg/', 'Edge'],
  ['Firefox/', 'Firefox'],
  ['Chrome/', 'Chrome'],
  ['Safari/', 'Safari'],
]
const SYSTEM_MARKS: readonly (readonly [string, string])[] = [
  ['Android', 'Android'],
  ['iPhone', 'iOS'],
  ['iPad', 'iOS'],
  ['Mac OS X', 'macOS'],
  ['Windows', 'Windows'],
  ['Linux', 'Linux'],
]

/** A short, human description of a browser from its User-Agent: `Firefox on Linux`. */
export function describeBrowser(userAgent: string | null): string {
  const ua = userAgent ?? ''
  const browser = BROWSER_MARKS.find(([mark]) => ua.includes(mark))?.[1] ?? 'a browser'
  const system = SYSTEM_MARKS.find(([mark]) => ua.includes(mark))?.[1] ?? 'an unknown system'
  return `${browser} on ${system}`
}

/** What the route handlers share: the options, the paths and the cookies they set. */
interface AccessContext {
  readonly options: BrowserAccessOptions
  readonly sessions: BrowserSessionStore
  readonly paths: BrowserAccessPaths
  /** Where the session cookie is scoped: `basePath`, or `/`. */
  readonly cookiePath: string
  readonly cookieName: string
  readonly pairingCookie: string
  readonly now: () => number
  readonly signInLimiter: KeyedRateLimiter
  /** The Mini App page, rendered once; `undefined` when the app serves none. */
  readonly shell: string | undefined
}

function secureFor(ctx: AccessContext, request: Request): boolean {
  const setting = ctx.options.secureCookie ?? 'auto'
  if (setting !== 'auto') return setting
  return (
    new URL(request.url).protocol === 'https:' ||
    request.headers.get('x-forwarded-proto') === 'https'
  )
}

function setCookie(
  name: string,
  value: string,
  path: string,
  maxAgeSeconds: number,
  secure: boolean,
): string {
  return [
    `${name}=${value}`,
    `Path=${path}`,
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    'HttpOnly',
    'SameSite=Strict',
    ...(secure ? ['Secure'] : []),
  ].join('; ')
}

function sessionCookie(
  ctx: AccessContext,
  credential: string,
  session: BrowserSession,
  secure: boolean,
): string {
  return setCookie(
    ctx.cookieName,
    credential,
    ctx.cookiePath,
    (session.expiresAt - ctx.now()) / 1000,
    secure,
  )
}

function sessionOf(ctx: AccessContext, request: Request): BrowserSession | undefined {
  if (!SAFE_METHODS.has(request.method) && isCrossSite(request)) return undefined
  const credential = cookieValue(request, ctx.cookieName)
  return credential === undefined ? undefined : ctx.sessions.verify(credential)
}

/** How a browser is named in the owner's list: `Firefox on Linux`, with its place when known. */
function browserLabel(ctx: AccessContext, request: Request): string {
  const place = ctx.options.placeOf?.(request)
  const browser = describeBrowser(request.headers.get('user-agent'))
  return place === undefined ? browser : `${browser} from ${place}`
}

function startPairing(ctx: AccessContext, request: Request, active: BrowserPairing): Response {
  const held = cookieValue(request, ctx.pairingCookie)
  if (held !== undefined) active.cancel(held)
  try {
    const started = active.request(browserLabel(ctx, request))
    return json(
      201,
      { code: started.code, expiresAt: started.expiresAt },
      {
        'set-cookie': setCookie(
          ctx.pairingCookie,
          started.requestId,
          ctx.paths.pair,
          (started.expiresAt - ctx.now()) / 1000,
          secureFor(ctx, request),
        ),
      },
    )
  } catch (error) {
    if (!(error instanceof BrowserAccessError)) throw error
    if (error.code === 'rate_limited')
      return refusal(429, error.code, 'Too many pairing requests; wait a minute and try again.', {
        'retry-after': String(Math.ceil((error.retryAfterMs ?? 60_000) / 1000)),
      })
    if (error.code === 'too_many_pending')
      return refusal(
        429,
        error.code,
        'Too many browsers are waiting to be paired; try again later.',
      )
    throw error
  }
}

async function claimPairing(
  ctx: AccessContext,
  request: Request,
  active: BrowserPairing,
): Promise<Response> {
  const held = cookieValue(request, ctx.pairingCookie)
  if (held === undefined) return refusal(400, 'no_request', 'This browser has no pairing request.')
  const claimed = await active.claim(held)
  if (claimed.status === 'pending')
    return json(202, { status: 'pending', expiresAt: claimed.expiresAt })
  if (claimed.status !== 'approved')
    return refusal(410, claimed.status, 'The code expired or was cancelled; ask for a new one.')
  // One Set-Cookie per response: the request cookie is left to its own short Max-Age, and the
  // request it names no longer exists.
  return json(
    200,
    { status: 'approved', expiresAt: claimed.session.expiresAt },
    {
      'set-cookie': sessionCookie(
        ctx,
        claimed.credential,
        claimed.session,
        secureFor(ctx, request),
      ),
    },
  )
}

/** Counted per client address before the body is read; `undefined` while the address may go on. */
function signInRefused(ctx: AccessContext, request: Request, retry: string): Response | undefined {
  const address = ctx.options.clientAddressOf?.(request) ?? UNKNOWN_CLIENT
  const decision = ctx.signInLimiter.take(address === '' ? UNKNOWN_CLIENT : address)
  if (decision.allowed) return undefined
  const retryAfterSeconds = Math.ceil(decision.retryAfterMs / 1000)
  return json(
    429,
    {
      error: 'rate_limited',
      message: `Too many sign-in attempts; wait and ${retry}.`,
      retryAfterSeconds,
    },
    { 'retry-after': String(retryAfterSeconds) },
  )
}

/** A sign-in body as JSON, or the refusal for one too large or not JSON (`expected` names its shape). */
async function signInBody(
  request: Request,
  expected: string,
): Promise<{ readonly body: Record<string, unknown> | null } | Response> {
  const length = Number(request.headers.get('content-length') ?? 0)
  if (length > MAX_SIGN_IN_BYTES) return refusal(413, 'too_large', 'The sign-in body is too large.')
  const text = await request.text()
  if (text.length > MAX_SIGN_IN_BYTES)
    return refusal(413, 'too_large', 'The sign-in body is too large.')
  try {
    return { body: JSON.parse(text) as Record<string, unknown> | null }
  } catch {
    return refusal(400, 'malformed', expected)
  }
}

/** Why a Telegram sign-in was refused, as the panel shows it. */
function telegramRefusal(reason: string, userId: string | undefined): Response {
  if (reason === 'not_owner')
    return refusal(
      403,
      'not_owner',
      `Restricted to the owner. Add telegram:${userId ?? '?'} to the owner list to open the panel.`,
    )
  if (reason.startsWith('launch_ticket_'))
    return refusal(
      401,
      reason,
      'This launch link is used up or expired; ask the bot for a new one.',
    )
  return refusal(
    401,
    reason,
    'Telegram sign-in was refused; close the panel and open it again from the bot.',
  )
}

async function signInTelegram(
  ctx: AccessContext,
  request: Request,
  active: TelegramMiniAppSignIn,
): Promise<Response> {
  // Counted before the body is read, so a flood costs no parsing and no signature check.
  const limited = signInRefused(ctx, request, 'open the panel again')
  if (limited !== undefined) return limited
  const read = await signInBody(request, 'Expected a JSON body with "initData".')
  if (read instanceof Response) return read
  const initData = read.body?.initData
  const launchTicket = read.body?.launchTicket
  if (typeof initData !== 'string')
    return refusal(400, 'malformed', 'Expected a JSON body with "initData".')
  if (launchTicket !== undefined && typeof launchTicket !== 'string')
    return refusal(400, 'malformed', '"launchTicket" must be a string when present.')
  const result = await active.signIn(initData, launchTicket)
  if (!result.ok) return telegramRefusal(result.reason, result.userId)
  return json(
    200,
    { status: 'signed_in', expiresAt: result.session.expiresAt },
    { 'set-cookie': sessionCookie(ctx, result.credential, result.session, true) },
  )
}

async function signInWithLink(
  ctx: AccessContext,
  request: Request,
  active: SignInLinks,
): Promise<Response> {
  const limited = signInRefused(ctx, request, 'try again')
  if (limited !== undefined) return limited
  const read = await signInBody(request, 'Expected a JSON body with "ticket".')
  if (read instanceof Response) return read
  const ticket = read.body?.ticket
  if (typeof ticket !== 'string')
    return refusal(400, 'malformed', 'Expected a JSON body with "ticket".')
  const result = await active.redeem(ticket, `${browserLabel(ctx, request)}, by sign-in link`)
  if (!result.ok)
    return refusal(
      410,
      result.reason,
      'This sign-in link is used up or expired; ask the owner for a new one.',
    )
  return json(
    200,
    { status: 'signed_in', expiresAt: result.session.expiresAt },
    {
      'set-cookie': sessionCookie(ctx, result.credential, result.session, secureFor(ctx, request)),
    },
  )
}

function linkRoute(ctx: AccessContext, request: Request): Response | Promise<Response> {
  const active = ctx.options.signInLinks
  if (active === undefined) return refusal(404, 'off', 'Sign-in links are off.')
  if (request.method !== 'POST') return refusal(405, 'method', 'Use POST.', { allow: 'POST' })
  return signInWithLink(ctx, request, active)
}

async function sessionRoute(ctx: AccessContext, request: Request): Promise<Response> {
  const session = sessionOf(ctx, request)
  if (request.method === 'GET' || request.method === 'HEAD') {
    return session === undefined
      ? refusal(401, 'no_session', 'This browser holds no session.')
      : json(200, { kind: session.kind, expiresAt: session.expiresAt })
  }
  if (request.method !== 'DELETE')
    return refusal(405, 'method', 'Use GET or DELETE.', { allow: 'GET, DELETE' })
  if (session !== undefined) await ctx.sessions.revoke(session.id)
  return new Response(null, {
    status: 204,
    headers: {
      ...NO_STORE,
      'set-cookie': setCookie(ctx.cookieName, '', ctx.cookiePath, 0, secureFor(ctx, request)),
    },
  })
}

function pairingRoute(
  ctx: AccessContext,
  request: Request,
  pathname: string,
): Response | Promise<Response> {
  const pairing = ctx.options.pairing
  if (pairing === undefined) return refusal(404, 'off', 'Browser pairing is off.')
  if (pathname === ctx.paths.claim) {
    return request.method === 'POST'
      ? claimPairing(ctx, request, pairing)
      : refusal(405, 'method', 'Use POST.', { allow: 'POST' })
  }
  if (request.method === 'POST') return startPairing(ctx, request, pairing)
  if (request.method !== 'DELETE')
    return refusal(405, 'method', 'Use POST or DELETE.', { allow: 'POST, DELETE' })
  const held = cookieValue(request, ctx.pairingCookie)
  if (held !== undefined) pairing.cancel(held)
  return new Response(null, { status: 204, headers: NO_STORE })
}

function telegramRoute(
  ctx: AccessContext,
  request: Request,
  pathname: string,
): Response | Promise<Response> {
  const telegram = ctx.options.telegram
  if (telegram === undefined) return refusal(404, 'off', 'The Telegram Mini App is off.')
  if (pathname === ctx.paths.telegram) {
    return request.method === 'POST'
      ? signInTelegram(ctx, request, telegram)
      : refusal(405, 'method', 'Use POST.', { allow: 'POST' })
  }
  if (request.method !== 'GET' && request.method !== 'HEAD')
    return refusal(405, 'method', 'Use GET.', { allow: 'GET' })
  if (pathname === ctx.paths.bootScript) {
    return new Response(MINI_APP_BOOT_JS, {
      headers: {
        'content-type': 'text/javascript; charset=utf-8',
        'x-content-type-options': 'nosniff',
        ...NO_STORE,
      },
    })
  }
  if (ctx.shell === undefined) return refusal(404, 'off', 'This app serves no Mini App page.')
  return new Response(ctx.shell, { headers: miniAppHeaders(ctx.options.miniAppPage) })
}

async function handleAccess(ctx: AccessContext, request: Request): Promise<Response | undefined> {
  const { pathname } = new URL(request.url)
  const { paths } = ctx
  if (!(Object.values(paths) as string[]).includes(pathname)) return undefined
  if (!SAFE_METHODS.has(request.method) && isCrossSite(request))
    return refusal(403, 'cross_site', 'A request from another site is refused.')
  if (pathname === paths.session) return sessionRoute(ctx, request)
  if (pathname === paths.pair || pathname === paths.claim)
    return pairingRoute(ctx, request, pathname)
  if (pathname === paths.link) return linkRoute(ctx, request)
  return telegramRoute(ctx, request, pathname)
}

/** `basePath` and `cookieName`, checked; a bad one throws `invalid_option`. */
function checkedNames(options: BrowserAccessOptions): { base: string; cookieName: string } {
  const base = options.basePath ?? ''
  if (base !== '' && (!base.startsWith('/') || base.endsWith('/'))) {
    throw new BrowserAccessError(
      'invalid_option',
      'basePath must start with "/" and not end with one (or be empty)',
    )
  }
  if (options.miniAppPage !== undefined && options.telegram === undefined) {
    throw new BrowserAccessError('invalid_option', 'miniAppPage needs telegram')
  }
  const cookieName = options.cookieName ?? 'loopzero_browser_session'
  if (!/^\w+$/.test(cookieName))
    throw new BrowserAccessError('invalid_option', 'cookieName must be letters, digits and "_"')
  return { base, cookieName }
}

function signInLimiterFor(options: BrowserAccessOptions, now: () => number): KeyedRateLimiter {
  const limits = options.signInRateLimit
  return createKeyedRateLimiter({
    limit: limits?.limit ?? DEFAULT_SIGN_IN_RATE_LIMIT.limit,
    windowMs: limits?.windowMs ?? DEFAULT_SIGN_IN_RATE_LIMIT.windowMs,
    maxTrackedKeys: limits?.maxTrackedKeys ?? DEFAULT_SIGN_IN_RATE_LIMIT.maxTrackedKeys,
    now,
  })
}

/**
 * The HTTP side of browser access: pairing by code, Telegram Mini App sign-in, one-use sign-in
 * links, and the session cookie all three issue. The cookie is `HttpOnly` and `SameSite=Strict`,
 * scoped to `basePath`, and holds a session credential, never the app's master token. Mount `handle`
 * ahead of the app's routes and accept `sessionOf(request)` wherever the master token is accepted.
 */
export function createBrowserAccess(options: BrowserAccessOptions): BrowserAccess {
  const { base, cookieName } = checkedNames(options)
  const paths: BrowserAccessPaths = {
    session: `${base}/access/session`,
    pair: `${base}/access/pair`,
    claim: `${base}/access/pair/claim`,
    telegram: `${base}/access/telegram`,
    bootScript: `${base}/access/mini-app.js`,
    miniApp: `${base}/telegram`,
    link: `${base}/access/link`,
  }
  const now = options.now ?? Date.now
  const ctx: AccessContext = {
    options,
    sessions: options.sessions,
    paths,
    cookiePath: base === '' ? '/' : base,
    cookieName,
    pairingCookie: `${cookieName}_pairing`,
    now,
    signInLimiter: signInLimiterFor(options, now),
    shell:
      options.miniAppPage === undefined
        ? undefined
        : renderMiniAppShell({
            ...options.miniAppPage,
            bootScript: paths.bootScript,
            signInPath: paths.telegram,
            sessionPath: paths.session,
          }),
  }
  return {
    sessions: options.sessions,
    pairing: options.pairing,
    signInLinks: options.signInLinks,
    paths,
    handle: (request) => handleAccess(ctx, request),
    sessionOf: (request) => sessionOf(ctx, request),
  }
}
