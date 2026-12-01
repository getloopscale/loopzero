/**
 * The forwarding half of a portal: one HTTP request, or one WebSocket upgrade, sent to the portal's
 * fixed upstream and answered back to the browser. Nothing here decides who may pass; the portal
 * server authenticates first and hands over only requests it let in.
 */
import type {
  IncomingHttpHeaders,
  IncomingMessage,
  OutgoingHttpHeaders,
  ServerResponse,
} from 'node:http'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { LookupFunction } from 'node:net'
import { connect as netConnect, type Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { connect as tlsConnect } from 'node:tls'

/** Where a portal forwards to. The host never comes from a request. */
export interface Upstream {
  readonly protocol: 'http:' | 'https:'
  /** The host connected to: `localhost` for a loopback port, resolved by `lookup` and never by DNS. */
  readonly host: string
  readonly port: number
  /** The `Host` header the upstream receives. */
  readonly hostHeader: string
  readonly lookup?: LookupFunction
  /** Whether an absolute `Location` points at the upstream itself, so it is rewritten to the portal. */
  isUpstreamOrigin(url: URL): boolean
}

/** What a forwarded request needs from the portal: its cookie namespace and how it was let in. */
export interface ForwardContext {
  /** App cookies live in the browser as `<prefix><name>`, so they never collide with other cookies. */
  readonly cookiePrefix: string
  /** Remove `Authorization`: it carried the app's own credential, which the upstream must never see. */
  readonly dropAuthorization: boolean
  /** The query parameter that carries a sign-in ticket; removed from every forwarded path. */
  readonly ticketParam: string
}

/** The loopback addresses, both families, so a dev server bound to `::1` only is reached too. */
const LOOPBACK_ADDRESSES = [
  { address: '127.0.0.1', family: 4 },
  { address: '::1', family: 6 },
] as const

/**
 * A `lookup` that answers loopback for every name and never asks DNS: a portal to a loopback port
 * cannot be pointed elsewhere by a resolver or a rebinding name.
 */
export const loopbackLookup = ((
  _hostname: string,
  options: { all?: boolean } | number | undefined,
  callback: (...args: unknown[]) => void,
): void => {
  const all = typeof options === 'object' && options.all === true
  if (all)
    callback(
      null,
      LOOPBACK_ADDRESSES.map((entry) => ({ ...entry })),
    )
  else callback(null, LOOPBACK_ADDRESSES[0].address, LOOPBACK_ADDRESSES[0].family)
}) as unknown as LookupFunction

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

/** Headers a browser or a proxy in front may send that would let it speak for someone else. */
const SPOOFABLE = new Set([
  'forwarded',
  'x-real-ip',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
])

/** The largest upstream response head a WebSocket upgrade reads before refusing it. */
const MAX_UPGRADE_HEAD_BYTES = 65_536

/**
 * The origin-form path and query of a request, without the sign-in ticket. An absolute-form target
 * (`GET http://other.example/x`) keeps only its path, so the request line can never name a host.
 * `undefined` for a target that is no path at all (`*`).
 */
export function forwardedPath(rawUrl: string | undefined, ticketParam: string): string | undefined {
  if (rawUrl === undefined || (!rawUrl.startsWith('/') && !/^https?:\/\//i.test(rawUrl)))
    return undefined
  let url: URL
  try {
    // eslint-disable-next-line sonarjs/no-clear-text-protocols -- a base to parse a path against, never fetched
    url = new URL(rawUrl, 'http://portal.invalid')
  } catch {
    return undefined
  }
  url.searchParams.delete(ticketParam)
  const search = url.searchParams.toString()
  return search === '' ? url.pathname : `${url.pathname}?${search}`
}

/** The cookies a forwarded request carries: this portal's app cookies only, prefix removed. */
function forwardedCookies(header: string | undefined, prefix: string): string | undefined {
  if (header === undefined) return undefined
  const kept = header
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(prefix))
    .map((part) => part.slice(prefix.length))
  return kept.length === 0 ? undefined : kept.join('; ')
}

/** Header names listed in `Connection`, which are hop-by-hop for this one message. */
function connectionTokens(headers: IncomingHttpHeaders): Set<string> {
  const value = headers.connection
  return new Set(
    (typeof value === 'string' ? value : '')
      .split(',')
      .map((token) => token.trim().toLowerCase())
      .filter((token) => token !== ''),
  )
}

/**
 * The headers sent upstream: hop-by-hop and forwarding headers removed, `Host` set to the upstream,
 * cookies narrowed to this portal's app cookies, the app's own `Authorization` removed when it was
 * the credential, and `X-Forwarded-*` written from what the portal itself saw.
 */
function upstreamHeaders(
  request: IncomingMessage,
  upstream: Upstream,
  context: ForwardContext,
  upgrade: boolean,
): OutgoingHttpHeaders {
  const listed = connectionTokens(request.headers)
  const headers: OutgoingHttpHeaders = {}
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined || HOP_BY_HOP.has(name) || listed.has(name) || SPOOFABLE.has(name))
      continue
    if (name === 'host' || name === 'cookie') continue
    if (name === 'authorization' && context.dropAuthorization) continue
    headers[name] = value
  }
  const cookies = forwardedCookies(request.headers.cookie, context.cookiePrefix)
  if (cookies !== undefined) headers.cookie = cookies
  headers.host = upstream.hostHeader
  headers['x-forwarded-for'] = request.socket.remoteAddress ?? ''
  headers['x-forwarded-proto'] = 'http'
  if (request.headers.host !== undefined) headers['x-forwarded-host'] = request.headers.host
  if (upgrade) {
    headers.connection = 'Upgrade'
    headers.upgrade = request.headers.upgrade ?? 'websocket'
  }
  return headers
}

