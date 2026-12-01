import { readJsonBody } from '../http-body.js'

import type {
  SyntheticChannel,
  SyntheticEntry,
  SyntheticEntryKind,
  SyntheticInbound,
} from './channel.js'
import { SyntheticChannelError } from './errors.js'

export interface SyntheticChannelRoutesOptions {
  /**
   * Whether the request may drive the channel. Every route asks; a refused request is 401. Never
   * answer `true` without a credential: whoever drives the channel writes as any sender.
   */
  readonly authorize: (request: Request) => boolean
  /** The prefix of every route. Default: `/synthetic`. */
  readonly basePath?: string
  /** The largest inbound body, in bytes; more is 413. Default: 65536. */
  readonly maxBodyBytes?: number
  /** The longest `timeoutMs` a `GET <base>/next` may wait. Default: 30000. */
  readonly maxWaitMs?: number
}

/** The routes `syntheticChannelRoutes` answers, under its base path. */
export const SYNTHETIC_ROUTE_PATHS = {
  inbound: '/inbound',
  transcript: '/transcript',
  next: '/next',
  clear: '/clear',
} as const

const KINDS: readonly SyntheticEntryKind[] = [
  'inbound',
  'sent',
  'edited',
  'reaction',
  'typing',
  'undelivered',
]
const NO_STORE = { 'cache-control': 'no-store' }

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  Response.json(body, { status, headers: { ...NO_STORE, ...headers } })

const invalid = (message: string): Response => json(400, { error: 'invalid_request', message })

function cursorOf(value: string | null): number | undefined {
  if (value === null) return 0
  return /^\d{1,15}$/.test(value) ? Number(value) : undefined
}

/** The kinds a `kinds` query names; `[]` for none given, `undefined` for a name that is not a kind. */
function kindsOf(value: string | null): SyntheticEntryKind[] | undefined {
  if (value === null || value === '') return []
  const kinds = value.split(',')
  return kinds.every((kind) => (KINDS as readonly string[]).includes(kind))
    ? (kinds as SyntheticEntryKind[])
    : undefined
}

/** The page of entries a read answers: the entries, and the cursor to pass as `after` next time. */
function page(entries: readonly SyntheticEntry[], after: number): Response {
  const last = entries.length === 0 ? after : entries[entries.length - 1].seq
  return json(200, { entries, last })
}

/**
 * HTTP access to a synthetic channel, for a test runner or a debugging page in another process:
 *
 * - `POST <base>/inbound` with a `SyntheticInbound` JSON body: 202 `{ messageId, seq }` once the
 *   message is recorded. The bot's turn runs after the answer; read its outcome from the transcript.
 * - `GET <base>/transcript?after=<seq>&chatId=<id>`: 200 `{ entries, last }`.
 * - `GET <base>/next?after=<seq>&chatId=<id>&kinds=sent,edited&timeoutMs=<ms>`: waits until an
 *   entry matches or the time passes, then 200 `{ entries, last }` (possibly empty).
 * - `POST <base>/clear`: 204, every entry dropped.
 *
 * Answers `undefined` for a path outside `basePath`, so it chains ahead of other handlers.
 */
export function syntheticChannelRoutes(
  channel: SyntheticChannel,
  options: SyntheticChannelRoutesOptions,
): (request: Request) => Promise<Response | undefined> {
  const base = options.basePath ?? '/synthetic'
  if (!/^\/[A-Za-z0-9/_-]*[A-Za-z0-9_-]$/.test(base))
    throw new SyntheticChannelError(
      'invalid_option',
      'basePath must start with "/" and not end with one',
    )
  const maxBodyBytes = options.maxBodyBytes ?? 65_536
  const maxWaitMs = options.maxWaitMs ?? 30_000

  return async (request) => {
    const url = new URL(request.url)
    if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return undefined
    if (!options.authorize(request))
      return json(
        401,
        { error: 'unauthorized', message: 'a valid credential is required' },
        { 'www-authenticate': 'Bearer' },
      )
    const route = url.pathname.slice(base.length)
    const method = request.method.toUpperCase()
    if (route === SYNTHETIC_ROUTE_PATHS.inbound) {
      if (method !== 'POST') return json(405, { error: 'method_not_allowed' }, { allow: 'POST' })
      const body = await readJsonBody(request, maxBodyBytes)
      if (!body.ok)
        return body.reason === 'too_large'
          ? json(413, {
              error: 'payload_too_large',
              message: `the body exceeds ${maxBodyBytes} bytes`,
            })
          : invalid('the body must be a JSON object')
      try {
        const injected = channel.inject(body.value as SyntheticInbound)
        // The turn's outcome is recorded as an `undelivered` entry when it is not `ok`.
        void injected.delivered
        return json(202, { messageId: injected.messageId, seq: injected.seq })
      } catch (error) {
        if (error instanceof SyntheticChannelError) return invalid(error.message)
        throw error
      }
    }
    if (route === SYNTHETIC_ROUTE_PATHS.transcript || route === SYNTHETIC_ROUTE_PATHS.next) {
      if (method !== 'GET') return json(405, { error: 'method_not_allowed' }, { allow: 'GET' })
      const after = cursorOf(url.searchParams.get('after'))
      if (after === undefined) return invalid('after must be a non-negative integer')
      const chatId = url.searchParams.get('chatId') ?? undefined
      if (route === SYNTHETIC_ROUTE_PATHS.transcript)
        return page(
          channel.transcript({ after, ...(chatId === undefined ? {} : { chatId }) }),
          after,
        )
      const kinds = kindsOf(url.searchParams.get('kinds'))
      if (kinds === undefined)
        return invalid(`kinds must be a comma-separated list of ${KINDS.join(', ')}`)
      const timeoutText = url.searchParams.get('timeoutMs') ?? '0'
      if (!/^\d{1,9}$/.test(timeoutText)) return invalid('timeoutMs must be a non-negative integer')
      const entries = await channel.next({
        after,
        timeoutMs: Math.min(Number(timeoutText), maxWaitMs),
        signal: request.signal,
        ...(chatId === undefined ? {} : { chatId }),
        ...(kinds.length === 0 ? {} : { kinds }),
      })
      return page(entries, after)
    }
    if (route === SYNTHETIC_ROUTE_PATHS.clear) {
      if (method !== 'POST') return json(405, { error: 'method_not_allowed' }, { allow: 'POST' })
      channel.clear()
      return new Response(null, { status: 204, headers: NO_STORE })
    }
    return json(404, { error: 'not_found' })
  }
}
