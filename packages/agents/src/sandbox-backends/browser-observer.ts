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

import { connect } from 'node:net'
import { isAbsolute } from 'node:path'

import { defaultDockerRunner } from 'loopzero-sdk/sandbox'
import type { DockerRunner } from 'loopzero-sdk/sandbox'

import {
  assertRunning,
  docker,
  DOCKER_TIMEOUT_MS,
  IMAGE_UID,
  labelsOf,
  OUTPUT_LIMIT,
  prepareProfile,
  releaseProfile,
  removeNetwork,
  STOP_SECONDS,
  watchExit,
  withSeccompFile,
} from './browser-container.js'
import { type Gateway, startGateway } from './observer-gateway.js'
import { BrowserObserverError, createObserverTickets } from './observer-tickets.js'
import {
  SANDBOX_BROWSER_CDP_PORT,
  SANDBOX_BROWSER_DOCKERFILE,
  SANDBOX_BROWSER_IMAGE,
  SANDBOX_BROWSER_NOVNC_PORT,
  SANDBOX_BROWSER_PROFILE_PATH,
  SANDBOX_BROWSER_PUBLISHED_IMAGE,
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
  /**
   * An absolute directory on the Docker host that keeps the browser's profile: its cookies, logins
   * and open tabs outlive the container. Created with mode 0700 when missing. One container uses a
   * profile at a time: a start stops the container an earlier process left on it. `close()` then
   * lets Chromium exit by itself, since the last half minute of cookies is written only there.
   * Omitted: a fresh profile that goes away with the container.
   */
  readonly profileDir?: string
  /**
   * Let the browser open public addresses only. A page on the loopback, on a private or link-local
   * network (the Docker host, a router, a cloud's metadata address) or on a name that resolves to one
   * is refused. Default `false`. It limits Chromium's own connections, not a program that breaks out
   * of Chromium.
   */
  readonly blockPrivateNetwork?: boolean
  /**
   * Run Chromium with its own sandbox, one user namespace per page process, under a seccomp profile
   * that allows it. The host has to allow unprivileged user namespaces in containers; where it does
   * not, the start fails. Default `false`: the container is then the only wall.
   */
  readonly chromiumSandbox?: boolean
  /** The image to run. Default {@link SANDBOX_BROWSER_IMAGE}, downloaded or built when missing. */
  readonly image?: string
  /**
   * Download {@link SANDBOX_BROWSER_PUBLISHED_IMAGE} when {@link SANDBOX_BROWSER_IMAGE} is missing,
   * which takes a fraction of a build. A download that fails falls back to the build. Default `true`.
   */
  readonly pull?: boolean
  /** Build {@link SANDBOX_BROWSER_IMAGE} when it is missing. Default `true`. */
  readonly build?: boolean
  /** How long an unused observer URL is accepted, in milliseconds. Default: one minute. */
  readonly ticketTtlMs?: number
  /** How long the container may take to answer the RFB handshake and the CDP relay. Default: 60 s. */
  readonly readyTimeoutMs?: number
  /** How long downloading or building the image may take. Default: 15 minutes each. */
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
  /**
   * `headers` for a client the browser must not outlive, such as the one that holds its requests: when
   * that connection ends, for a crash too, Chromium is killed. End it with the observer's `close()`,
   * which lets Chromium write its cookies first.
   */
  readonly lifelineHeaders: Readonly<Record<string, string>>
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
  /** Resolves when the container stops running, whoever stopped it; looked at every few seconds. */
  readonly exited: Promise<void>
  /** Stops the gateway, ends open connections and removes the container and its network. Safe to call twice. */
  close(): Promise<void>
}

const CONTAINER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
const ALPHANUMERIC = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
// VNC authentication uses at most eight characters of a password.
const SECRET_LENGTH = 8
const READY_POLL_MS = 250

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

async function ensureImage(
  runner: DockerRunner,
  image: string,
  options: Pick<SandboxBrowserObserverOptions, 'pull' | 'build' | 'buildTimeoutMs'>,
): Promise<void> {
  const timeoutMs = options.buildTimeoutMs ?? 900_000
  const inspected = await runner(['image', 'inspect', '--format', '{{.Id}}', image], {
    timeoutMs: DOCKER_TIMEOUT_MS,
    maxOutputBytes: OUTPUT_LIMIT,
  })
  if (inspected.code === 0 || image !== SANDBOX_BROWSER_IMAGE) return
  if (options.pull !== false) {
    const pulled = await runner(['pull', '--quiet', SANDBOX_BROWSER_PUBLISHED_IMAGE], {
      timeoutMs,
      maxOutputBytes: OUTPUT_LIMIT,
    })
    if (pulled.code === 0 && !pulled.timedOut) {
      await docker(runner, ['tag', SANDBOX_BROWSER_PUBLISHED_IMAGE, image], `tag ${image}`)
      return
    }
  }
  if (options.build === false)
    throw new BrowserObserverError(
      `the observer image ${image} is missing and build is off; build it from SANDBOX_BROWSER_DOCKERFILE`,
    )
  await docker(runner, ['build', '--tag', image, '-'], `build ${image}`, {
    input: SANDBOX_BROWSER_DOCKERFILE,
    timeoutMs,
  })
}

/**
 * Downloads or builds {@link SANDBOX_BROWSER_IMAGE} when it is missing, so that the first
 * {@link startSandboxBrowserObserver} does not wait for it.
 */