/** `Set-Cookie` from the upstream, renamed into the portal's namespace and stripped of `Domain`. */
function namespacedSetCookie(value: string, prefix: string): string {
  const [pair = '', ...attributes] = value.split(';')
  const kept = attributes.filter((attribute) => !/^\s*domain\s*=/i.test(attribute))
  return [`${prefix}${pair.trim()}`, ...kept.map((attribute) => attribute.trim())].join('; ')
}

/** A `Location` that points at the upstream itself is pointed at the portal instead. */
function portalLocation(location: string, upstream: Upstream, publicOrigin: string): string {
  let url: URL
  try {
    url = new URL(location)
  } catch {
    return location
  }
  return upstream.isUpstreamOrigin(url)
    ? `${publicOrigin}${url.pathname}${url.search}${url.hash}`
    : location
}

/** The response headers the browser gets: hop-by-hop removed, cookies namespaced, redirects kept inside. */
function browserHeaders(
  response: IncomingMessage,
  upstream: Upstream,
  context: ForwardContext,
  publicOrigin: string,
): OutgoingHttpHeaders {
  const listed = connectionTokens(response.headers)
  const headers: OutgoingHttpHeaders = {}
  for (const [name, value] of Object.entries(response.headers)) {
    if (value === undefined || HOP_BY_HOP.has(name) || listed.has(name)) continue
    if (name === 'set-cookie') {
      headers[name] = (Array.isArray(value) ? value : [value]).map((cookie) =>
        namespacedSetCookie(cookie, context.cookiePrefix),
      )
    } else if (name === 'location' && typeof value === 'string') {
      headers[name] = portalLocation(value, upstream, publicOrigin)
    } else headers[name] = value
  }
  // A URL that ever held a ticket must not leak through Referer.
  headers['referrer-policy'] = 'no-referrer'
  return headers
}

