import { createHash, timingSafeEqual } from 'node:crypto'

import { readJsonBody } from '../http-body.js'
import { withoutTrailingSlashes } from '../url-text.js'

import { SessionShareError } from './share-error.js'
import type { SessionShareStore, SharedSession } from './share-store.js'
import { parseSessionSnapshot, type SnapshotLimits } from './snapshot.js'
import { TRANSCRIPT_CSS, transcriptPageHtml } from './transcript-page.js'

export interface SessionShareRoutesOptions {
  readonly store: SessionShareStore
  /** Where the read-only pages live: `GET <sharePath>/<id>`. Default: `/share`. */
  readonly sharePath?: string
  /**
   * The receiving and catalog endpoint: `POST <apiPath>` takes a snapshot, `GET <apiPath>` lists
   * the live shares, `GET|DELETE <apiPath>/<id>` reads or revokes one. Default:
   * `/api/v1/shared-sessions`. Answers 404 without `apiToken`.
   */
  readonly apiPath?: string
  /** The bearer token every API request carries. At least 16 characters. Absent: no API. */
  readonly apiToken?: string
  /** How long a received snapshot is kept, in milliseconds. Default: 7 days. */
  readonly receiveTtlMs?: number
  /** The most bytes a posted snapshot may hold; more is 413. Default: 262144. */
  readonly maxBodyBytes?: number
  /** The bounds a posted snapshot is held to. */
  readonly limits?: SnapshotLimits
  /** How the page names the assistant's messages. Default: `Assistant`. */
  readonly assistantLabel?: string
  /** Told of an error the store throws while answering; the client gets 500 without detail. */
  readonly onError?: (error: unknown) => void
}

export interface SessionShareRoutes {
  /** Answers a request on its own paths and returns `undefined` for every other one. */
  handle(request: Request): Promise<Response | undefined>
  /** The page of share `id` under `baseUrl` (the address the process is reached at). */
  pageUrl(baseUrl: string, id: string): string
}

const MIN_TOKEN_LENGTH = 16
const DEFAULT_RECEIVE_TTL_MS = 7 * 86_400_000
const DEFAULT_MAX_BODY_BYTES = 262_144
const PATH_PATTERN = /^\/[A-Za-z0-9/_-]*[A-Za-z0-9_-]$/
const NO_STORE = { 'cache-control': 'no-store' }
const STYLE_HASH = createHash('sha256').update(TRANSCRIPT_CSS).digest('base64')
const PAGE_HEADERS = {
  ...NO_STORE,
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow',
}

const digest = (value: string): Buffer => createHash('sha256').update(value).digest()

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { ...NO_STORE, ...headers } })

const failure = (
  status: number,
  code: string,
  message: string,
  headers: Record<string, string> = {},
): Response => json(status, { ok: false, error: { code, message } }, headers)

const notFound = (): Response => failure(404, 'not_found', 'No live shared session has this id.')

function checkPath(value: string, name: string): string {
  if (!PATH_PATTERN.test(value)) {
    throw new SessionShareError(
      'invalid_options',
      `${name} must be an absolute path such as /share, got ${JSON.stringify(value)}`,
    )
  }
  return value
}

/** What the catalog shows of one share: no transcript, only what identifies it. */
function catalogEntry(share: SharedSession, sharePath: string): Record<string, unknown> {
  return {
    id: share.id,
    origin: share.origin,
    title: share.snapshot.title,
    source: share.snapshot.source,
    ...(share.snapshot.owner === undefined ? {} : { owner: share.snapshot.owner }),
    participants: share.snapshot.participants,
    messages: share.snapshot.messages.length,
    updatedAt: share.snapshot.updatedAt,
    expiresAt: share.expiresAt,
    path: `${sharePath}/${share.id}`,
  }
}

/**
 * The HTTP side of session sharing, as a Fetch handler: the public read-only page of each share
 * (whoever holds the link reads it; an expired or revoked one is 404, like one that never existed)
 * and, with `apiToken`, the bearer-guarded endpoint that receives sanitized snapshots from another
 * instance into the catalog, lists it with a per-person filter, and revokes.
 */
