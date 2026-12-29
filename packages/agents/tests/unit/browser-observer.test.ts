import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { DockerRunner, DockerRunResult } from 'loopzero-sdk/sandbox'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'

import {
  BrowserObserverError,
  createObserverTickets,
  SANDBOX_BROWSER_DOCKERFILE,
  SANDBOX_BROWSER_IMAGE,
  SANDBOX_BROWSER_PUBLISHED_IMAGE,
  prepareSandboxBrowserImage,
  startSandboxBrowserObserver,
} from '../../src/sandbox-backends-entry.js'
import type { SandboxBrowserObserver } from '../../src/sandbox-backends-entry.js'

const RFB_GREETING = 'RFB 003.008\n'

describe('observer tickets', () => {
  it('lets a token load the page until it expires and open exactly one connection', () => {
    let clock = 1_000
    const tickets = createObserverTickets({ ttlMs: 500, now: () => clock })
    const { token, expiresAt } = tickets.issue()
    expect(expiresAt).toBe(1_500)
    expect(tickets.check(token)).toBe('ok')
    expect(tickets.spend(token)).toBe('ok')
    expect(tickets.spend(token)).toBe('spent')
    expect(tickets.check(token)).toBe('spent')
    clock = 1_500
    expect(tickets.check(token)).toBe('expired')
  })

  it('refuses a token past its lifetime even if it was never used', () => {
    let clock = 0
    const tickets = createObserverTickets({ ttlMs: 100, now: () => clock })
    const { token } = tickets.issue()
    clock = 100
    expect(tickets.check(token)).toBe('expired')
    expect(tickets.spend(token)).toBe('expired')
    // An expired token is forgotten once spent: it never comes back as usable.
    expect(tickets.spend(token)).toBe('unknown')
  })

  it('answers unknown for a token it never issued, an empty one and a non-string', () => {
    const tickets = createObserverTickets()
    tickets.issue()
    expect(tickets.check('x'.repeat(43))).toBe('unknown')
    expect(tickets.spend('')).toBe('unknown')
    expect(tickets.spend(42 as unknown as string)).toBe('unknown')
  })

  it('drops the oldest token once maxOutstanding are held', () => {
    const tickets = createObserverTickets({ maxOutstanding: 2 })
    const first = tickets.issue().token
    const second = tickets.issue().token
    const third = tickets.issue().token
    expect(tickets.check(first)).toBe('unknown')
    expect(tickets.check(second)).toBe('ok')
    expect(tickets.check(third)).toBe('ok')
  })

  it('refuses a lifetime that is not a positive integer', () => {
    expect(() => createObserverTickets({ ttlMs: 0 })).toThrow(BrowserObserverError)
    expect(() => createObserverTickets({ maxOutstanding: 1.5 })).toThrow(/maxOutstanding/)
  })
})