const WAITING_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="2">
<title>Waiting for the dev server</title></head>
<body><p>The dev server behind this portal is not answering yet. This page retries every 2 seconds.</p></body></html>
`

/** 502 with a page that reloads itself: the dev server is down or still starting. */
function answerWaiting(response: ServerResponse): void {
  response.writeHead(502, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'retry-after': '2',
  })
  response.end(WAITING_PAGE)
}

/**
 * Forward one HTTP request: the request body streams up, the response streams down with its headers
 * flushed before the first body chunk. An upstream that refuses the connection answers the waiting
 * page; a browser that leaves ends the upstream request.
 */
export function forwardHttp(
  request: IncomingMessage,
  response: ServerResponse,
  path: string,
  upstream: Upstream,
  context: ForwardContext,
  publicOrigin: string,
): void {
  const send = upstream.protocol === 'https:' ? httpsRequest : httpRequest
  const outgoing = send({
    host: upstream.host,
    port: upstream.port,
    method: request.method,
    path,
    headers: upstreamHeaders(request, upstream, context, false),
    ...(upstream.lookup === undefined ? {} : { lookup: upstream.lookup }),
    ...(upstream.protocol === 'https:' ? { servername: upstream.host } : {}),
  })
  outgoing.on('response', (incoming) => {
    response.writeHead(
      incoming.statusCode ?? 502,
      incoming.statusMessage,
      browserHeaders(incoming, upstream, context, publicOrigin),
    )
    response.flushHeaders()
    incoming.pipe(response)
    incoming.on('error', () => response.destroy())
  })
  outgoing.on('error', () => {
    if (!response.headersSent) answerWaiting(response)
    else response.destroy()
  })
  response.on('close', () => {
    if (!response.writableFinished) outgoing.destroy()
  })
  request.pipe(outgoing)
}

/** A request head as bytes: the request line, then each header on its own line. */
function requestHead(method: string, path: string, headers: OutgoingHttpHeaders): string {
  const lines = [`${method} ${path} HTTP/1.1`]
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue
    for (const item of Array.isArray(value) ? value : [value])
      lines.push(`${name}: ${String(item)}`)
  }
  return `${lines.join('\r\n')}\r\n\r\n`
}

/** The upstream's upgrade response head with every `Set-Cookie` moved into the portal's namespace. */
function rewriteUpgradeHead(head: string, prefix: string): string {
  return head
    .split('\r\n')
    .map((line) => {
      const colon = line.indexOf(':')
      if (colon < 0 || line.slice(0, colon).trim().toLowerCase() !== 'set-cookie') return line
      return `Set-Cookie: ${namespacedSetCookie(line.slice(colon + 1).trim(), prefix)}`
    })
    .join('\r\n')
}

const refuseUpgrade = (socket: Duplex, status: string): void => {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}

/**
 * Forward one WebSocket upgrade: open a connection to the upstream, send the rewritten request head
 * and whatever the browser already sent, read the upstream's response head (at most 64 KiB) to
 * namespace its cookies, then splice the two sockets. `track` is given the upstream socket so the
 * portal can end it on close.
 */
export function forwardUpgrade(
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  path: string,
  upstream: Upstream,
  context: ForwardContext,
  track: (connection: Socket) => void,
): void {
  const connection: Socket =
    upstream.protocol === 'https:'
      ? tlsConnect({ host: upstream.host, port: upstream.port, servername: upstream.host })
      : netConnect({
          host: upstream.host,
          port: upstream.port,
          ...(upstream.lookup === undefined ? {} : { lookup: upstream.lookup }),
        })
  track(connection)
  let answered = false
  let buffered = Buffer.alloc(0)
  /** Answer 502 once, unless the upstream's own answer already went out. */
  const fail = (): void => {
    if (answered) {
      socket.destroy()
      return
    }
    answered = true
    refuseUpgrade(socket, '502 Bad Gateway')
  }
  const onData = (chunk: Buffer): void => {
    buffered = Buffer.concat([buffered, chunk])
    const end = buffered.indexOf('\r\n\r\n')
    if (end < 0) {
      if (buffered.length > MAX_UPGRADE_HEAD_BYTES) {
        fail()
        connection.destroy()
      }
      return
    }
    connection.off('data', onData)
    answered = true
    const responseHead = rewriteUpgradeHead(
      buffered.subarray(0, end).toString('latin1'),
      context.cookiePrefix,
    )
    socket.write(Buffer.from(`${responseHead}\r\n\r\n`, 'latin1'))
    const rest = buffered.subarray(end + 4)
    if (rest.length > 0) socket.write(rest)
    connection.pipe(socket)
    socket.pipe(connection)
  }
  connection.once(upstream.protocol === 'https:' ? 'secureConnect' : 'connect', () => {
    connection.write(
      requestHead(request.method ?? 'GET', path, upstreamHeaders(request, upstream, context, true)),
    )
    if (head.length > 0) connection.write(head)
  })
  connection.on('data', onData)
  connection.on('error', fail)
  connection.on('close', fail)
  socket.on('error', () => connection.destroy())
  socket.on('close', () => connection.destroy())
}
