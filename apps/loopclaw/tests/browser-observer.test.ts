/**
 * OC-77 noVNC observer on a started LoopClaw: `LOOPCLAW_BROWSER_OBSERVER` gives the control route
 * `/control/browser-observer`, which starts the observer container through the framework's
 * `startSandboxBrowserObserver` and answers a one-connection URL; `loopclaw observer` prints it.
 * Docker is a recording fake whose published port is a stand-in websockify; the real container runs
 * in `tests/live/browser-observer.live.test.ts`.
 */
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { mkdtempSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { DockerRunner } from 'loopzero-agents/sandbox'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'

import { type RunningLoopClaw, startLoopClaw } from '../src/composition.js'
import { observerCommand } from '../src/control-client/observer-command.js'
import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { readBrowserObserverMode } from '../src/sandbox/browser-observer.js'
import { capturingStream, fakeBuilders, TELEGRAM_AND_LINE } from './composition-fixtures.js'
import { FakeAgent } from './fakes.js'
import { runControlTurn, startForTools, stop, tempCwd } from './tool-start-fixtures.js'
import type { ToolStart } from './tool-start-fixtures.js'

const CONTROL_TOKEN = 'control-token-value-0123456789abcdef'
const RFB_GREETING = 'RFB 003.008\n'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** Stands in for the container's websockify: the noVNC page, and an RFB greeting on every WebSocket. */
async function fakeWebsockify(): Promise<number> {
  const sockets = new WebSocketServer({ noServer: true })
  // The same stand-in answers the CDP relay's readiness probe: the fake docker publishes both ports on it.
  const server = createServer((request, response) => {
    const known = request.url === '/vnc.html' || request.url === '/json/version'
    response.writeHead(known ? 200 : 404, { 'content-type': 'text/html' })
    response.end(request.url === '/vnc.html' ? '<title>noVNC</title>' : request.url === '/json/version' ? '{}' : '')
  })
  server.on('upgrade', (request, socket, head) => sockets.handleUpgrade(request, socket, head, (client) => client.send(Buffer.from(RFB_GREETING))))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        for (const client of sockets.clients) client.terminate()
        server.close(() => resolve())
      }),
  )
  return (server.address() as AddressInfo).port
}

function fakeDocker(port: number, ended: () => boolean = () => false): { readonly runner: DockerRunner; readonly calls: (readonly string[])[]; readonly inputs: string[] } {
  const calls: (readonly string[])[] = []
  const inputs: string[] = []
  const runner: DockerRunner = (args, opts) => {
    calls.push(args)
    if (opts.input !== undefined) inputs.push(String(opts.input))
    const stdout = args[0] === 'port' ? `127.0.0.1:${String(port)}\n` : args[0] === 'run' ? 'c0ffee\n' : args[0] === 'inspect' ? `${String(!ended())}\n` : ''
    return Promise.resolve({ stdout, stderr: '', code: 0, timedOut: false })
  }
  return { runner, calls, inputs }
}

async function start(extra: Record<string, string>, runner?: DockerRunner): Promise<{ readonly app: RunningLoopClaw; readonly base: string }> {
  const { builders } = fakeBuilders()
  const app = await startLoopClaw({
    env: {
      ...TELEGRAM_AND_LINE,
      LOOPCLAW_OWNERS: 'line:U-1',
      LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN,
      LOOPCLAW_STATE_DIR: mkdtempSync(join(tmpdir(), 'loopclaw-browser-observer-state-')),
      ...extra,
    },
    agentFactory: () => new FakeAgent({ frames: [] }),
    builders,
    signals: new EventEmitter(),
    exit: vi.fn(),
    streams: [capturingStream()],
    ...(runner === undefined ? {} : { browserObserverRunner: runner }),
  })
  cleanups.push(async () => {
    await app.loop.stopAll()
    await app.close()
  })
  await app.loop.ready
  return { app, base: `http://127.0.0.1:${String(app.address().port)}` }
}

