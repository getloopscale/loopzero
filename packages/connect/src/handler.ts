import type { Connections } from './connections.js'
import { ConnectionProviderError } from './errors.js'

export interface ConnectHandlerOptions {
  /** Who is asking, from the app's session. `null`: nobody, and the answer is 401. */
  readonly userId: (request: Request) => string | null | Promise<string | null>
  /** Where the routes are mounted. Default `/connect`. */
  readonly basePath?: string
  /** The app's public origin, when a proxy makes it differ from the one in `request.url`. */
  readonly origin?: string
  /** Told when a provider refuses or fails. The user goes back to the app with `connect_error`. */
  readonly onError?: (error: ConnectionProviderError) => void
}

const refuse = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } }, { status })

const redirect = (location: string): Response =>
  new Response(null, {
    status: 302,
    headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  })

const nobody = () => refuse(401, 'UNAUTHORIZED', 'Sign in to connect an account.')

/** Another site sent the browser here. */
const isArriving = ({ method, headers }: Request): boolean =>
  method === 'GET' && headers.get('sec-fetch-site') === 'cross-site'

/**
 * A page of this app that opens the same address. The browser arrives from the provider's site without a
 * `SameSite=Strict` session cookie, and sends it on this second visit, which starts here.
 */
function openFromHere({ pathname, search }: URL): Response {
  const target = `${pathname}${search}`.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  const html = `<!doctype html><title>Connecting</title><meta http-equiv="refresh" content="0;url=${target}">`
  const headers = {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'",
    'referrer-policy': 'no-referrer',
  }
  return new Response(html, { headers })
}

/** The provider and the step in an address of the handler, or `undefined` for another address. */
function routeOf(pathname: string, basePath: string) {
  const path = pathname.startsWith(`${basePath}/`) ? pathname.slice(basePath.length) : ''
  const [, provider = '', step] = /^\/([^/]+)\/(start|callback)$/.exec(path) ?? []
  return provider === '' ? undefined : { provider, step }
}

/** An address of this app, whole, so that it cannot be read as another host. */
function inside(origin: string, returnTo: string): string {
  const url = URL.canParse(returnTo, origin) ? new URL(returnTo, origin) : undefined
  return url?.origin === origin ? url.href : `${origin}/`
}

/**
 * The two addresses a browser visits to connect an account:
 *
 * - `GET <base>/:provider/start?returnTo=/settings` goes to the provider's consent page.
 * - `GET <base>/:provider/callback` is where the provider returns to, the redirect URI to register there.
 *   It goes to `returnTo` with `connected=<provider>`, or `connect_error=<code>`.
 */
export function createConnectHandler(
  connections: Connections,
  options: ConnectHandlerOptions,
): (request: Request) => Promise<Response> {
  const { basePath = '/connect', onError } = options
  const back = (returnTo: string, provider: string, error?: ConnectionProviderError): Response => {
    if (error) onError?.(error)
    const url = new URL(returnTo)
    url.searchParams.set(error ? 'connect_error' : 'connected', error?.code ?? provider)
    return redirect(url.href)
  }
  return async (request) => {
    const url = new URL(request.url)
    const origin = options.origin ? new URL(options.origin).origin : url.origin
    const route = routeOf(url.pathname, basePath)
    const userId = await options.userId(request)
    if (!userId) {
      return route && isArriving(request) ? openFromHere(url) : nobody()
    }
    const known = (await connections.list(userId)).some((one) => one.provider === route?.provider)
    if (request.method !== 'GET' || route === undefined || !known) {
      return refuse(404, 'NOT_FOUND', 'No such provider or route.')
    }
    const { provider, step } = route
    const redirectUri = `${origin}${basePath}/${provider}/callback`

    if (step === 'start') {
      const returnTo = inside(origin, url.searchParams.get('returnTo') ?? '/')
      try {
        return redirect(await connections.start({ userId, provider, redirectUri, returnTo }))
      } catch (error) {
        if (error instanceof ConnectionProviderError) return back(returnTo, provider, error)
        throw error
      }
    }
    const params = url.searchParams
    const finished = await connections.finish({ userId, provider, redirectUri, params })
    if (finished === undefined) {
      return refuse(400, 'CONNECT_STATE', 'This link was used, is too old or is not yours.')
    }
    return back(finished.returnTo, provider, finished.error)
  }
}
