/**
 * A person watches a sandboxed browser live, through noVNC.
 *
 * `startSandboxBrowserObserver` runs one container holding Chromium on an Xvfb display, x11vnc on
 * that display (inside the container only, behind a per-container VNC password) and websockify
 * serving noVNC. Docker publishes the websockify port on the host's loopback interface only. In
 * front of it the observer starts a loopback gateway that answers only under
 * `/observer/<token>/`: a token loads the noVNC page while it lives, and the WebSocket carrying the
 * screen spends it, so one URL opens one connection. The VNC password travels in the URL fragment,
 * which a browser never sends in a request.
 *
 * View-only is the default and is enforced by x11vnc (`-viewonly`), not by the page: a client that
 * sends key or pointer events has them dropped. `control: true` starts x11vnc without it.
 *
 * The same Chromium is what an agent drives. Its DevTools port stays inside the container; a relay
 * in front of it (published on loopback, like noVNC) forwards a connection only when its first
 * request carries `Authorization: Bearer <token>`, with a token that changes with every container.
 * {@link SandboxBrowserObserver.cdp} is that endpoint and header, for a Playwright or CDP client.
 *
 * The image is built from {@link SANDBOX_BROWSER_DOCKERFILE} on a base pinned by digest, and tagged
 * with the Dockerfile's own SHA-256, so a changed Dockerfile is a new tag and never a stale reuse.
 *
 * @public
 */

import { createServer, request as httpRequest } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { connect } from 'node:net'
import type { AddressInfo, Socket } from 'node:net'
import type { Duplex } from 'node:stream'

import { defaultDockerRunner } from 'loopzero-sdk/sandbox'
import type { DockerRunner } from 'loopzero-sdk/sandbox'

import { BrowserObserverError, createObserverTickets } from './observer-tickets.js'
import {
  SANDBOX_BROWSER_CDP_PORT,
  SANDBOX_BROWSER_DOCKERFILE,
  SANDBOX_BROWSER_IMAGE,
  SANDBOX_BROWSER_LABEL,
  SANDBOX_BROWSER_NOVNC_PORT,
} from './sandbox-browser-image.js'

/** What {@link startSandboxBrowserObserver} runs and how. */
export interface SandboxBrowserObserverOptions {
  /** The container's name: unique on the Docker host, `[A-Za-z0-9][A-Za-z0-9_.-]*`. */
  readonly name: string
  /** More labels for the container, beside {@link SANDBOX_BROWSER_LABEL}. */
  readonly labels?: Readonly<Record<string, string>>
  /** Let the watcher type and click. Default `false`: view-only, enforced by x11vnc. */
  readonly control?: boolean
  /** The page Chromium opens first, `http:` or `https:`. Default `about:blank`. */
  readonly startUrl?: string
  /** The image to run. Default {@link SANDBOX_BROWSER_IMAGE}, built when missing. */
  readonly image?: string
  /** Build {@link SANDBOX_BROWSER_IMAGE} when it is missing. Default `true`. */
  readonly build?: boolean
  /** How long an unused observer URL is accepted, in milliseconds. Default: one minute. */
  readonly ticketTtlMs?: number
  /** How long the container may take to answer the RFB handshake and the CDP relay. Default: 60 s. */
  readonly readyTimeoutMs?: number
  /** How long building the image may take. Default: 15 minutes. */
  readonly buildTimeoutMs?: number
  /** Replaces the real `docker` process (tests). */
  readonly runner?: DockerRunner
  /** Epoch milliseconds. Default `Date.now`. */
  readonly now?: () => number
}

/** An observer URL just issued, and when it stops being accepted (epoch milliseconds). */
export interface IssuedObserverUrl {
  readonly url: string
  readonly expiresAt: number
}

/** How a CDP client reaches the observed Chromium: a loopback endpoint and the header it must send. */
export interface SandboxBrowserCdp {
  /** `http://127.0.0.1:<port>`, the relay's published port; `/json/version` answers there. */
  readonly endpoint: string
  /** `{ Authorization: 'Bearer <token>' }`. A secret: keep it out of logs and command lines. */
  readonly headers: Readonly<Record<string, string>>
}