export async function prepareSandboxBrowserImage(
  options: Pick<SandboxBrowserObserverOptions, 'pull' | 'build' | 'buildTimeoutMs' | 'runner'> = {},
): Promise<void> {
  await ensureImage(options.runner ?? defaultDockerRunner(), SANDBOX_BROWSER_IMAGE, options)
}

function runArgs(
  options: SandboxBrowserObserverOptions,
  image: string,
  viewOnly: boolean,
  extra: {
    readonly user?: { readonly uid: number; readonly gid: number }
    readonly seccomp?: string
  },
): string[] {
  const { uid, gid } = extra.user ?? { uid: IMAGE_UID, gid: IMAGE_UID }
  return [
    'run',
    '--detach',
    '--name',
    options.name,
    ...labelsOf(options),
    // A network of its own: on docker's shared one, containers reach each other's ports.
    '--network',
    options.name,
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
    `/run/observer:mode=700,uid=${String(uid)},gid=${String(gid)}`,
    '--shm-size',
    '512m',
    '--pids-limit',
    '1024',
    '--env',
    `LOOPZERO_OBSERVER_VIEW_ONLY=${viewOnly ? '1' : '0'}`,
    ...(options.profileDir === undefined
      ? []
      : [
          '--user',
          `${String(uid)}:${String(gid)}`,
          '--mount',
          `type=bind,src=${options.profileDir},dst=${SANDBOX_BROWSER_PROFILE_PATH}`,
        ]),
    ...(extra.seccomp === undefined
      ? []
      : [
          '--security-opt',
          `seccomp=${extra.seccomp}`,
          '--env',
          'LOOPZERO_OBSERVER_CHROMIUM_SANDBOX=1',
        ]),
    ...(options.blockPrivateNetwork === true ? ['--env', 'LOOPZERO_OBSERVER_PUBLIC_ONLY=1'] : []),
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
  // docker reads `--mount` as comma separated fields.
  if (
    options.profileDir !== undefined &&
    (!isAbsolute(options.profileDir) || /[",\n]/.test(options.profileDir))
  )
    throw new BrowserObserverError(
      `profileDir must be an absolute path without commas or quotes, got ${JSON.stringify(options.profileDir)}`,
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

async function waitForRfb(
  port: number,
  timeoutMs: number,
  now: () => number,
  stillRunning: () => Promise<void>,
): Promise<void> {
  const deadline = now() + timeoutMs
  let last: unknown
  while (now() < deadline) {
    try {
      await probeRfb(port, Math.max(1, Math.min(5_000, deadline - now())))
      return
    } catch (error) {
      last = error
    }
    await stillRunning()
    await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS))
  }
  throw new BrowserObserverError(
    `the observer did not answer the RFB handshake within ${String(timeoutMs)} ms`,
    { cause: last },
  )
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
  stillRunning: () => Promise<void>,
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
    await stillRunning()
    await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS))
  }
  throw new BrowserObserverError(
    `the observer's CDP relay did not answer within ${String(timeoutMs)} ms`,
    { cause: last },
  )
}

const cdpAccess = (
  endpoint: string,
  headers: Readonly<Record<string, string>>,
): SandboxBrowserCdp => ({
  endpoint,
  headers,
  lifelineHeaders: { ...headers, 'X-LoopZero-Lifeline': '1' },
})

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
  await ensureImage(runner, image, options)
  const { profileDir } = options
  const user = profileDir === undefined ? undefined : prepareProfile(profileDir)
  if (profileDir !== undefined) await releaseProfile(runner, profileDir)
  const remove = async (): Promise<void> => {
    if (profileDir !== undefined)
      // A container that already ended has nothing left to stop; `rm` reports what else is wrong.
      await runner(['stop', '-t', String(STOP_SECONDS), options.name], {
        timeoutMs: DOCKER_TIMEOUT_MS,
        maxOutputBytes: OUTPUT_LIMIT,
      })
    await docker(runner, ['rm', '--force', options.name], `rm ${options.name}`)
    await removeNetwork(runner, options.name)
  }
  await docker(
    runner,
    ['network', 'create', ...labelsOf(options), options.name],
    `network create ${options.name}`,
  )
  const run = (seccomp?: string): Promise<string> =>
    docker(
      runner,
      runArgs(options, image, viewOnly, {
        ...(user === undefined ? {} : { user }),
        ...(seccomp === undefined ? {} : { seccomp }),
      }),
      `run ${options.name}`,
    )
  try {
    await (options.chromiumSandbox === true ? withSeccompFile(run) : run())
  } catch (error) {
    // `docker run` can leave a created container behind; without this its name stays taken.
    await remove().catch(() => undefined)
    throw error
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
    const stillRunning = (): Promise<void> => assertRunning(runner, options.name)
    await waitForRfb(upstreamPort, readyTimeoutMs, now, stillRunning)
    cdpEndpoint = `http://127.0.0.1:${String(cdpPort)}`
    await waitForCdp(cdpEndpoint, cdpHeaders, readyTimeoutMs, now, stillRunning)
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
  const watch = watchExit(runner, options.name)
  let closing: Promise<void> | undefined
  return {
    containerName: options.name,
    viewOnly,
    origin: gateway.origin,
    cdp: cdpAccess(cdpEndpoint, cdpHeaders),
    exited: watch.exited,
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
      closing ??= gateway.close().then(remove).finally(watch.stop)
      return closing
    },
  }
}
