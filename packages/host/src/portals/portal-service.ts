import { randomBytes } from 'node:crypto'
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import type { Socket } from 'node:net'
import type { Duplex } from 'node:stream'

import { digestOf, matchesDigest, randomSecret } from '../browser-access/secrets.js'

import { describePortAllowlist, portAllowed, type PortRange } from './allowlist.js'
import { PortalError } from './errors.js'
import {
  type ForwardContext,
  forwardedPath,
  forwardHttp,
  forwardUpgrade,
  loopbackLookup,
  type Upstream,
} from './proxy.js'

/** The query parameter a sign-in link carries its one-time ticket in. */
export const PORTAL_TICKET_PARAM = 'loopzero_portal_ticket'

/** What a portal forwards to: a loopback port, or a target the operator named in the options. */
export type PortalTarget =
  | { readonly kind: 'port'; readonly port: number }
  | { readonly kind: 'named'; readonly name: string }

/** Whether a portal's listener answers this machine only, or the network too. */
export type PortalExposure = 'loopback-only' | 'network'

export interface PortalServiceOptions {
  /** The loopback ports a portal may reach. A port outside them is `target_not_allowed`. */
  readonly ports?: readonly PortRange[]
  /**
   * Targets the operator names, `name -> http(s) origin` (`web -> http://devbox.lan:3000`). A portal
   * names one by its name; the agent never supplies a host.
   */
  readonly targets?: Readonly<Record<string, string>>
  /** Where each portal's listener binds. Default `127.0.0.1`. */
  readonly bindHost?: string
  /** The host written in portal URLs. Default: the bind host, or `localhost` for a wildcard bind. */
  readonly publicHost?: string
  /** Ports never reachable, whatever the allowlist says: the app's own listeners. */
  readonly reservedPorts?: readonly number[]
  /**
   * A credential the app accepts beside the portal's own cookie, read from the request headers (the
   * app's bearer token). When it matches, `Authorization` is removed before the request goes on.
   */
  readonly authorize?: (headers: IncomingHttpHeaders) => boolean
  /** How long a sign-in ticket can be redeemed. Default 10 minutes. */
  readonly ticketTtlMs?: number
  /** How long the cookie a ticket buys lasts, at most; closing the portal ends it sooner. Default 12 hours. */
  readonly sessionTtlMs?: number
  /** How many portals may be open at once. Default 16. */
  readonly maxPortals?: number
  readonly now?: () => number
  /** One line per portal opened or closed and per listener error; never a ticket or a cookie. */
  readonly log?: (line: string) => void
}

export interface OpenPortalInput {
  /** A loopback port in the allowlist. Exactly one of `port` and `target`. */
  readonly port?: number
  /** The name of a configured target. */
  readonly target?: string
  readonly title?: string
  /** The path the link opens, starting with `/`. Default `/`. */
  readonly path?: string
}

/** One open portal as it is listed. It never holds a ticket or a credential. */
export interface PortalSummary {
  /** `p<port>` for a loopback port, `t-<name>` for a named target. */
  readonly id: string
  readonly title: string
  readonly target: PortalTarget
  /** The port the portal's own listener answers on. */
  readonly listenPort: number
  /** The portal's address without a ticket: it answers 401 until the browser holds the cookie. */
  readonly publicUrl: string
  readonly path: string
  readonly exposure: PortalExposure
  /** Epoch milliseconds. */
  readonly createdAt: number
}

/** A portal with a fresh sign-in link: `url` holds a one-time ticket. */
export interface OpenedPortal extends PortalSummary {
  readonly url: string
  /** Epoch milliseconds; the ticket is refused from then on. */
  readonly ticketExpiresAt: number
}