/** A running observer: its container, its loopback gateway, and the URLs it issues. */
export interface SandboxBrowserObserver {
  readonly containerName: string
  /** True unless the observer was started with `control: true`. */
  readonly viewOnly: boolean
  /** The gateway's origin, `http://127.0.0.1:<port>`. */
  readonly origin: string
  /** The observed Chromium's DevTools, behind the token relay: what an agent's browser tool drives. */
  readonly cdp: SandboxBrowserCdp
  /** A new single-connection URL that opens noVNC on the container's display. */
  issueUrl(): IssuedObserverUrl
  /** Stops the gateway, ends open connections and removes the container. Safe to call twice. */
  close(): Promise<void>
}

const CONTAINER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
const ALPHANUMERIC = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
// VNC authentication uses at most eight characters of a password.
const SECRET_LENGTH = 8
const OUTPUT_LIMIT = 1_000_000
const DOCKER_TIMEOUT_MS = 120_000
const READY_POLL_MS = 250
const OBSERVER_PATH = /^\/observer\/([A-Za-z0-9_-]{43})\/([A-Za-z0-9_./-]*)$/

function randomBase64(bytes: number, encoding: 'base64' | 'base64url'): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString(encoding)
}

function generatePassword(): string {
  // Rejection sampling keeps every character equally likely: bytes at or past the largest multiple
  // of the alphabet's length are drawn again instead of wrapping onto the first characters.
  const limit = 256 - (256 % ALPHANUMERIC.length)
  let out = ''
  while (out.length < SECRET_LENGTH) {
    for (const byte of crypto.getRandomValues(new Uint8Array(SECRET_LENGTH))) {
      if (byte < limit && out.length < SECRET_LENGTH)
        out += ALPHANUMERIC[byte % ALPHANUMERIC.length]
    }
  }
  return out
}

async function docker(
  runner: DockerRunner,
  args: readonly string[],
  what: string,
  options: { readonly input?: string; readonly timeoutMs?: number } = {},
): Promise<string> {
  const result = await runner(args, {
    timeoutMs: options.timeoutMs ?? DOCKER_TIMEOUT_MS,
    maxOutputBytes: OUTPUT_LIMIT,
    ...(options.input === undefined ? {} : { input: options.input }),
  })
  if (result.timedOut) throw new BrowserObserverError(`docker ${what} timed out`)
  if (result.code !== 0)
    throw new BrowserObserverError(
      `docker ${what} exited ${String(result.code)}: ${result.stderr.trim().slice(-2000)}`,
    )
  return result.stdout
}

async function ensureImage(
  runner: DockerRunner,
  image: string,
  build: boolean,
  timeoutMs: number,
): Promise<void> {
  const inspected = await runner(['image', 'inspect', '--format', '{{.Id}}', image], {
    timeoutMs: DOCKER_TIMEOUT_MS,
    maxOutputBytes: OUTPUT_LIMIT,
  })
  if (inspected.code === 0 || image !== SANDBOX_BROWSER_IMAGE) return
  if (!build)
    throw new BrowserObserverError(
      `the observer image ${image} is missing and build is off; build it from SANDBOX_BROWSER_DOCKERFILE`,
    )
  await docker(runner, ['build', '--tag', image, '-'], `build ${image}`, {
    input: SANDBOX_BROWSER_DOCKERFILE,
    timeoutMs,
  })
}

function runArgs(
  options: SandboxBrowserObserverOptions,
  image: string,
  viewOnly: boolean,
): string[] {
  const labels = { ...options.labels, [SANDBOX_BROWSER_LABEL]: '1' }
  return [
    'run',
    '--detach',
    '--name',
    options.name,
    ...Object.entries(labels).flatMap(([key, value]) => ['--label', `${key}=${value}`]),
    '--publish',
    `127.0.0.1::${String(SANDBOX_BROWSER_NOVNC_PORT)}`,
    '--publish',
    `127.0.0.1::${String(SANDBOX_BROWSER_CDP_PORT)}`,
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--read-only',
    '--tmpfs',
    '/tmp',
    '--tmpfs',
    '/run/observer:mode=700,uid=1000,gid=1000',
    '--shm-size',
    '512m',
    '--pids-limit',
    '1024',
    '--env',
    `LOOPZERO_OBSERVER_VIEW_ONLY=${viewOnly ? '1' : '0'}`,
    ...(options.startUrl === undefined
      ? []
      : ['--env', `LOOPZERO_OBSERVER_START_URL=${options.startUrl}`]),
    image,
  ]
}

