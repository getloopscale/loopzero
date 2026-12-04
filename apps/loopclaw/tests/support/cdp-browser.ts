import { type ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import WebSocket from 'ws'

/**
 * A real Chrome or Chromium, headless, driven over the DevTools protocol with nothing but `ws`: the
 * page a test opens is rendered and scripted by the browser itself, not by a stand-in.
 */

/** The browser binary: `LOOPCLAW_TEST_CHROME`, an installed Chrome, or a Playwright Chromium. */
export function findChrome(): string | undefined {
  const named = process.env.LOOPCLAW_TEST_CHROME
  if (named !== undefined && named !== '') return named
  for (const path of ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'])
    if (existsSync(path)) return path
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), '.cache', 'ms-playwright')
  if (!existsSync(cache)) return undefined
  for (const dir of readdirSync(cache).filter((name) => name.startsWith('chromium-')).sort().reverse()) {
    for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
      const path = join(cache, dir, sub)
      if (existsSync(path)) return path
    }
  }
  return undefined
}

export interface CdpPage {
  navigate(url: string): Promise<void>
  /** The value of `expression`, awaited when it is a promise. */
  evaluate<T>(expression: string): Promise<T>
  /** One DevTools protocol command on the page's session (`Browser.grantPermissions`, ...). */
  send(method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>
  close(): Promise<void>
}

async function waitForFile(path: string, deadlineMs: number): Promise<string> {
  const until = Date.now() + deadlineMs
  for (;;) {
    if (existsSync(path)) {
      const text = readFileSync(path, 'utf8')
      if (text.includes('\n')) return text
    }
    if (Date.now() > until) throw new Error(`the browser did not write ${path} within ${String(deadlineMs)} ms`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

/** Launch the browser with a fresh profile and attach to its first page. */
export async function launchCdpPage(binary: string): Promise<CdpPage> {
  const profile = mkdtempSync(join(tmpdir(), 'loopclaw-cdp-'))
  const child: ChildProcess = spawn(binary, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore', detached: true })
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
  const cleanup = async (): Promise<void> => {
    // The browser's helpers share its process group: end them all, or one still writes the profile.
    if (child.exitCode === null && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL')
    await exited
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
  try {
    const [port] = (await waitForFile(join(profile, 'DevToolsActivePort'), 30_000)).split('\n')
    const targets = (await (await fetch(`http://127.0.0.1:${port ?? ''}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[]
    const target = targets.find((entry) => entry.type === 'page')
    if (target === undefined) throw new Error('the browser opened no page')
    const socket = new WebSocket(target.webSocketDebuggerUrl)
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve())
      socket.once('error', reject)
    })
    let nextId = 0
    const waiting = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>()
    socket.on('message', (data) => {
      const message = JSON.parse(String(data)) as { id?: number; result?: Record<string, unknown>; error?: { message: string } }
      if (message.id === undefined) return
      const waiter = waiting.get(message.id)
      waiting.delete(message.id)
      if (message.error !== undefined) waiter?.reject(new Error(message.error.message))
      else waiter?.resolve(message.result ?? {})
    })
    const send = (method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> =>
      new Promise((resolve, reject) => {
        nextId += 1
        waiting.set(nextId, { resolve, reject })
        socket.send(JSON.stringify({ id: nextId, method, params }))
      })
    await send('Page.enable')
    return {
      async navigate(url) {
        await send('Page.navigate', { url })
      },
      async evaluate<T>(expression: string): Promise<T> {
        const answer = (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })) as {
          result?: { value?: T }
          exceptionDetails?: { text: string; exception?: { description?: string } }
        }
        if (answer.exceptionDetails !== undefined)
          throw new Error(`the page threw: ${answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text}`)
        return answer.result?.value as T
      },
      send,
      async close() {
        socket.close()
        await cleanup()
      },
    }
  } catch (error) {
    await cleanup()
    throw error
  }
}