const askForUrl = (base: string, token = CONTROL_TOKEN): Promise<Response> =>
  fetch(`${base}/control/browser-observer`, { method: 'POST', headers: { authorization: `Bearer ${token}` } })

function firstMessage(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, ['binary'])
    socket.once('message', (data: Buffer) => {
      socket.close()
      resolve(data.toString('latin1'))
    })
    socket.once('unexpected-response', (_request, response) => reject(new Error(`refused with ${String(response.statusCode)}`)))
    socket.once('error', reject)
  })
}

describe('LOOPCLAW_BROWSER_OBSERVER through startLoopClaw', () => {
  it('answers a view-only observer URL on the control route whose screen greets with RFB', async () => {
    const { runner, calls } = fakeDocker(await fakeWebsockify())
    const { base } = await start({ LOOPCLAW_BROWSER_OBSERVER: 'on' }, runner)

    const response = await askForUrl(base)

    expect(response.status).toBe(200)
    const body = (await response.json()) as { url: string; expiresAt: number; viewOnly: boolean }
    expect(body.viewOnly).toBe(true)
    const page = new URL(body.url)
    expect(page.hostname).toBe('127.0.0.1')
    expect(page.searchParams.get('view_only')).toBe('1')
    expect(await (await fetch(body.url)).text()).toContain('noVNC')
    expect(await firstMessage(`ws://${page.host}/${page.searchParams.get('path') ?? ''}`)).toBe(RFB_GREETING)
    const run = calls.find((args) => args[0] === 'run') ?? []
    expect(run).toContain('LOOPZERO_OBSERVER_VIEW_ONLY=1')
    expect(run).toContain('loopclaw.browser-observer=1')
  })

  it('keeps the browser profile in the workspace and starts the browser again after its container ended', async () => {
    let ended = false
    const { runner, calls } = fakeDocker(await fakeWebsockify(), () => ended)
    const { base } = await start({ LOOPCLAW_BROWSER_OBSERVER: 'on' }, runner)
    const runs = () => calls.filter((args) => args[0] === 'run')
    expect((await askForUrl(base)).status).toBe(200)
    expect((await askForUrl(base)).status).toBe(200)
    expect(runs()).toHaveLength(1)
    expect(runs()[0]?.join(' ')).toMatch(/src=\/\S+\/\.loopclaw\/observer-profile,dst=\/profile/)

    ended = true
    await vi.waitFor(() => expect(calls.some((args) => args[0] === 'rm')).toBe(true), { timeout: 10_000 })
    ended = false
    expect((await askForUrl(base)).status).toBe(200)
    expect(runs()).toHaveLength(2)
  }, 20_000)

  it('removes the observer container by name when the instance stops', async () => {
    const { runner, calls } = fakeDocker(await fakeWebsockify())
    const { app, base } = await start({ LOOPCLAW_BROWSER_OBSERVER: 'on' }, runner)
    expect((await askForUrl(base)).status).toBe(200)
    const run = calls.find((args) => args[0] === 'run') ?? []
    const name = run[run.indexOf('--name') + 1]

    await app.close()

    expect(calls.filter((args) => args[0] === 'rm')).toEqual([['rm', '--force', name]])
  })

  it('starts the observer with control when the setting is control', async () => {
    const { runner, calls } = fakeDocker(await fakeWebsockify())
    const { base } = await start({ LOOPCLAW_BROWSER_OBSERVER: 'control' }, runner)
    const body = (await (await askForUrl(base)).json()) as { viewOnly: boolean }
    expect(body.viewOnly).toBe(false)
    expect(calls.find((args) => args[0] === 'run')).toContain('LOOPZERO_OBSERVER_VIEW_ONLY=0')
  })

  it('refuses a request without the control token and starts nothing', async () => {
    const { runner, calls } = fakeDocker(await fakeWebsockify())
    const { base } = await start({ LOOPCLAW_BROWSER_OBSERVER: 'on' }, runner)
    expect((await askForUrl(base, 'wrong-token-value-0123456789abcdefgh')).status).toBe(401)
    expect(calls).toEqual([])
  })

  it('has no observer route while the setting is unset', async () => {
    const { base } = await start({})
    expect((await askForUrl(base)).status).toBe(404)
  })

  it('prints the URL with `loopclaw observer`', async () => {
    const { runner } = fakeDocker(await fakeWebsockify())
    const { app } = await start({ LOOPCLAW_BROWSER_OBSERVER: 'on' }, runner)
    let out = ''
    const code = await observerCommand([], {
      env: { LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN, LOOPCLAW_PORT: String(app.address().port) },
      homeDir: mkdtempSync(join(tmpdir(), 'loopclaw-observer-home-')),
      stdout: { write: (text: string) => (out += text) },
    })
    expect(code).toBe(0)
    expect(out).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/observer\/[A-Za-z0-9_-]{43}\/vnc\.html\?.*#.*password=/)
    expect(out).toContain('view-only, opens once')
  })
})

