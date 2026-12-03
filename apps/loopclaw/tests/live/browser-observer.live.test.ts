import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createInterface } from 'node:readline'

import { startSandboxBrowserObserver } from 'loopzero-agents/sandbox-backends'
import type { SandboxBrowserObserver } from 'loopzero-agents/sandbox-backends'
import { resolvePlaywrightMcpCli } from 'loopzero-host/browser'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import WebSocket from 'ws'

import { browserServer } from '../../src/tools/browser-server.js'
import { vncAuthResponse } from '../support/vnc-auth.js'

/**
 * OC-77 noVNC observer against a real Docker daemon: the framework builds the pinned observer image
 * (minutes on a cold cache), runs Chromium on Xvfb behind x11vnc, websockify and an authenticated
 * CDP relay. A URL it issues opens the RFB stream once; the agent's browser server, built by
 * `browserServer` as a `/control` turn builds it, drives that same Chromium through the relay; and a
 * VNC client sees the page it opened. Skipped, with a line saying why, where `docker info` fails.
 */
const dockerUp = spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0
if (!dockerUp) console.warn('browser-observer.live.test.ts skipped: `docker info` fails (no reachable Docker daemon)')

const NAME = `loopclaw-observer-live-${randomBytes(4).toString('hex')}`
const TICKET_TTL_MS = 4_000
const PAGE_TITLE = `observer-live-${randomBytes(4).toString('hex')}`
// The page's whole background, so a VNC client can count its pixels on the container's screen.
const PAGE_COLOR = { red: 0x12, green: 0x9a, blue: 0x56 }

interface Screen {
  /** Everything the server sent before the client closed. */
  readonly bytes: Buffer
  readonly status?: number
}

/**
 * Opens the screen WebSocket of an issued page URL (its `path` parameter on the same origin).
 * `reply` is sent after the first message; the socket closes once `enough` bytes arrived or on a refusal.
 */
function openScreen(pageUrl: string, options: { readonly reply?: Buffer; readonly enough: number }): Promise<Screen> {
  const page = new URL(pageUrl)
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://${page.host}/${page.searchParams.get('path') ?? ''}`, ['binary'])
    let bytes = Buffer.alloc(0)
    const timer = setTimeout(() => {
      socket.terminate()
      reject(new Error(`only ${String(bytes.length)} bytes arrived: ${bytes.toString('latin1')}`))
    }, 15_000)
    socket.on('message', (data: Buffer) => {
      const first = bytes.length === 0
      bytes = Buffer.concat([bytes, data])
      if (first && options.reply !== undefined) socket.send(options.reply)
      if (bytes.length >= options.enough) {
        clearTimeout(timer)
        socket.close()
        resolve({ bytes })
      }
    })
    socket.once('unexpected-response', (_request, response) => {
      clearTimeout(timer)
      socket.terminate()
      resolve({ bytes, status: response.statusCode ?? 0 })
    })
    socket.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })
}

/** What a VNC client learned: the framebuffer's size and how many of its pixels have the page's colour. */
interface FramebufferRead {
  readonly width: number
  readonly height: number
  readonly pagePixels: number
}

/**
 * A VNC client over an issued URL: version 3.8, VNC authentication with the password from the URL
 * fragment, a shared ClientInit, then one full raw FramebufferUpdate, whose pixels it counts.
 */