export function createSessionShareRoutes(options: SessionShareRoutesOptions): SessionShareRoutes {
  const sharePath = checkPath(options.sharePath ?? '/share', 'sharePath')
  const apiPath = checkPath(options.apiPath ?? '/api/v1/shared-sessions', 'apiPath')
  if (options.apiToken !== undefined && options.apiToken.length < MIN_TOKEN_LENGTH) {
    throw new SessionShareError(
      'invalid_options',
      `apiToken must hold at least ${String(MIN_TOKEN_LENGTH)} characters`,
    )
  }
  const expected = options.apiToken === undefined ? undefined : digest(options.apiToken)
  const receiveTtlMs = options.receiveTtlMs ?? DEFAULT_RECEIVE_TTL_MS
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const assistant = options.assistantLabel ?? 'Assistant'
  const { store } = options

  const authorized = (request: Request): boolean => {
    const header = request.headers.get('authorization') ?? ''
    return (
      expected !== undefined &&
      header.startsWith('Bearer ') &&
      timingSafeEqual(digest(header.slice('Bearer '.length)), expected)
    )
  }

  function page(request: Request, id: string): Response {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return failure(405, 'method_not_allowed', 'Only GET reads a shared session.', {
        allow: 'GET, HEAD',
      })
    }
    const jsonView = id.endsWith('.json')
    const share = store.get(jsonView ? id.slice(0, -'.json'.length) : id)
    if (share === undefined) return notFound()
    if (jsonView) return json(200, share.snapshot, { 'x-robots-tag': 'noindex, nofollow' })
    return new Response(
      request.method === 'HEAD' ? null : transcriptPageHtml(share, { assistant }),
      {
        status: 200,
        headers: PAGE_HEADERS,
      },
    )
  }

  async function receive(request: Request): Promise<Response> {
    const body = await readJsonBody(request, maxBodyBytes)
    if (!body.ok) {
      return body.reason === 'too_large'
        ? failure(413, 'too_large', `A snapshot holds at most ${String(maxBodyBytes)} bytes.`)
        : failure(400, 'invalid_snapshot', 'Expected a JSON snapshot body.')
    }
    let snapshot
    try {
      snapshot = parseSessionSnapshot(body.value, options.limits)
    } catch (error) {
      if (error instanceof SessionShareError) return failure(400, error.code, error.message)
      throw error
    }
    const share = await store.receive(snapshot, { ttlMs: receiveTtlMs })
    return json(201, {
      ok: true,
      id: share.id,
      path: `${sharePath}/${share.id}`,
      expiresAt: share.expiresAt,
    })
  }

  async function api(request: Request, rest: string): Promise<Response> {
    if (expected === undefined) return failure(404, 'not_found', 'Not found.')
    if (!authorized(request)) {
      return failure(401, 'unauthorized', 'A valid bearer token is required.', {
        'www-authenticate': 'Bearer',
      })
    }
    if (rest === '') {
      if (request.method === 'POST') return receive(request)
      if (request.method === 'GET') {
        const url = new URL(request.url)
        const person = url.searchParams.get('person') ?? undefined
        const origin = url.searchParams.get('origin') ?? undefined
        if (origin !== undefined && origin !== 'local' && origin !== 'received') {
          return failure(400, 'invalid_filter', 'origin must be "local" or "received".')
        }
        const shares = store.list({
          ...(person === undefined || person === '' ? {} : { person }),
          ...(origin === undefined ? {} : { origin }),
        })
        return json(200, {
          ok: true,
          sessions: shares.map((share) => catalogEntry(share, sharePath)),
        })
      }
      return failure(405, 'method_not_allowed', 'Use POST to send a snapshot or GET to list.', {
        allow: 'GET, POST',
      })
    }
    const id = rest.slice(1)
    if (request.method === 'GET') {
      const share = store.get(id)
      return share === undefined
        ? notFound()
        : json(200, { ok: true, ...catalogEntry(share, sharePath), snapshot: share.snapshot })
    }
    if (request.method === 'DELETE')
      return (await store.revoke(id)) ? json(200, { ok: true, revoked: id }) : notFound()
    return failure(405, 'method_not_allowed', 'Use GET to read or DELETE to revoke.', {
      allow: 'GET, DELETE',
    })
  }

  return {
    async handle(request) {
      const { pathname } = new URL(request.url)
      try {
        if (pathname.startsWith(`${sharePath}/`)) {
          const id = pathname.slice(sharePath.length + 1)
          return id === '' || id.includes('/') ? notFound() : page(request, id)
        }
        if (pathname === apiPath) return await api(request, '')
        if (pathname.startsWith(`${apiPath}/`)) {
          const rest = pathname.slice(apiPath.length)
          return rest.slice(1).includes('/') || rest === '/' ? notFound() : await api(request, rest)
        }
        return undefined
      } catch (error) {
        // Without a listener the error goes up to the server, which knows how to report it.
        if (options.onError === undefined) throw error
        options.onError(error)
        return failure(500, 'internal', 'The shared session could not be served.')
      }
    },
    pageUrl(baseUrl, id) {
      let base: URL
      try {
        base = new URL(baseUrl)
      } catch (error) {
        throw new SessionShareError(
          'invalid_options',
          `baseUrl must be an absolute URL, got ${JSON.stringify(baseUrl)}`,
          { cause: error },
        )
      }
      base.pathname = `${withoutTrailingSlashes(base.pathname)}${sharePath}/${id}`
      base.search = ''
      base.hash = ''
      return base.toString()
    },
  }
}