export interface PortalService {
  /** Open a portal, or refresh the one already open for that target (new title, path and link). */
  open(input: OpenPortalInput): Promise<OpenedPortal>
  /** The open portals, oldest first. */
  list(): readonly PortalSummary[]
  /** Close a portal: its listener stops and every connection through it ends. `false` for an unknown id. */
  close(id: string): Promise<boolean>
  /**
   * A fresh sign-in link for an open portal, with `host` (the name the browser reached the app by)
   * in place of the public host; `undefined` for an unknown id.
   */
  signInLink(id: string, host?: string): OpenedPortal | undefined
  /** Close every portal. */
  closeAll(): Promise<void>
}

const DEFAULT_TICKET_TTL_MS = 10 * 60_000
const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60_000
const DEFAULT_MAX_PORTALS = 16
/** The cookies one portal keeps live at once; the oldest goes first. */
const MAX_CREDENTIALS = 32
const TARGET_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/
const PORTAL_PATH = /^\/(?!\/)[\x21-\x7e]{0,2047}$/
const MAX_TITLE = 120

interface Credential {
  readonly digest: Buffer
  readonly expiresAt: number
}

interface Portal {
  summary: PortalSummary
  readonly upstream: Upstream
  readonly server: Server
  readonly cookieName: string
  readonly context: Omit<ForwardContext, 'dropAuthorization'>
  /** Unredeemed tickets by the hex SHA-256 of the ticket. */
  readonly tickets: Map<string, number>
  credentials: Credential[]
  readonly sockets: Set<Duplex>
}

const isLoopbackHost = (host: string): boolean =>
  host === 'localhost' || host === '::1' || host.startsWith('127.')
const isWildcard = (host: string): boolean => host === '' || host === '0.0.0.0' || host === '::'
const urlHost = (host: string): string =>
  host.includes(':') && !host.startsWith('[') ? `[${host}]` : host

function positive(name: string, value: number | undefined, fallback: number): number {
  const chosen = value ?? fallback
  if (!Number.isSafeInteger(chosen) || chosen <= 0)
    throw new PortalError('invalid_option', `${name} must be a positive integer`)
  return chosen
}

function namedTargets(targets: Readonly<Record<string, string>>): Map<string, URL> {
  const parsed = new Map<string, URL>()
  for (const [name, value] of Object.entries(targets)) {
    if (!TARGET_NAME.test(name))
      throw new PortalError(
        'invalid_option',
        `target name "${name.slice(0, 40)}" must be 1-32 lowercase letters, digits or "-"`,
      )
    let url: URL
    try {
      url = new URL(value)
    } catch {
      throw new PortalError('invalid_option', `target ${name} is not a URL`)
    }
    if (
      (url.protocol !== 'http:' && url.protocol !== 'https:') ||
      url.username !== '' ||
      url.password !== '' ||
      url.pathname !== '/' ||
      url.search !== '' ||
      url.hash !== ''
    )
      throw new PortalError(
        'invalid_option',
        `target ${name} must be an http or https origin with no path, query or credentials`,
      )
    parsed.set(name, url)
  }
  return parsed
}

function loopbackUpstream(port: number): Upstream {
  return {
    protocol: 'http:',
    host: 'localhost',
    port,
    hostHeader: `localhost:${port}`,
    lookup: loopbackLookup,
    isUpstreamOrigin: (url) =>
      url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
      Number(url.port || 80) === port,
  }
}

function namedUpstream(url: URL): Upstream {
  const protocol = url.protocol === 'https:' ? 'https:' : 'http:'
  const port = Number(url.port || (protocol === 'https:' ? 443 : 80))
  return {
    protocol,
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port,
    hostHeader: url.host,
    isUpstreamOrigin: (location) => location.origin === url.origin,
  }
}

/** The value of cookie `name`, or `undefined`. */
function cookieValue(header: string | undefined, name: string): string | undefined {
  if (header === undefined) return undefined
  for (const part of header.split(';')) {
    const at = part.indexOf('=')
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim()
  }
  return undefined
}

