import type { PlatformName } from 'loopzero-gateway'

import { readCappedBody } from '../http-body.js'

/** One webhook route: what it answers, and the methods it takes. */
export interface WebhookRoute {
  readonly methods: readonly string[]
  readonly handle: (request: Request) => Promise<Response>
}

export interface WebhookRouterOptions {
  /**
   * Every `/webhooks/<platform>[/<account>]` that is not one of `named`: the gateway's webhook
   * handler (`ChannelAssistant.router`), which answers 404 for an unknown platform, 503 before it
   * starts, 405, 413 and 500 itself.
   */
  readonly channels: (request: Request) => Promise<Response>
  /** Where a route that throws, or a body that cannot be read, is written. Mask it before it leaves. */
  readonly write: (line: string) => void
  /**
   * A route per signed trigger, at `/hooks/<name>` (a lower-case letter, then up to 31 of a-z, 0-9
   * or -); a name with no route answers 404. A trigger route answers 503 itself.
   */
  readonly triggers?: ReadonlyMap<string, WebhookRoute>
  /**
   * Routes at `/webhooks/<name>` that are not gateway platforms (a phone-call webhook, say); they
   * take precedence over a platform of the same name and have no accounts.
   */
  readonly named?: ReadonlyMap<string, WebhookRoute>
  /** The largest body a trigger or named route is handed. Default `WEBHOOK_MAX_BODY_BYTES`. */
  readonly maxBodyBytes?: number
}

/** The default body cap of `createWebhookRouter`: 1 MiB, far above any provider's message. */
export const WEBHOOK_MAX_BODY_BYTES = 1_048_576

const WEBHOOK_PREFIX = '/webhooks/'
const PLATFORM_SEGMENT = /^[a-z_]+$/
const ACCOUNT_SEGMENT = /^[a-z0-9_]+$/
const TRIGGER_PATH = /^\/hooks\/([a-z][a-z0-9-]{0,31})$/

function pathOf(url: URL): string {
  return url.pathname.replace(/(.)\/$/, '$1')
}

/**
 * `/webhooks/<platform>` or `/webhooks/<platform>/<account>` read into its parts: each labelled
 * account of a webhook platform has its own path. Any other path is `undefined`.
 */
function webhookPath(
  path: string,
): { readonly name: string; readonly account?: string } | undefined {
  if (!path.startsWith(WEBHOOK_PREFIX)) return undefined
  const segments = path.slice(WEBHOOK_PREFIX.length).split('/')
  if (segments.length > 2) return undefined
  const [name, account] = [segments[0] ?? '', segments.at(1)]
  if (!PLATFORM_SEGMENT.test(name)) return undefined
  if (account === undefined) return { name }
  return ACCOUNT_SEGMENT.test(account) ? { name, account } : undefined
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * The platform `/webhooks/<platform>[/<account>]` names (a single trailing slash ignored), for the
 * `platformFor` option of `createChannelAssistant`.
 */
export function webhookPlatformOf(url: URL): PlatformName | undefined {
  return webhookPath(pathOf(url))?.name as PlatformName | undefined
}

/**
 * The labelled account `/webhooks/<platform>/<account>` names, for the `accountFor` option of
 * `createChannelAssistant`; `undefined` for the default account's `/webhooks/<platform>`.
 */
export function webhookAccountOf(url: URL): string | undefined {
  return webhookPath(pathOf(url))?.account
}

function answer(status: number): Response {
  return new Response(null, { status })
}

/**
 * 413, closing the connection: the body was abandoned mid-stream, and a client that reused the
 * connection would otherwise find it reset under its next request.
 */
function tooLarge(): Response {
  return new Response(null, { status: 413, headers: { connection: 'close' } })
}

interface Resolved {
  readonly label: string
  readonly route: WebhookRoute
}

/** A trigger's route (`/hooks/<name>`), labelled `trigger <name>` in what the router writes. */
function resolveTrigger(
  path: string,
  request: Request,
  triggers: ReadonlyMap<string, WebhookRoute> | undefined,
): Resolved | Response | undefined {
  const name = TRIGGER_PATH.exec(path)?.[1]
  if (name === undefined) return path.startsWith('/hooks/') ? answer(404) : undefined
  const route = triggers?.get(name)
  if (route === undefined) return answer(404)
  if (!route.methods.includes(request.method)) return answer(405)
  return { label: `trigger ${name}`, route }
}

/** The route a request names, or the status that answers it before any route runs; a gateway platform is `undefined`. */
function resolveRoute(
  request: Request,
  options: WebhookRouterOptions,
): Resolved | Response | undefined {
  const path = pathOf(new URL(request.url))
  const trigger = resolveTrigger(path, request, options.triggers)
  if (trigger !== undefined) return trigger
  const webhook = webhookPath(path)
  if (webhook === undefined) return answer(404)
  const named = options.named?.get(webhook.name)
  if (named === undefined) return undefined
  // A named route has no accounts.
  if (webhook.account !== undefined) return answer(404)
  return named.methods.includes(request.method)
    ? { label: webhook.name, route: named }
    : answer(405)
}

/** The request rebuilt over its capped, in-memory body, or the status that refuses the body. */
async function capped(
  request: Request,
  label: string,
  limit: number,
  write: (line: string) => void,
): Promise<Request | Response> {
  if (request.body === null) return request
  let read
  try {
    read = await readCappedBody(request, limit)
  } catch (error) {
    // The client went away or sent a broken body: its request, not a defect of ours.
    write(`${label}: request body could not be read: ${describe(error)}`)
    return answer(400)
  }
  if (!read.ok) return tooLarge()
  // The body is in memory now: the framing headers of the original no longer describe it.
  const headers = new Headers(request.headers)
  headers.delete('content-length')
  headers.delete('transfer-encoding')
  return new Request(request.url, { method: request.method, headers, body: read.body })
}

/**
 * One handler for every webhook an app serves. `/hooks/<name>` goes to a configured trigger and
 * `/webhooks/<name>` to a named route: 404 or 405 as each says, and 413 (closing the connection)
 * for a body past `maxBodyBytes`, so no route or verifier reads more. Every other
 * `/webhooks/<platform>[/<account>]` goes to `channels`, which owns the platform statuses; any other
 * path answers 404. A single trailing slash is ignored. A route that throws is written and answered
 * 500 with no body, so nothing about the failure reaches the caller.
 */
export function createWebhookRouter(
  options: WebhookRouterOptions,
): (request: Request) => Promise<Response> {
  const limit = options.maxBodyBytes ?? WEBHOOK_MAX_BODY_BYTES
  return async (request) => {
    const resolved = resolveRoute(request, options)
    if (resolved === undefined) return options.channels(request)
    if (resolved instanceof Response) return resolved
    const { label, route } = resolved
    const routed = await capped(request, label, limit, options.write)
    if (routed instanceof Response) return routed
    try {
      return await route.handle(routed)
    } catch (error) {
      options.write(`${label}: webhook failed: ${describe(error)}`)
      return answer(500)
    }
  }
}