function validate(options: SandboxBrowserObserverOptions): void {
  if (typeof options.name !== 'string' || !CONTAINER_NAME.test(options.name))
    throw new BrowserObserverError(
      `name must match ${CONTAINER_NAME.source}, got ${JSON.stringify(options.name)}`,
    )
  if (options.startUrl !== undefined) {
    let protocol = ''
    try {
      protocol = new URL(options.startUrl).protocol
    } catch (error) {
      throw new BrowserObserverError(`startUrl is not a URL: ${options.startUrl}`, { cause: error })
    }
    if (protocol !== 'http:' && protocol !== 'https:')
      throw new BrowserObserverError(`startUrl must be http: or https:, got ${protocol}`)
  }
}

/**
 * Opens a WebSocket to websockify on `port` and resolves once the first binary frame starts with
 * `RFB `: x11vnc is up behind it. Rejects on any other answer, a closed socket or `timeoutMs`.
 */
function probeRfb(port: number, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1')
    let received = Buffer.alloc(0)
    const timer = setTimeout(() => {
      finish(new Error('no RFB greeting in time'))
    }, timeoutMs)
    const finish = (error?: Error): void => {
      clearTimeout(timer)
      socket.destroy()
      if (error === undefined) resolve()
      else reject(error)
    }
    socket.once('error', (error) => {
      finish(error)
    })
    socket.once('close', () => {
      finish(new Error('the connection closed before an RFB greeting'))
    })
    socket.once('connect', () => {
      socket.write(
        [
          'GET /websockify HTTP/1.1',
          `Host: 127.0.0.1:${String(port)}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          'Sec-WebSocket-Version: 13',
          `Sec-WebSocket-Key: ${randomBase64(16, 'base64')}`,
          'Sec-WebSocket-Protocol: binary',
          '',
          '',
        ].join('\r\n'),
      )
    })
    socket.on('data', (chunk: Buffer) => {
      received = Buffer.concat([received, chunk])
      const end = received.indexOf('\r\n\r\n')
      if (end < 0) return
      if (!received.subarray(0, end).toString('latin1').startsWith('HTTP/1.1 101')) {
        finish(new Error(`websockify answered ${received.subarray(0, end).toString('latin1')}`))
        return
      }
      const frame = received.subarray(end + 4)
      // A short unmasked server frame: FIN+opcode, a 7-bit length, then the payload.
      if (frame.length < 6) return
      if (frame.subarray(2, 6).toString('latin1') === 'RFB ') finish()
      else finish(new Error('the first frame is not an RFB greeting'))
    })
  })
}

async function waitForRfb(port: number, timeoutMs: number, now: () => number): Promise<void> {
  const deadline = now() + timeoutMs
  let last: unknown
  while (now() < deadline) {
    try {
      await probeRfb(port, Math.max(1, Math.min(5_000, deadline - now())))
      return
    } catch (error) {
      last = error
      await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS))
    }
  }
  throw new BrowserObserverError(
    `the observer did not answer the RFB handshake within ${String(timeoutMs)} ms`,
    { cause: last },
  )
}

/** The request's path without its query: the gateway routes on nothing else. */
function pathOf(request: IncomingMessage): string {
  return (request.url ?? '/').split('?')[0] ?? '/'
}

/** The host port docker published `containerPort` on, on loopback; refuses any other binding. */
async function publishedPort(
  runner: DockerRunner,
  name: string,
  containerPort: number,
): Promise<number> {
  const published = await docker(
    runner,
    ['port', name, `${String(containerPort)}/tcp`],
    `port ${name} ${String(containerPort)}`,
  )
  const mapped = /^127\.0\.0\.1:(\d+)$/m.exec(published.trim())
  if (mapped === null)
    throw new BrowserObserverError(
      `docker published no loopback port for ${name}:${String(containerPort)}: ${published.trim()}`,
    )
  return Number(mapped[1])
}

/** Resolves once the CDP relay at `endpoint` answers `/json/version` with 200 for `headers`. */
async function waitForCdp(
  endpoint: string,
  headers: Readonly<Record<string, string>>,
  timeoutMs: number,
  now: () => number,
): Promise<void> {
  const deadline = now() + timeoutMs
  let last: unknown
  while (now() < deadline) {
    try {
      const answer = await fetch(`${endpoint}/json/version`, {
        headers,
        signal: AbortSignal.timeout(Math.max(1, Math.min(5_000, deadline - now()))),
      })
      if (answer.ok) return
      last = new Error(`the CDP relay answered HTTP ${String(answer.status)}`)
    } catch (error) {
      last = error
    }
    await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS))
  }
  throw new BrowserObserverError(
    `the observer's CDP relay did not answer within ${String(timeoutMs)} ms`,
    { cause: last },
  )
}

function refuse(response: ServerResponse, status: number, message: string): void {
  response.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(`${message}\n`)
}

const REFUSAL = {
  unknown: [404, 'Not Found', 'unknown observer token'],
  expired: [410, 'Gone', 'observer token expired'],
  spent: [410, 'Gone', 'observer token already used'],
} as const

interface Gateway {
  readonly origin: string
  close(): Promise<void>
}

/** The loopback gateway in front of websockify on `upstreamPort`, gated by `tickets`. */
async function startGateway(
  upstreamPort: number,
  tickets: ReturnType<typeof createObserverTickets>,
): Promise<Gateway> {
  const open = new Set<Socket | Duplex>()
  const track = (socket: Socket | Duplex): void => {
    open.add(socket)
    socket.once('close', () => {
      open.delete(socket)
    })
  }
  const serveFile = (request: IncomingMessage, response: ServerResponse): void => {
    const match = OBSERVER_PATH.exec(pathOf(request))
    if (match === null || match[2].split('/').includes('..')) {
      refuse(response, 404, 'not found')
      return
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      refuse(response, 405, 'method not allowed')
      return
    }
    const state = tickets.check(match[1])
    if (state !== 'ok' && state !== 'spent') {
      const [status, , message] = REFUSAL[state]
      refuse(response, status, message)
      return
    }
    if (match[2] === 'websockify') {
      refuse(response, 426, 'the screen is a WebSocket')
      return
    }
    const upstream = httpRequest(
      { host: '127.0.0.1', port: upstreamPort, path: `/${match[2]}`, method: request.method },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, {
          ...(answer.headers['content-type'] === undefined
            ? {}
            : { 'content-type': answer.headers['content-type'] }),
          ...(answer.headers['content-length'] === undefined
            ? {}
            : { 'content-length': answer.headers['content-length'] }),
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        })
        answer.pipe(response)
      },
    )
    upstream.once('error', (error) => {
      if (!response.headersSent)
        refuse(response, 502, `the observer container did not answer: ${error.message}`)
      else response.destroy(error)
    })
    upstream.end()
  }
  const server = createServer(serveFile)
  server.on('connection', track)
  server.on('upgrade', (request: IncomingMessage, client: Duplex, head: Buffer) => {
    track(client)
    const match = OBSERVER_PATH.exec(pathOf(request))
    const answer = (status: number, reason: string, message: string): void => {
      client.end(
        `HTTP/1.1 ${String(status)} ${reason}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${String(Buffer.byteLength(message))}\r\n\r\n${message}`,
      )
    }
    if (match?.[2] !== 'websockify') {
      answer(404, 'Not Found', 'not found')
      return
    }
    const state = tickets.spend(match[1])
    if (state !== 'ok') {
      const [status, reason, message] = REFUSAL[state]
      answer(status, reason, message)
      return
    }
    const upstream = connect(upstreamPort, '127.0.0.1')
    track(upstream)
    const both = (): void => {
      client.destroy()
      upstream.destroy()
    }
    upstream.once('error', both)
    client.once('error', both)
    upstream.once('connect', () => {
      const headers: string[] = []
      for (let index = 0; index + 1 < request.rawHeaders.length; index += 2) {
        const name = request.rawHeaders[index] ?? ''
        if (name.toLowerCase() === 'host') continue
        headers.push(`${name}: ${request.rawHeaders[index + 1] ?? ''}`)
      }
      upstream.write(
        `GET /websockify HTTP/1.1\r\nHost: 127.0.0.1:${String(upstreamPort)}\r\n${headers.join('\r\n')}\r\n\r\n`,
      )
      if (head.length > 0) upstream.write(head)
      client.pipe(upstream).pipe(client)
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo
  return {
    origin: `http://127.0.0.1:${String(port)}`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of open) socket.destroy()
        server.close(() => {
          resolve()
        })
      }),
  }
}

/**
 * Starts the observer container and its loopback gateway. Builds {@link SANDBOX_BROWSER_IMAGE} when
 * it is missing, writes a fresh VNC password into the container, and resolves once the container
 * answers the RFB handshake. A failure after `docker run` removes the container before it throws.
 */
export async function startSandboxBrowserObserver(
  options: SandboxBrowserObserverOptions,
): Promise<SandboxBrowserObserver> {
  validate(options)
  const runner = options.runner ?? defaultDockerRunner()
  const now = options.now ?? Date.now
  const image = options.image ?? SANDBOX_BROWSER_IMAGE
  const viewOnly = options.control !== true
  const tickets = createObserverTickets({
    ...(options.ticketTtlMs === undefined ? {} : { ttlMs: options.ticketTtlMs }),
    now,
  })
  await ensureImage(runner, image, options.build !== false, options.buildTimeoutMs ?? 900_000)
  await docker(runner, runArgs(options, image, viewOnly), `run ${options.name}`)
  const remove = async (): Promise<void> => {
    await docker(runner, ['rm', '--force', options.name], `rm ${options.name}`)
  }
  const password = generatePassword()
  const cdpHeaders = { Authorization: `Bearer ${randomBase64(32, 'base64url')}` }
  let gateway: Gateway
  let cdpEndpoint: string
  try {
    // Both secrets go over stdin, so neither is ever on a command line the host's `ps` shows.
    await docker(
      runner,
      [
        'exec',
        '--interactive',
        options.name,
        'sh',
        '-c',
        [
          'umask 077',
          'IFS= read -r password',
          'IFS= read -r token',
          'printf "%s\\n" "$token" > /run/observer/cdp-token.part',
          'mv /run/observer/cdp-token.part /run/observer/cdp-token',
          'printf "%s\\n" "$password" > /run/observer/passwd.part',
          'mv /run/observer/passwd.part /run/observer/passwd',
        ].join(' && '),
      ],
      `exec ${options.name} (VNC password and CDP token)`,
      { input: `${password}\n${cdpHeaders.Authorization.slice('Bearer '.length)}\n` },
    )
    const upstreamPort = await publishedPort(runner, options.name, SANDBOX_BROWSER_NOVNC_PORT)
    const cdpPort = await publishedPort(runner, options.name, SANDBOX_BROWSER_CDP_PORT)
    const readyTimeoutMs = options.readyTimeoutMs ?? 60_000
    await waitForRfb(upstreamPort, readyTimeoutMs, now)
    cdpEndpoint = `http://127.0.0.1:${String(cdpPort)}`
    await waitForCdp(cdpEndpoint, cdpHeaders, readyTimeoutMs, now)
    gateway = await startGateway(upstreamPort, tickets)
  } catch (error) {
    await remove().catch((removal: unknown) => {
      throw new BrowserObserverError(
        `${error instanceof Error ? error.message : String(error)}; removing ${options.name} failed too`,
        { cause: removal },
      )
    })
    throw error
  }
  let closing: Promise<void> | undefined
  return {
    containerName: options.name,
    viewOnly,
    origin: gateway.origin,
    cdp: { endpoint: cdpEndpoint, headers: cdpHeaders },
    issueUrl() {
      const { token, expiresAt } = tickets.issue()
      const query = new URLSearchParams({
        autoconnect: '1',
        reconnect: '0',
        resize: 'scale',
        view_only: viewOnly ? '1' : '0',
        path: `observer/${token}/websockify`,
      })
      // The password rides in the fragment, which never leaves the browser; noVNC reads it there.
      const fragment = new URLSearchParams({ view_only: viewOnly ? '1' : '0', password })
      return {
        url: `${gateway.origin}/observer/${token}/vnc.html?${query.toString()}#${fragment.toString()}`,
        expiresAt,
      }
    },
    close() {
      closing ??= gateway.close().then(remove)
      return closing
    },
  }
}
