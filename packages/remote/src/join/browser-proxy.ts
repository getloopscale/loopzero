import { randomBytes, timingSafeEqual } from 'node:crypto'
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  request as httpRequest,
  type Server,
  type ServerResponse,
} from 'node:http'
import type { Duplex } from 'node:stream'

import { RemoteStateError } from '../errors.js'
import { RemoteStreamDuplex } from '../stream-duplex.js'
import type { ConnectionEnd } from '../transport.js'

import { type ForwardOptions, openTunnelDialer, type TunnelDialer } from './index.js'

/** The path a browser opens once, with the launch secret, to get the proxy's session cookie. */
const LAUNCH_PATH = '/.loopzero-remote/launch'
const COOKIE = 'loopzero_remote'
/** Hop-by-hop headers, which belong to one connection and are never passed on. */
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

export interface RemoteBrowserProxyOptions extends ForwardOptions {
  /** Where the launch link sends the browser on the instance. Default `/`. */
  readonly startPath?: string
}

/** A loopback HTTP proxy that lets a browser on this device use the instance through the tunnel. */
export interface RemoteBrowserProxy {
  /** `http://127.0.0.1:<port>`: the only origin the proxy answers. */
  readonly origin: string
  /**
   * The link to open in a browser on this machine, once: it carries a single-use secret that
   * becomes the browser's session cookie. Treat it like a password until it has been opened.
   */
  readonly launchUrl: string
  path(): 'relay' | 'direct' | 'unknown' | 'disconnected'
  /** Settles when the instance refused or removed this device. */
  readonly refused: Promise<ConnectionEnd>
  close(): Promise<void>
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

function sameSecret(given: string | undefined, expected: string): boolean {
  if (given === undefined) return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** The value of one cookie in a `Cookie` header, and the header without it. */
function splitCookie(header: string | undefined): { mine?: string; rest: string } {
  const kept: string[] = []
  let mine: string | undefined
  for (const part of (header ?? '').split(';')) {
    const trimmed = part.trim()
    if (trimmed === '') continue
    if (trimmed.startsWith(`${COOKIE}=`)) mine = trimmed.slice(COOKIE.length + 1)
    else kept.push(trimmed)
  }
  return { ...(mine === undefined ? {} : { mine }), rest: kept.join('; ') }
}

/** A start path is a local absolute path: never another origin (`//host`) or a scheme. */
function isLocalPath(path: string): boolean {
  return path.startsWith('/') && !path.startsWith('//') && !path.includes('\\')
}

function plain(response: ServerResponse, status: number, text: string): void {
  response.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(`${text}\n`)
}

/**
 * Open a proxy on this device's loopback for a browser on this same machine. A browser cannot speak
 * the tunnel (iroh in a browser is a WebAssembly build n0 does not publish, and it reaches peers only
 * through a relay), so this device speaks it instead and adds the credential the instance granted it
 * at approval. The browser never sees that credential.
 *
 * What keeps other pages and processes out:
 *
 * - it listens on loopback only, and answers only a `Host` naming that loopback address and port,
 *   which defeats DNS rebinding;
 * - the first request must open {@link RemoteBrowserProxy.launchUrl}, whose secret works once and
 *   becomes an `HttpOnly`, `SameSite=Strict` cookie; every later request needs that cookie, so a
 *   page on another site cannot use the proxy through the browser;
 * - a WebSocket upgrade, or a request that is not GET or HEAD, must also come from the proxy's own
 *   origin.
 *
 * Whatever role the instance gave this device still applies: the instance decides what the
 * credential may do, the proxy only carries it.
 */
export async function openRemoteBrowserProxy(
  options: RemoteBrowserProxyOptions,
): Promise<RemoteBrowserProxy> {
  const startPath = options.startPath ?? '/'
  if (!isLocalPath(startPath))
    throw new RemoteStateError(`the start path ${startPath} is not a local path`, options.dir)
  const log = options.log ?? ((): void => undefined)
  const dialer: TunnelDialer = await openTunnelDialer(options)
  const credential = dialer.target().credential
  if (credential === undefined) {
    await dialer.close()
    throw new RemoteStateError(
      `the instance granted this device no credential, so a browser cannot act as it (${options.dir})`,
      options.dir,
    )
  }
  const launchSecret = randomBytes(32).toString('base64url')
  const session = randomBytes(32).toString('base64url')
  let launched = false
  let allowedHosts = new Set<string>()
  let origin = ''

  /** Why a request is refused before it reaches the tunnel, or `undefined` to let it through. */
  function refusal(request: IncomingMessage, needsOrigin: boolean): [number, string] | undefined {
    if (!allowedHosts.has(request.headers.host ?? ''))
      return [421, 'This proxy answers only on its own loopback address.']
    if (!sameSecret(splitCookie(request.headers.cookie).mine, session))
      return [401, 'Open the launch link this device printed first.']
    if (needsOrigin && request.headers.origin !== origin)
      return [403, 'A write or a WebSocket must come from the proxy origin.']
    return undefined
  }

  /** The headers the instance gets: hop-by-hop and the proxy's own cookie removed, the credential added. */
  function forwardedHeaders(
    headers: IncomingHttpHeaders,
    keepUpgrade: boolean,
  ): OutgoingHttpHeaders {
    const out: OutgoingHttpHeaders = {}
    for (const [name, value] of Object.entries(headers)) {
      if (value === undefined || name === 'cookie' || name === 'authorization') continue
      if (HOP_BY_HOP.has(name) && !(keepUpgrade && (name === 'connection' || name === 'upgrade')))
        continue
      out[name] = value
    }
    const { rest } = splitCookie(headers.cookie)
    if (rest !== '') out.cookie = rest
    out.authorization = `Bearer ${credential}`
    return out
  }

  function tunnelSocket(): Promise<RemoteStreamDuplex> {
    return dialer.openStream().then((stream) => new RemoteStreamDuplex(stream, 'remote-browser'))
  }

  function launch(request: IncomingMessage, response: ServerResponse): void {
    if (!allowedHosts.has(request.headers.host ?? '')) {
      plain(response, 421, 'This proxy answers only on its own loopback address.')
      return
    }
    const given = new URL(request.url ?? '/', origin).searchParams.get('k') ?? undefined
    if (launched || !sameSecret(given, launchSecret)) {
      plain(response, 403, 'This launch link was already used or is wrong.')
      return
    }
    launched = true
    response.writeHead(303, {
      location: startPath,
      'set-cookie': `${COOKIE}=${session}; HttpOnly; SameSite=Strict; Path=/`,
      'cache-control': 'no-store',
    })
    response.end()
  }

  const server: Server = createServer((request, response) => {
    if ((request.url ?? '/').split('?')[0] === LAUNCH_PATH) {
      launch(request, response)
      return
    }
    const method = request.method ?? 'GET'
    const refused = refusal(request, method !== 'GET' && method !== 'HEAD')
    if (refused !== undefined) {
      plain(response, refused[0], refused[1])
      return
    }
    const outbound = httpRequest(
      {
        method,
        path: request.url,
        headers: forwardedHeaders(request.headers, false),
        createConnection: (_options, created) => {
          void (async () => {
            let socket: RemoteStreamDuplex
            try {
              socket = await tunnelSocket()
            } catch (error) {
              created(asError(error), undefined as never)
              return
            }
            created(null, socket)
          })()
          return undefined
        },
      },
      (answer) => {
        const headers: OutgoingHttpHeaders = {}
        for (const [name, value] of Object.entries(answer.headers))
          if (value !== undefined && !HOP_BY_HOP.has(name)) headers[name] = value
        response.writeHead(answer.statusCode ?? 502, headers)
        response.flushHeaders()
        answer.pipe(response)
      },
    )
    outbound.on('error', (error) => {
      log(`remote browser proxy: ${error.message}`)
      if (!response.headersSent)
        plain(response, 502, 'The instance cannot be reached through the tunnel.')
      else response.destroy(error)
    })
    response.on('close', () => outbound.destroy())
    request.pipe(outbound)
  })

  server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const refused = refusal(request, true)
    if (refused !== undefined) {
      socket.end(
        `HTTP/1.1 ${String(refused[0])} Refused\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      )
      return
    }
    void (async () => {
      let tunnel: RemoteStreamDuplex
      try {
        tunnel = await tunnelSocket()
      } catch (error) {
        log(`remote browser proxy: ${asError(error).message}`)
        socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
        return
      }
      const headers = forwardedHeaders(request.headers, true)
      const lines = [`${request.method ?? 'GET'} ${request.url ?? '/'} HTTP/1.1`]
      for (const [name, value] of Object.entries(headers))
        for (const one of Array.isArray(value) ? value : [value])
          lines.push(`${name}: ${String(one)}`)
      tunnel.write(`${lines.join('\r\n')}\r\n\r\n`)
      if (head.length > 0) tunnel.write(head)
      socket.pipe(tunnel).pipe(socket)
      const end = (): void => {
        socket.destroy()
        tunnel.destroy()
      }
      socket.on('error', end)
      tunnel.on('error', end)
      socket.on('close', end)
      tunnel.on('close', end)
    })()
  })

  const host = options.host ?? '127.0.0.1'
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port ?? 0, host, () => {
      resolve()
    })
  })
  const address = server.address()
  if (address === null || typeof address === 'string') {
    await dialer.close()
    throw new RemoteStateError('the browser proxy did not bind a TCP port', options.dir)
  }
  const port = String(address.port)
  origin = `http://${host}:${port}`
  allowedHosts = new Set([
    `${host}:${port}`,
    ...(host === '127.0.0.1' ? [`localhost:${port}`] : []),
  ])
  return {
    origin,
    launchUrl: `${origin}${LAUNCH_PATH}?k=${launchSecret}`,
    path: () => dialer.path(),
    refused: dialer.refused,
    async close() {
      const closing = new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
      })
      server.closeAllConnections()
      await closing
      await dialer.close()
    },
  }
}