describe('the agent browser under LOOPCLAW_BROWSER_OBSERVER', () => {
  const started: ToolStart[] = []
  const dirs: (() => void)[] = []
  afterEach(async () => {
    for (const start of started.splice(0)) await stop(start)
    for (const remove of dirs.splice(0)) remove()
  })

  it("drives the observer container's Chromium through its CDP relay, with the token kept off the command line", async () => {
    const port = await fakeWebsockify()
    const { runner, inputs } = fakeDocker(port)
    const start = await startForTools(
      { LOOPCLAW_BROWSER_OBSERVER: 'on' },
      tempCwd(dirs),
      { detect: () => ({ ok: false as const, reason: 'bwrap not found on PATH' }), browser: { resolveCli: () => '/opt/fake/@playwright/mcp/cli.js', launch: () => Promise.resolve({ endpoint: 'http://127.0.0.1:4321', close: () => Promise.resolve() }) } },
      { browserObserverRunner: runner },
    )
    started.push(start)
    expect(start.error).toBeUndefined()
    expect(start.output()).toContain('chromium in the observer container')

    const options = await runControlTurn(start)

    const browser = options.mcpServers?.browser as { args?: string[]; env?: Record<string, string> } | undefined
    expect(browser?.args).toEqual(expect.arrayContaining(['--cdp-endpoint', `http://127.0.0.1:${String(port)}`]))
    const token = (inputs[0] ?? '').split('\n')[1] ?? ''
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(JSON.parse(browser?.env?.LOOPZERO_BROWSER_CDP_HEADERS ?? '{}')).toEqual({ Authorization: `Bearer ${token}` })
    expect(JSON.stringify(browser?.args)).not.toContain(token)
  })
})

describe('readBrowserObserverMode', () => {
  it('reads on as view-only and control as control', () => {
    expect(readBrowserObserverMode({ LOOPCLAW_BROWSER_OBSERVER: 'on', LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN })).toBe('view')
    expect(readBrowserObserverMode({ LOOPCLAW_BROWSER_OBSERVER: 'control', LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN })).toBe('control')
    expect(readBrowserObserverMode({})).toBe('off')
  })

  it('refuses any other value, naming the variable', () => {
    expect(() => readBrowserObserverMode({ LOOPCLAW_BROWSER_OBSERVER: 'yes', LOOPCLAW_CONTROL_TOKEN: CONTROL_TOKEN })).toThrow(LoopClawConfigError)
  })

  it('refuses an observer without a control token, since the URL is issued on the control route', () => {
    expect(() => readBrowserObserverMode({ LOOPCLAW_BROWSER_OBSERVER: 'on' })).toThrow(/needs LOOPCLAW_CONTROL_TOKEN/)
  })
})