/** Stands in for websockify: serves `/vnc.html` and greets every WebSocket with the RFB version. */
async function fakeWebsockify(): Promise<{
  readonly port: number
  readonly upgrades: string[]
  /** The Authorization headers `/json/version` was asked with, as the CDP relay would see them. */
  readonly cdpAuthorizations: string[]
  readonly close: () => Promise<void>
}> {
  const upgrades: string[] = []
  const cdpAuthorizations: string[] = []
  const sockets = new WebSocketServer({ noServer: true })
  const server: Server = createServer((request, response) => {
    if (request.url === '/json/version') {
      cdpAuthorizations.push(request.headers.authorization ?? '')
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{"Browser":"Chrome/stand-in"}')
      return
    }
    if (request.url === '/vnc.html') {
      response.writeHead(200, { 'content-type': 'text/html' })
      response.end('<title>noVNC</title>')
      return
    }
    response.writeHead(404)
    response.end()
  })
  server.on('upgrade', (request, socket, head) => {
    upgrades.push(request.url ?? '')
    sockets.handleUpgrade(request, socket, head, (client) => client.send(Buffer.from(RFB_GREETING)))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as AddressInfo).port,
    upgrades,
    cdpAuthorizations,
    close: async () => {
      for (const client of sockets.clients) client.terminate()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

interface RecordedRun {
  readonly args: readonly string[]
  readonly input?: string | Buffer
}

function fakeDocker(
  port: number,
  overrides: {
    readonly imagePresent?: boolean
    /** The registry has the image. */
    readonly published?: boolean
    /** The container ended by itself, and this is what it wrote. */
    readonly endedWith?: string
    readonly failExec?: boolean
    readonly failRun?: boolean
    /** What `docker ps` and `docker network ls` find on the profile. */
    readonly held?: string
    readonly onRun?: (args: readonly string[]) => void
  } = {},
): { readonly runner: DockerRunner; readonly calls: RecordedRun[] } {
  const calls: RecordedRun[] = []
  const ok = (stdout = ''): DockerRunResult => ({ stdout, stderr: '', code: 0, timedOut: false })
  const runner: DockerRunner = (args, opts) => {
    calls.push({ args, ...(opts.input === undefined ? {} : { input: opts.input }) })
    if (args[0] === 'image')
      return Promise.resolve(
        overrides.imagePresent === false
          ? { stdout: '', stderr: 'No such image', code: 1, timedOut: false }
          : ok('sha256:abc\n'),
      )
    if (args[0] === 'pull' && overrides.published !== true)
      return Promise.resolve({ stdout: '', stderr: 'denied', code: 1, timedOut: false })
    if (overrides.endedWith !== undefined && args[0] === 'inspect')
      return Promise.resolve(ok('false\n'))
    if (overrides.endedWith !== undefined && args[0] === 'logs')
      return Promise.resolve({ ...ok(), stderr: overrides.endedWith })
    if (args[0] === 'exec' && overrides.failExec === true)
      return Promise.resolve({ stdout: '', stderr: 'no such container', code: 1, timedOut: false })
    if (args[0] === 'run') {
      overrides.onRun?.(args)
      if (overrides.failRun === true)
        return Promise.resolve({ stdout: '', stderr: 'bad flag', code: 125, timedOut: false })
    }
    if (args[0] === 'ps' || args[1] === 'ls') return Promise.resolve(ok(overrides.held ?? ''))
    if (args[0] === 'port') return Promise.resolve(ok(`127.0.0.1:${String(port)}\n`))
    return Promise.resolve(ok(args[0] === 'run' ? 'c0ffee\n' : ''))
  }
  return { runner, calls }
}

/** Opens `url` as a WebSocket; resolves with the first message, or the HTTP status of a refusal. */
function openScreen(
  url: string,
): Promise<{ readonly greeting?: string; readonly status?: number }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, ['binary'])
    socket.once('message', (data: Buffer) => {
      socket.close()
      resolve({ greeting: data.toString('latin1') })
    })
    socket.once('unexpected-response', (_request, response) => {
      resolve({ status: response.statusCode ?? 0 })
      socket.terminate()
    })
    socket.once('error', (error) => reject(error))
  })
}

/** The WebSocket URL noVNC would open for an issued page URL: its `path` parameter on the same origin. */
function screenUrl(pageUrl: string): string {
  const page = new URL(pageUrl)
  return `ws://${page.host}/${page.searchParams.get('path') ?? ''}`
}

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function started(
  options: {
    readonly control?: boolean
    readonly now?: () => number
    readonly profileDir?: string
  } = {},
): Promise<{
  readonly observer: SandboxBrowserObserver
  readonly calls: RecordedRun[]
  readonly upstream: Awaited<ReturnType<typeof fakeWebsockify>>
}> {
  const upstream = await fakeWebsockify()
  cleanups.push(upstream.close)
  const { runner, calls } = fakeDocker(upstream.port)
  const observer = await startSandboxBrowserObserver({
    name: 'observer-unit',
    runner,
    labels: { 'app.session': 's1' },
    ...options,
  })
  cleanups.push(() => observer.close())
  return { observer, calls, upstream }
}

