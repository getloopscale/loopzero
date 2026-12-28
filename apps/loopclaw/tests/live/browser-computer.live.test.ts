import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { startSandboxBrowserObserver } from 'loopzero-agents/sandbox-backends'
import type { SandboxBrowserObserver, SandboxBrowserObserverOptions } from 'loopzero-agents/sandbox-backends'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

/**
 * A sandboxed browser that lasts, against a real Docker daemon: a login outlives the container, two
 * browsers keep theirs apart and cannot reach each other, and one limited to public addresses does
 * not open a page of the Docker host. Skipped, with a line saying why, where `docker info` fails.
 */
const dockerUp = spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0
if (!dockerUp) console.warn('browser-computer.live.test.ts skipped: `docker info` fails (no reachable Docker daemon)')

interface Page {
  goto(url: string, options: { timeout: number }): Promise<{ status(): number } | null>
  textContent(selector: string): Promise<string | null>
}
interface Browser {
  contexts(): { newPage(): Promise<Page> }[]
  close(): Promise<void>
}
const requireFromMcp = createRequire(createRequire(import.meta.url).resolve('@playwright/mcp/package.json'))
const { chromium } = requireFromMcp('playwright-core') as {
  chromium: { connectOverCDP(endpoint: string, options: { headers: Record<string, string> }): Promise<Browser> }
}

const docker = (...args: string[]) => spawnSync('docker', args, { encoding: 'utf8' })
const root = mkdtempSync(join(tmpdir(), 'browser-computer-'))
const running: SandboxBrowserObserver[] = []
let site: Server
let origin = ''

async function start(bot: string, options: Partial<SandboxBrowserObserverOptions> = {}): Promise<SandboxBrowserObserver> {
  const computer = await startSandboxBrowserObserver({
    name: `loopclaw-computer-${bot}-${randomBytes(4).toString('hex')}`,
    profileDir: join(root, bot),
    chromiumSandbox: true,
    ...options,
  })
  running.push(computer)
  return computer
}

/** Opens `url` in a new tab and gives the page's status and text, or the browser's refusal. */
async function open(computer: SandboxBrowserObserver, url: string): Promise<string> {
  const browser = await chromium.connectOverCDP(computer.cdp.endpoint, { headers: { ...computer.cdp.headers } })
  try {
    const page = await (browser.contexts()[0] as { newPage(): Promise<Page> }).newPage()
    const answer = await page.goto(url, { timeout: 20_000 })
    return `${String(answer?.status())} ${(await page.textContent('body')) ?? ''}`.trim()
  } catch (error) {
    return (error as Error).message
  } finally {
    await browser.close()
  }
}

describe.skipIf(!dockerUp)('a sandboxed browser that lasts', () => {
  beforeAll(async () => {
    site = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://site')
      const user = url.searchParams.get('user')
      if (user !== null) response.setHeader('set-cookie', [`kept=${user}; Max-Age=86400`, `session=${user}`])
      response.setHeader('content-type', 'text/html')
      response.end(`<body>${request.headers.cookie ?? 'signed out'}</body>`)
    })
    const gateway = docker('network', 'inspect', 'bridge', '--format', '{{(index .IPAM.Config 0).Gateway}}').stdout.trim()
    await new Promise<void>((resolve) => site.listen(0, gateway, resolve))
    origin = `http://${gateway}:${String((site.address() as AddressInfo).port)}`
    // The first start builds the image where it is missing.
    await (await start('warm-up')).close()
  }, 900_000)

  afterEach(async () => {
    await Promise.all(running.splice(0).map((computer) => computer.close()))
  })
  afterAll(() => {
    site.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('keeps each login, session cookie included, when it is turned off and on right after', async () => {
    const [ana, beto] = await Promise.all([start('ana'), start('beto')])
    await Promise.all([open(ana, `${origin}/?user=ana`), open(beto, `${origin}/?user=beto`)])
    await Promise.all([ana.close(), beto.close()])
    const again = await Promise.all([start('ana'), start('beto')])
    expect(await Promise.all(again.map((computer) => open(computer, origin)))).toEqual(['200 kept=ana; session=ana', '200 kept=beto; session=beto'])
  }, 90_000)

  it('starts again on a profile whose container was killed or left behind', async () => {
    const killed = await start('caio')
    docker('kill', killed.containerName)
    await killed.exited
    const left = await start('caio')
    expect(docker('ps', '--all', '--quiet', '--filter', `name=${killed.containerName}`).stdout).toBe('')
    await start('caio')
    expect(docker('ps', '--all', '--quiet', '--filter', `name=${left.containerName}`).stdout).toBe('')
  }, 90_000)

  it('cannot reach the ports of another browser', async () => {
    const [ana, beto] = await Promise.all([start('ana'), start('beto')])
    const address = docker('inspect', '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', beto.containerName).stdout.trim()
    const probe = (host: string) =>
      docker('exec', ana.containerName, 'python3', '-c', `import socket; socket.create_connection(("${host}", 6080), timeout=3)`).status
    expect(probe('127.0.0.1')).toBe(0)
    expect(probe(address)).not.toBe(0)
  }, 60_000)

  it('opens a public page and refuses the Docker host when it is limited to public addresses', async () => {
    const computer = await start('dora', { blockPrivateNetwork: true })
    expect(await open(computer, origin)).toBe('403 this browser opens public addresses only')
    expect(await open(computer, 'http://127.0.0.1:6080/vnc.html')).toMatch(/^403 /)
    expect(await open(computer, 'http://169.254.169.254/latest/meta-data/')).toMatch(/^403 /)
    expect(await open(computer, 'https://localhost/')).toContain('ERR_TUNNEL_CONNECTION_FAILED')
    expect(await open(computer, 'https://example.com/')).toMatch(/^200 /)
    expect(await open(computer, 'http://example.com/')).toMatch(/^200 /)
  }, 90_000)
})