function readFramebuffer(pageUrl: string): Promise<FramebufferRead> {
  const page = new URL(pageUrl)
  const password = new URLSearchParams(page.hash.slice(1)).get('password') ?? ''
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://${page.host}/${page.searchParams.get('path') ?? ''}`, ['binary'])
    let buffer = Buffer.alloc(0)
    let step: 'version' | 'types' | 'challenge' | 'result' | 'init' | 'update' = 'version'
    let width = 0
    let height = 0
    let format = { bytes: 4, bigEndian: false, redMax: 255, greenMax: 255, blueMax: 255, redShift: 16, greenShift: 8, blueShift: 0 }
    const timer = setTimeout(() => fail(new Error(`stuck at ${step} with ${String(buffer.length)} bytes`)), 30_000)
    const fail = (error: Error): void => {
      clearTimeout(timer)
      socket.terminate()
      reject(error)
    }
    const take = (count: number): Buffer | undefined => {
      if (buffer.length < count) return undefined
      const out = buffer.subarray(0, count)
      buffer = buffer.subarray(count)
      return out
    }
    const advance = (): void => {
      for (;;) {
        if (step === 'version') {
          if (take(12) === undefined) return
          socket.send(Buffer.from('RFB 003.008\n', 'latin1'))
          step = 'types'
        } else if (step === 'types') {
          const count = buffer[0]
          if (count === undefined || buffer.length < 1 + count) return
          const types = [...(take(1 + count) ?? Buffer.alloc(0)).subarray(1)]
          if (!types.includes(2)) return fail(new Error(`no VNC authentication offered: ${types.join(',')}`))
          socket.send(Buffer.from([2]))
          step = 'challenge'
        } else if (step === 'challenge') {
          const challenge = take(16)
          if (challenge === undefined) return
          socket.send(vncAuthResponse(password, challenge))
          step = 'result'
        } else if (step === 'result') {
          const result = take(4)
          if (result === undefined) return
          if (result.readUInt32BE(0) !== 0) return fail(new Error('VNC authentication failed'))
          socket.send(Buffer.from([1]))
          step = 'init'
        } else if (step === 'init') {
          if (buffer.length < 24) return
          const nameLength = buffer.readUInt32BE(20)
          const init = take(24 + nameLength)
          if (init === undefined) return
          width = init.readUInt16BE(0)
          height = init.readUInt16BE(2)
          format = {
            bytes: (init[4] ?? 32) / 8,
            bigEndian: init[6] !== 0,
            redMax: init.readUInt16BE(8),
            greenMax: init.readUInt16BE(10),
            blueMax: init.readUInt16BE(12),
            redShift: init[14] ?? 16,
            greenShift: init[15] ?? 8,
            blueShift: init[16] ?? 0,
          }
          // SetEncodings: raw only; then one non-incremental update of the whole screen.
          socket.send(Buffer.from([2, 0, 0, 1, 0, 0, 0, 0]))
          const request = Buffer.alloc(10)
          request.writeUInt8(3, 0)
          request.writeUInt16BE(width, 6)
          request.writeUInt16BE(height, 8)
          socket.send(request)
          step = 'update'
        } else {
          // FramebufferUpdate: type, padding, rectangle count, then x, y, w, h, encoding and raw pixels.
          if (buffer.length < 16) return
          if (buffer[0] !== 0) return fail(new Error(`expected a FramebufferUpdate, got message ${String(buffer[0])}`))
          const w = buffer.readUInt16BE(8)
          const h = buffer.readUInt16BE(10)
          const size = 16 + w * h * format.bytes
          if (buffer.length < size) return
          let pagePixels = 0
          const channel = (value: number, shift: number, max: number): number => Math.round((((value >>> shift) & max) * 255) / max)
          for (let offset = 16; offset < size; offset += format.bytes) {
            const value = format.bigEndian ? buffer.readUInt32BE(offset) : buffer.readUInt32LE(offset)
            const red = channel(value, format.redShift, format.redMax)
            const green = channel(value, format.greenShift, format.greenMax)
            const blue = channel(value, format.blueShift, format.blueMax)
            if (Math.abs(red - PAGE_COLOR.red) <= 2 && Math.abs(green - PAGE_COLOR.green) <= 2 && Math.abs(blue - PAGE_COLOR.blue) <= 2) pagePixels += 1
          }
          clearTimeout(timer)
          socket.close()
          resolve({ width: w === 0 ? width : w, height: h === 0 ? height : h, pagePixels })
          return
        }
      }
    }
    socket.on('message', (data: Buffer) => {
      buffer = Buffer.concat([buffer, data])
      advance()
    })
    socket.once('unexpected-response', (_request, response) => fail(new Error(`refused with HTTP ${String(response.statusCode)}`)))
    socket.once('error', fail)
  })
}