describe('startSandboxBrowserObserver', () => {
  it('starts view-only by default: x11vnc is told so, and the URL asks noVNC for view-only', async () => {
    const { observer, calls } = await started()
    const run = calls.find((call) => call.args[0] === 'run')?.args ?? []
    expect(run).toContain('LOOPZERO_OBSERVER_VIEW_ONLY=1')
    expect(observer.viewOnly).toBe(true)
    const url = new URL(observer.issueUrl().url)
    expect(url.searchParams.get('view_only')).toBe('1')
  })

  it('lets the watcher control only when asked', async () => {
    const { observer, calls } = await started({ control: true })
    expect(calls.find((call) => call.args[0] === 'run')?.args).toContain(
      'LOOPZERO_OBSERVER_VIEW_ONLY=0',
    )
    expect(observer.viewOnly).toBe(false)
    expect(new URL(observer.issueUrl().url).searchParams.get('view_only')).toBe('0')
  })

  it('publishes the container on loopback only, hardened, labelled, and binds its gateway to loopback', async () => {
    const { observer, calls } = await started()
    const run = calls.find((call) => call.args[0] === 'run')?.args ?? []
    expect(run.join(' ')).toContain('--publish 127.0.0.1::6080')
    expect(run.join(' ')).toContain('--cap-drop ALL')
    expect(run.join(' ')).toContain('--security-opt no-new-privileges')
    expect(run.join(' ')).toContain('--label app.session=s1')
    expect(run.join(' ')).toContain('--label loopzero.browser-observer=1')
    expect(run.at(-1)).toBe(SANDBOX_BROWSER_IMAGE)
    expect(observer.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  })

  it('writes the VNC password over stdin, never on a command line, and carries it only in the fragment', async () => {
    const { observer, calls } = await started()
    const exec = calls.find((call) => call.args[0] === 'exec')
    const [password = ''] = String(exec?.input ?? '').split('\n')
    expect(password).toMatch(/^[0-9A-Za-z]{8}$/)
    expect(calls.flatMap((call) => call.args).join(' ')).not.toContain(password)
    const url = new URL(observer.issueUrl().url)
    expect(new URLSearchParams(url.hash.slice(1)).get('password')).toBe(password)
    expect(url.search).not.toContain(password)
    expect(url.pathname).not.toContain(password)
  })

  it('publishes the CDP relay on loopback only and hands out its endpoint with a bearer token sent over stdin', async () => {
    const { observer, calls, upstream } = await started()
    const run = calls.find((call) => call.args[0] === 'run')?.args ?? []
    expect(run.join(' ')).toContain('--publish 127.0.0.1::9222')
    expect(run.join(' ')).not.toMatch(/--publish (0\.0\.0\.0:)?9222/)
    const [, token = ''] = String(calls.find((call) => call.args[0] === 'exec')?.input ?? '').split(
      '\n',
    )
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(observer.cdp.headers).toEqual({ Authorization: `Bearer ${token}` })
    expect(observer.cdp.lifelineHeaders).toMatchObject(observer.cdp.headers)
    expect(observer.cdp.endpoint).toBe(`http://127.0.0.1:${String(upstream.port)}`)
    expect(calls.flatMap((call) => call.args).join(' ')).not.toContain(token)
    // The start waited for the relay with that token before resolving.
    expect(upstream.cdpAuthorizations).toContain(`Bearer ${token}`)
  })

  it('serves the noVNC page and opens the screen once through an issued URL', async () => {
    const { observer, upstream } = await started()
    const { url } = observer.issueUrl()
    const page = await fetch(url)
    expect(page.status).toBe(200)
    expect(page.headers.get('cache-control')).toBe('no-store')
    expect(await page.text()).toContain('noVNC')
    expect(await openScreen(screenUrl(url))).toEqual({ greeting: RFB_GREETING })
    // The upstream saw the readiness probe and the one connection, both on websockify's own path.
    expect(upstream.upgrades.at(-1)).toBe('/websockify')
    expect(await openScreen(screenUrl(url))).toEqual({ status: 410 })
  })

  it('refuses a wrong token for the page and the screen, and opens nothing upstream', async () => {
    const { observer, upstream } = await started()
    const before = upstream.upgrades.length
    const wrong = `${observer.origin}/observer/${'A'.repeat(43)}/`
    expect((await fetch(`${wrong}vnc.html`)).status).toBe(404)
    expect(await openScreen(`${wrong.replace('http:', 'ws:')}websockify`)).toEqual({ status: 404 })
    expect((await fetch(`${observer.origin}/vnc.html`)).status).toBe(404)
    expect(upstream.upgrades.length).toBe(before)
  })

  it('refuses an expired URL for the page and the screen', async () => {
    let clock = Date.now()
    const { observer } = await started({ now: () => clock })
    const { url, expiresAt } = observer.issueUrl()
    clock = expiresAt
    expect((await fetch(url)).status).toBe(410)
    expect(await openScreen(screenUrl(url))).toEqual({ status: 410 })
  })

  it('removes its container by name on close, once', async () => {
    const { observer, calls } = await started()
    await Promise.all([observer.close(), observer.close()])
    expect(calls.filter((call) => call.args[0] === 'rm').map((call) => call.args)).toEqual([
      ['rm', '--force', 'observer-unit'],
    ])
  })

  it('removes the container when a step after docker run fails', async () => {
    const upstream = await fakeWebsockify()
    cleanups.push(upstream.close)
    const { runner, calls } = fakeDocker(upstream.port, { failExec: true })
    await expect(startSandboxBrowserObserver({ name: 'observer-failed', runner })).rejects.toThrow(
      /exec observer-failed/,
    )
    expect(calls.slice(-2).map((call) => call.args)).toEqual([
      ['rm', '--force', 'observer-failed'],
      ['network', 'rm', 'observer-failed'],
    ])
  })

  it('builds the pinned image from its Dockerfile on stdin when it is missing, and refuses when build is off', async () => {
    const upstream = await fakeWebsockify()
    cleanups.push(upstream.close)
    const { runner, calls } = fakeDocker(upstream.port, { imagePresent: false })
    const observer = await startSandboxBrowserObserver({ name: 'observer-build', runner })
    cleanups.push(() => observer.close())
    const build = calls.find((call) => call.args[0] === 'build')
    expect(build?.args).toEqual(['build', '--tag', SANDBOX_BROWSER_IMAGE, '-'])
    expect(build?.input).toBe(SANDBOX_BROWSER_DOCKERFILE)
    expect(SANDBOX_BROWSER_DOCKERFILE).toMatch(/^FROM debian:trixie-slim@sha256:[0-9a-f]{64}$/m)
    // DevTools listens only inside the container; the published port is the relay that checks the token.
    expect(SANDBOX_BROWSER_DOCKERFILE).toContain(
      '--remote-debugging-address=127.0.0.1 --remote-debugging-port=9223',
    )
    expect(SANDBOX_BROWSER_DOCKERFILE).toContain('hmac.compare_digest')
    // The relay's byte strings keep their escapes: a raw CR LF there is a Python syntax error.
    expect(SANDBOX_BROWSER_DOCKERFILE).toContain('while b"\\r\\n\\r\\n" not in data:')
    expect(SANDBOX_BROWSER_DOCKERFILE).toMatch(/^EXPOSE 6080 9222$/m)
    await expect(
      startSandboxBrowserObserver({ name: 'observer-nobuild', runner, build: false }),
    ).rejects.toThrow(/build is off/)
  })

  it('downloads the published image in place of a build, and builds when it cannot', async () => {
    const upstream = await fakeWebsockify()
    cleanups.push(upstream.close)
    const commands = async (published: boolean) => {
      const { runner, calls } = fakeDocker(upstream.port, { imagePresent: false, published })
      await (await startSandboxBrowserObserver({ name: 'observer-image', runner })).close()
      return calls.map((call) => call.args)
    }
    const downloaded = await commands(true)
    expect(downloaded).toContainEqual([
      'tag',
      SANDBOX_BROWSER_PUBLISHED_IMAGE,
      SANDBOX_BROWSER_IMAGE,
    ])
    expect(downloaded.some(([command]) => command === 'build')).toBe(false)
    expect((await commands(false)).some(([command]) => command === 'build')).toBe(true)
  })

  it('fetches the image ahead of the first browser, and nothing when it is there', async () => {
    const commandsFor = async (imagePresent: boolean) => {
      const { runner, calls } = fakeDocker(0, { imagePresent, published: true })
      await prepareSandboxBrowserImage({ runner })
      return calls.map((call) => call.args[0])
    }
    expect(await commandsFor(false)).toEqual(['image', 'pull', 'tag'])
    expect(await commandsFor(true)).toEqual(['image'])
  })

  it('stops waiting when the container ends while starting, and says what it wrote', async () => {
    const closed = await fakeWebsockify()
    await closed.close()
    const { runner, calls } = fakeDocker(closed.port, { endedWith: 'No usable sandbox!' })
    await expect(startSandboxBrowserObserver({ name: 'observer-ended', runner })).rejects.toThrow(
      /ended while starting: No usable sandbox!/,
    )
    expect(calls.map((call) => call.args)).toContainEqual(['rm', '--force', 'observer-ended'])
  })

  it('gives the container a network of its own and removes it after the container', async () => {
    const { observer, calls } = await started()
    const run = calls.find((call) => call.args[0] === 'run')?.args ?? []
    expect(run[run.indexOf('--network') + 1]).toBe('observer-unit')
    const created = calls.findIndex((call) => call.args[1] === 'create')
    expect(created).toBeLessThan(calls.findIndex((call) => call.args[0] === 'run'))
    await observer.close()
    expect(calls.slice(-2).map((call) => call.args)).toEqual([
      ['rm', '--force', 'observer-unit'],
      ['network', 'rm', 'observer-unit'],
    ])
  })

  it('removes the container and its network when docker run itself fails', async () => {
    const { runner, calls } = fakeDocker(1, { failRun: true })
    await expect(startSandboxBrowserObserver({ name: 'observer-norun', runner })).rejects.toThrow(
      /bad flag/,
    )
    expect(calls.slice(-2).map((call) => call.args)).toEqual([
      ['rm', '--force', 'observer-norun'],
      ['network', 'rm', 'observer-norun'],
    ])
  })

  it('keeps the profile in a private host directory and lets the browser exit before removing it', async () => {
    const profileDir = join(mkdtempSync(join(tmpdir(), 'observer-profile-')), 'bot')
    cleanups.push(async () => rmSync(join(profileDir, '..'), { recursive: true }))
    const { observer, calls } = await started({ profileDir })
    expect(statSync(profileDir).mode & 0o777).toBe(0o700)
    const run = calls.find((call) => call.args[0] === 'run')?.args ?? []
    expect(run).toContain(`type=bind,src=${profileDir},dst=/profile`)
    await observer.close()
    expect(calls.slice(-3).map((call) => call.args.slice(0, 1))).toEqual([
      ['stop'],
      ['rm'],
      ['network'],
    ])
  })

  it('stops the container an earlier process left on the profile before it starts one', async () => {
    const profileDir = mkdtempSync(join(tmpdir(), 'observer-profile-'))
    cleanups.push(async () => rmSync(profileDir, { recursive: true }))
    const upstream = await fakeWebsockify()
    cleanups.push(upstream.close)
    const { runner, calls } = fakeDocker(upstream.port, { held: 'left0ver\n' })
    const observer = await startSandboxBrowserObserver({
      name: 'observer-next',
      profileDir,
      runner,
    })
    cleanups.push(() => observer.close())
    const before = calls.slice(
      0,
      calls.findIndex((call) => call.args[0] === 'run'),
    )
    expect(before.map((call) => call.args.join(' '))).toEqual(
      expect.arrayContaining(['stop -t 10 left0ver', 'rm --force left0ver']),
    )
  })

  it("hands docker a seccomp profile for Chromium's own sandbox and deletes the file afterwards", async () => {
    let path = ''
    let allowed: string[] = []
    const upstream = await fakeWebsockify()
    cleanups.push(upstream.close)
    const { runner } = fakeDocker(upstream.port, {
      onRun: (args) => {
        path = (args.find((arg) => arg.startsWith('seccomp=')) ?? '').slice('seccomp='.length)
        const profile = JSON.parse(readFileSync(path, 'utf8')) as {
          syscalls: { names: string[]; action: string; includes?: object; args?: object[] }[]
        }
        allowed = profile.syscalls
          .filter((rule) => rule.action === 'SCMP_ACT_ALLOW' && !rule.includes && !rule.args)
          .flatMap((rule) => rule.names)
      },
    })
    const observer = await startSandboxBrowserObserver({
      name: 'observer-sandboxed',
      chromiumSandbox: true,
      runner,
    })
    cleanups.push(() => observer.close())
    expect(allowed).toEqual(expect.arrayContaining(['chroot', 'clone', 'unshare']))
    expect(allowed).not.toContain('mount')
    expect(() => statSync(path)).toThrow(/ENOENT/)
  })

  it('refuses a profile directory docker would read as something else', async () => {
    for (const profileDir of ['relative/dir', '/tmp/a,readonly'])
      await expect(startSandboxBrowserObserver({ name: 'ok', profileDir })).rejects.toThrow(
        /profileDir/,
      )
  })

  it('refuses a container name docker would refuse and a start page that is not http', async () => {
    await expect(startSandboxBrowserObserver({ name: '-bad name' })).rejects.toThrow(
      BrowserObserverError,
    )
    await expect(
      startSandboxBrowserObserver({ name: 'ok', startUrl: 'file:///etc/passwd' }),
    ).rejects.toThrow(/http: or https:/)
  })
})