const SIGN_IN_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Portal sign-in needed</title></head>
<body><p>This portal needs a sign-in link. Ask the owner's assistant for a new one, or open the portal from the app.</p></body></html>
`

function answerSignInNeeded(response: ServerResponse, message = SIGN_IN_PAGE): void {
  response.writeHead(401, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
  })
  response.end(message)
}

/**
 * Portals: an owner's dev server, on a loopback port or a target the operator named, reached from the
 * owner's browser through an authenticated reverse proxy. Each portal gets its own listener (so its
 * own origin: a dev server's absolute paths and its WebSocket work unchanged), HTTP and WebSocket
 * upgrades are forwarded with streaming bodies, and nothing is forwarded until the request carries
 * the portal's cookie (bought with a one-time ticket from a sign-in link) or the credential
 * `authorize` accepts. The upstream host is fixed when the portal opens: a port in the allowlist on
 * loopback (resolved without DNS) or a configured origin; a request can never name another host, and
 * `CONNECT` is not served. The upstream sees only this portal's own cookies, never the app's.
 */
export function createPortalService(options: PortalServiceOptions): PortalService {
  const ports = options.ports ?? []
  const targets = namedTargets(options.targets ?? {})
  if (ports.length === 0 && targets.size === 0)
    throw new PortalError(
      'invalid_option',
      'portals need at least one allowed port or named target',
    )
  const bindHost = options.bindHost ?? '127.0.0.1'
  const publicHost = options.publicHost ?? (isWildcard(bindHost) ? 'localhost' : bindHost)
  const reserved = new Set(options.reservedPorts ?? [])
  const ticketTtl = positive('ticketTtlMs', options.ticketTtlMs, DEFAULT_TICKET_TTL_MS)
  const sessionTtl = positive('sessionTtlMs', options.sessionTtlMs, DEFAULT_SESSION_TTL_MS)
  const maxPortals = positive('maxPortals', options.maxPortals, DEFAULT_MAX_PORTALS)
  const now = options.now ?? Date.now
  const log = options.log ?? (() => undefined)
  const exposure: PortalExposure =
    isLoopbackHost(bindHost) && isLoopbackHost(publicHost) ? 'loopback-only' : 'network'
  const portals = new Map<string, Portal>()

  function resolveTarget(input: OpenPortalInput): {
    id: string
    target: PortalTarget
    upstream: Upstream
  } {
    if ((input.port === undefined) === (input.target === undefined))
      throw new PortalError('invalid_input', 'name exactly one of port and target')
    if (input.target !== undefined) {
      const url = targets.get(input.target)
      if (url === undefined)
        throw new PortalError(
          'target_not_allowed',
          targets.size === 0
            ? 'no named target is configured'
            : `no target is named ${JSON.stringify(input.target.slice(0, 40))}; configured: ${[...targets.keys()].join(', ')}`,
        )
      return {
        id: `t-${input.target}`,
        target: { kind: 'named', name: input.target },
        upstream: namedUpstream(url),
      }
    }
    const port = input.port!
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new PortalError('invalid_input', 'port must be an integer from 1 to 65535')
    const ownListener = [...portals.values()].some((portal) => portal.summary.listenPort === port)
    if (reserved.has(port) || ownListener)
      throw new PortalError('target_not_allowed', `port ${port} belongs to the app itself`)
    if (!portAllowed(ports, port))
      throw new PortalError(
        'target_not_allowed',
        ports.length === 0
          ? 'no loopback port is allowed'
          : `port ${port} is not allowed; allowed: ${describePortAllowlist(ports)}`,
      )
    return { id: `p${port}`, target: { kind: 'port', port }, upstream: loopbackUpstream(port) }
  }

  function checkedTitle(title: string | undefined, fallback: string): string {
    if (title === undefined) return fallback
    const flat = title
      .replace(/[^\x20-\x7e]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (flat === '') throw new PortalError('invalid_input', 'title is blank')
    return flat.slice(0, MAX_TITLE)
  }

  function checkedPath(path: string | undefined): string {
    if (path === undefined) return '/'
    if (!PORTAL_PATH.test(path))
      throw new PortalError('invalid_input', 'path must start with a single "/" and hold no spaces')
    return path
  }

  const originFor = (portal: Portal, host: string): string =>
    `http://${urlHost(host)}:${portal.summary.listenPort}`

  function issueTicket(portal: Portal, host: string): OpenedPortal {
    const ticket = randomSecret()
    const expiresAt = now() + ticketTtl
    for (const [key, expiry] of portal.tickets) if (expiry <= now()) portal.tickets.delete(key)
    portal.tickets.set(digestOf(ticket).toString('hex'), expiresAt)
    const link = new URL(`${originFor(portal, host)}${portal.summary.path}`)
    link.searchParams.set(PORTAL_TICKET_PARAM, ticket)
    return { ...portal.summary, url: link.toString(), ticketExpiresAt: expiresAt }
  }

  /** Redeem a ticket once; `undefined` for one that is unknown, used or expired. */
  function redeem(portal: Portal, ticket: string): string | undefined {
    const key = digestOf(ticket).toString('hex')
    const expiry = portal.tickets.get(key)
    if (expiry === undefined) return undefined
    portal.tickets.delete(key)
    if (expiry <= now()) return undefined
    const credential = randomSecret()
    const live = portal.credentials.filter((held) => held.expiresAt > now())
    portal.credentials = [
      ...live,
      { digest: digestOf(credential), expiresAt: now() + sessionTtl },
    ].slice(-MAX_CREDENTIALS)
    return credential
  }

  function holdsCookie(portal: Portal, request: IncomingMessage): boolean {
    const value = cookieValue(request.headers.cookie, portal.cookieName)
    if (value === undefined || value.length < 32) return false
    let matched = false
    for (const held of portal.credentials)
      if (held.expiresAt > now() && matchesDigest(value, held.digest)) matched = true
    return matched
  }

  /** How a request got in: `header` when the app's own credential let it in, so it is removed. */
  function admitted(portal: Portal, request: IncomingMessage): 'cookie' | 'header' | undefined {
    if (options.authorize?.(request.headers) === true) return 'header'
    return holdsCookie(portal, request) ? 'cookie' : undefined
  }

  function serveRequest(portal: Portal, request: IncomingMessage, response: ServerResponse): void {
    const path = forwardedPath(request.url, PORTAL_TICKET_PARAM)
    if (path === undefined) {
      response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('A portal serves paths only.\n')
      return
    }
    // eslint-disable-next-line sonarjs/no-clear-text-protocols -- a base to parse a path against, never fetched
    const ticket = new URL(request.url ?? '/', 'http://portal.invalid').searchParams.get(
      PORTAL_TICKET_PARAM,
    )
    const credential =
      ticket !== null && (request.method === 'GET' || request.method === 'HEAD')
        ? redeem(portal, ticket)
        : undefined
    if (credential !== undefined) {
      // The cookie is set and the ticket leaves the address bar before anything is forwarded.
      response.writeHead(303, {
        location: path,
        'set-cookie': [
          `${portal.cookieName}=${credential}`,
          'Path=/',
          `Max-Age=${Math.floor(sessionTtl / 1000)}`,
          'HttpOnly',
          'SameSite=Lax',
        ].join('; '),
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      })
      response.end()
      return
    }
    const via = admitted(portal, request)
    if (via === undefined) {
      answerSignInNeeded(response)
      return
    }
    const host = request.headers.host ?? `${urlHost(publicHost)}:${portal.summary.listenPort}`
    forwardHttp(
      request,
      response,
      path,
      portal.upstream,
      { ...portal.context, dropAuthorization: via === 'header' },
      `http://${host}`,
    )
  }

  function serveUpgrade(
    portal: Portal,
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void {
    portal.sockets.add(socket)
    socket.once('close', () => portal.sockets.delete(socket))
    const path = forwardedPath(request.url, PORTAL_TICKET_PARAM)
    const via = admitted(portal, request)
    if (
      path === undefined ||
      via === undefined ||
      request.headers.upgrade?.toLowerCase() !== 'websocket'
    ) {
      socket.end(
        `HTTP/1.1 ${via === undefined ? '401 Unauthorized' : '400 Bad Request'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      )
      return
    }
    forwardUpgrade(
      request,
      socket,
      head,
      path,
      portal.upstream,
      { ...portal.context, dropAuthorization: via === 'header' },
      (connection: Socket) => {
        portal.sockets.add(connection)
        connection.once('close', () => portal.sockets.delete(connection))
      },
    )
  }

  async function listen(server: Server): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, bindHost, () => {
        server.off('error', reject)
        resolve()
      })
    }).catch((error: unknown) => {
      throw new PortalError(
        'listen_failed',
        `cannot listen on ${bindHost} (${(error as NodeJS.ErrnoException).code ?? 'unknown error'})`,
        { cause: error },
      )
    })
    const address = server.address()
    if (address === null || typeof address === 'string')
      throw new PortalError('listen_failed', `the portal listener on ${bindHost} has no TCP port`)
    return address.port
  }

  async function stop(portal: Portal): Promise<void> {
    for (const socket of portal.sockets) socket.destroy()
    await new Promise<void>((resolve) => {
      portal.server.close(() => {
        resolve()
      })
      portal.server.closeAllConnections()
    })
  }

  return {
    async open(input) {
      const { id, target, upstream } = resolveTarget(input)
      const fallbackTitle = target.kind === 'port' ? `Port ${target.port}` : `Target ${target.name}`
      const title = checkedTitle(input.title, fallbackTitle)
      const path = checkedPath(input.path)
      const existing = portals.get(id)
      if (existing !== undefined) {
        existing.summary = {
          ...existing.summary,
          title,
          path,
          publicUrl: `${originFor(existing, publicHost)}${path}`,
        }
        return issueTicket(existing, publicHost)
      }
      if (portals.size >= maxPortals)
        throw new PortalError('too_many_portals', `${maxPortals} portals are open; close one first`)
      const server = createServer()
      const namespace = randomBytes(8).toString('hex')
      const listenPort = await listen(server)
      const portal: Portal = {
        summary: {
          id,
          title,
          target,
          listenPort,
          publicUrl: `http://${urlHost(publicHost)}:${listenPort}${path}`,
          path,
          exposure,
          createdAt: now(),
        },
        upstream,
        server,
        cookieName: `loopzero_portal_${listenPort}`,
        context: { cookiePrefix: `lzp_${namespace}_`, ticketParam: PORTAL_TICKET_PARAM },
        tickets: new Map(),
        credentials: [],
        sockets: new Set(),
      }
      server.on('request', (request, response) => {
        serveRequest(portal, request, response)
      })
      server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
        serveUpgrade(portal, request, socket, head)
      })
      server.on('error', (error: NodeJS.ErrnoException) => {
        log(`portal ${id}: listener error ${error.code ?? error.message}`)
      })
      portals.set(id, portal)
      log(`portal ${id} open on port ${listenPort} (${exposure})`)
      return issueTicket(portal, publicHost)
    },
    list: () =>
      [...portals.values()]
        .map((portal) => portal.summary)
        .sort((a, b) => a.createdAt - b.createdAt),
    async close(id) {
      const portal = portals.get(id)
      if (portal === undefined) return false
      portals.delete(id)
      await stop(portal)
      log(`portal ${id} closed`)
      return true
    },
    signInLink(id, host) {
      const portal = portals.get(id)
      return portal === undefined ? undefined : issueTicket(portal, host ?? publicHost)
    },
    async closeAll() {
      const open = [...portals.values()]
      portals.clear()
      await Promise.all(open.map(stop))
    },
  }
}