/** One MCP client on a stdio server config, as the SDK spawns it: `env` merged over the process's. */
function mcpClient(config: ReturnType<typeof browserServer>) {
  if (config.type !== 'stdio' || config.command === undefined) throw new Error('a stdio server was expected')
  const child = spawn(config.command, [...(config.args ?? [])], { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
  child.stdin.on('error', () => undefined)
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
  const waiting = new Map<number, (reply: { result?: { isError?: boolean; content?: { text?: string }[] } }) => void>()
  createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line) as { id?: number; result?: { isError?: boolean; content?: { text?: string }[] } }
    if (typeof message.id === 'number') waiting.get(message.id)?.(message)
  })
  let next = 0
  const request = (method: string, params: object): Promise<{ result?: { isError?: boolean; content?: { text?: string }[] } }> =>
    new Promise((resolve, reject) => {
      const id = ++next
      const timer = setTimeout(() => reject(new Error(`no answer to ${method}; stderr: ${stderr}`)), 60_000)
      waiting.set(id, (reply) => {
        clearTimeout(timer)
        resolve(reply)
      })
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  return {
    async start() {
      await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'loopclaw-live', version: '0' } })
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
    },
    async call(name: string, args: object): Promise<{ isError: boolean; text: string }> {
      const reply = await request('tools/call', { name, arguments: args })
      return { isError: reply.result?.isError === true, text: (reply.result?.content ?? []).map((part) => part.text ?? '').join('\n') }
    },
    stderr: () => stderr,
    async stop() {
      child.stdin.end()
      child.kill('SIGTERM')
      await closed
    },
  }
}

/** The Docker bridge's gateway address: where a container reaches a server this test runs on the host. */
function bridgeGateway(): string {
  const answer = spawnSync('docker', ['network', 'inspect', 'bridge', '--format', '{{(index .IPAM.Config 0).Gateway}}'], { encoding: 'utf8' })
  const address = answer.stdout.trim()
  if (answer.status !== 0 || !/^\d+\.\d+\.\d+\.\d+$/.test(address)) throw new Error(`no bridge gateway address: ${answer.stderr}`)
  return address
}

describe.skipIf(!dockerUp)('the noVNC observer against a real Docker daemon', () => {
  let observer: SandboxBrowserObserver
  let site: Server
  let pageUrl: string

  beforeAll(async () => {
    const host = bridgeGateway()
    site = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      const { red, green, blue } = PAGE_COLOR
      response.end(`<!doctype html><title>${PAGE_TITLE}</title><body style="margin:0;background:rgb(${String(red)},${String(green)},${String(blue)});min-height:100vh"><h1>${PAGE_TITLE}</h1></body>`)
    })
    // On the bridge address only: reachable from the container, not from the network outside.
    await new Promise<void>((resolve, reject) => {
      site.once('error', reject)
      site.listen(0, host, () => resolve())
    })
    pageUrl = `http://${host}:${String((site.address() as AddressInfo).port)}/`
    observer = await startSandboxBrowserObserver({ name: NAME, labels: { 'loopclaw.browser-observer': '1' }, ticketTtlMs: TICKET_TTL_MS, readyTimeoutMs: 90_000 })
  }, 900_000)

  afterAll(async () => {
    await observer?.close()
    await new Promise<void>((resolve) => (site === undefined ? resolve() : site.close(() => resolve())))
    // Whatever happened above, the container this file named is gone.
    spawnSync('docker', ['rm', '--force', NAME], { stdio: 'ignore' })
    const left = spawnSync('docker', ['ps', '--all', '--filter', `name=^${NAME}$`, '--format', '{{.Names}}'], { encoding: 'utf8' })
    expect(left.stdout.trim()).toBe('')
  }, 60_000)

  it('serves noVNC and reads the RFB handshake through an issued URL, once', async () => {
    const { url } = observer.issueUrl()
    const page = await fetch(url)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('noVNC')

    const screen = await openScreen(url, { enough: 12 })

    expect(screen.bytes.toString('latin1')).toMatch(/^RFB 003\.00\d\n$/)
    expect((await openScreen(url, { enough: 12 })).status).toBe(410)
  }, 30_000)

  it('asks for the VNC password: the security types offer VNC authentication and never none', async () => {
    const { url } = observer.issueUrl()
    // Answer the version, then read the security-type list: a count byte and that many types.
    const screen = await openScreen(url, { reply: Buffer.from('RFB 003.008\n', 'latin1'), enough: 13 })
    const count = screen.bytes[12] ?? 0
    const types = [...screen.bytes.subarray(13, 13 + count)]
    expect(count).toBeGreaterThan(0)
    expect(types).toContain(2)
    expect(types).not.toContain(1)
  }, 30_000)

  it('refuses a wrong token for the page and the screen', async () => {
    const wrong = `${observer.origin}/observer/${'A'.repeat(43)}/vnc.html?path=observer/${'A'.repeat(43)}/websockify`
    expect((await fetch(wrong)).status).toBe(404)
    expect((await openScreen(wrong, { enough: 12 })).status).toBe(404)
  }, 30_000)

  it('refuses an expired URL', async () => {
    const { url, expiresAt } = observer.issueUrl()
    await new Promise((resolve) => setTimeout(resolve, expiresAt - Date.now() + 50))
    expect((await fetch(url)).status).toBe(410)
    expect((await openScreen(url, { enough: 12 })).status).toBe(410)
  }, 30_000)

  it('runs x11vnc view-only inside the container', () => {
    const listed = spawnSync('docker', ['exec', NAME, 'sh', '-c', 'for p in /proc/[0-9]*/cmdline; do tr "\\000" " " < "$p"; echo; done'], { encoding: 'utf8' })
    const x11vnc = listed.stdout.split('\n').find((line) => line.startsWith('x11vnc '))
    expect(x11vnc).toBeDefined()
    expect(x11vnc).toContain('-viewonly')
    expect(x11vnc).toContain('-localhost')
  })

  it('refuses a CDP connection without the token or with a wrong one, over HTTP and WebSocket', async () => {
    const { endpoint, headers } = observer.cdp
    expect(endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect((await fetch(`${endpoint}/json/version`)).status).toBe(401)
    expect((await fetch(`${endpoint}/json/version`, { headers: { Authorization: 'Bearer wrong-token' } })).status).toBe(401)
    const status = await new Promise<number>((resolve, reject) => {
      const socket = new WebSocket(`${endpoint.replace('http:', 'ws:')}/devtools/browser`)
      socket.once('unexpected-response', (_request, response) => {
        socket.terminate()
        resolve(response.statusCode ?? 0)
      })
      socket.once('open', () => reject(new Error('the relay opened a CDP WebSocket without a token')))
      socket.once('error', reject)
    })
    expect(status).toBe(401)
    expect((await fetch(`${endpoint}/json/version`, { headers })).status).toBe(200)
  }, 30_000)

  it("lets the agent's browser server navigate the observed Chromium, which CDP and a VNC client both see", async () => {
    // The config a `/control` turn gets with LOOPCLAW_BROWSER_OBSERVER on: the shared browser's endpoint and headers.
    const config = browserServer({ cliPath: resolvePlaywrightMcpCli(), cdpEndpoint: observer.cdp.endpoint, cdpHeaders: observer.cdp.headers, observed: true })
    if (config.type !== 'stdio') throw new Error('a stdio server was expected')
    expect(JSON.stringify(config.args)).not.toContain(observer.cdp.headers.Authorization ?? 'no-header')
    const client = mcpClient(config)
    try {
      await client.start()
      const navigated = await client.call('browser_navigate', { url: pageUrl })
      expect(navigated.isError, `${navigated.text}\n${client.stderr()}`).toBe(false)
      expect(navigated.text).toContain(PAGE_TITLE)

      // The same container's DevTools, through the relay, has a page at that URL with that title.
      const pages = (await (await fetch(`${observer.cdp.endpoint}/json/list`, { headers: observer.cdp.headers })).json()) as { type: string; url: string; title: string }[]
      expect(pages).toContainEqual(expect.objectContaining({ type: 'page', url: pageUrl, title: PAGE_TITLE }))

      // And a VNC client on an issued URL sees the page's colour on the container's screen.
      let frame: FramebufferRead | undefined
      for (let attempt = 0; attempt < 10 && (frame?.pagePixels ?? 0) < 10_000; attempt += 1) {
        if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 500))
        frame = await readFramebuffer(observer.issueUrl().url)
      }
      expect(frame?.width).toBeGreaterThan(0)
      expect(frame?.height).toBeGreaterThan(0)
      expect(frame?.pagePixels).toBeGreaterThan(10_000)
    } finally {
      await client.stop()
    }
  }, 180_000)
})
