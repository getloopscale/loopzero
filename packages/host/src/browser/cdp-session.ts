/** A CDP connection to one tab of a running browser. */

import { WebSocket } from 'undici'

import { HostError } from '../host-error.js'

import type { BrowserConnection } from './shared-browser.js'

/** A tab of a browser, as CDP names it. */
export interface BrowserTab {
  readonly targetId: string
  readonly title: string
  readonly url: string
}

/** Commands to one tab, and the events it raises. */
export interface CdpSession {
  send(method: string, params?: Readonly<Record<string, unknown>>): Promise<unknown>
  /** Calls `listener` for each event of that name until the returned function is called. */
  on(event: string, listener: (params: unknown) => void): () => void
  /** Resolves when the tab or the connection is gone. */
  readonly closed: Promise<void>
  close(): void
}

const CONNECT_TIMEOUT_MS = 10_000

/** What the browser answers, or tells by itself. */
export interface CdpMessage {
  readonly id?: number
  readonly method?: string
  readonly params?: unknown
  readonly result?: unknown
  readonly error?: { readonly message?: string }
  readonly sessionId?: string
}

interface Waiting {
  readonly method: string
  resolve(result: unknown): void
  reject(error: Error): void
}

/** The browser's own CDP address, on the host the caller reaches it by: a relay reports its inner one. */
async function debuggerUrl(connection: BrowserConnection): Promise<string> {
  const { endpoint, headers } = connection
  const answer = await fetch(new URL('/json/version', endpoint), {
    ...(headers === undefined ? {} : { headers }),
    signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
  })
  if (!answer.ok) {
    throw new HostError('browser_cdp_connect', `${endpoint} answered ${String(answer.status)}`)
  }
  const { webSocketDebuggerUrl } = (await answer.json()) as { webSocketDebuggerUrl?: unknown }
  if (typeof webSocketDebuggerUrl !== 'string') {
    throw new HostError('browser_cdp_connect', `${endpoint} is not a CDP endpoint`)
  }
  const url = new URL(webSocketDebuggerUrl)
  const reached = new URL(endpoint)
  url.host = reached.host
  url.protocol = reached.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.href
}

/** The browser itself, before attaching to a tab. */
export class CdpConnection {
  private readonly waiting = new Map<number, Waiting>()
  private readonly listeners = new Set<(message: CdpMessage) => void>()
  private nextId = 1
  readonly closed: Promise<void>

  private constructor(private readonly socket: WebSocket) {
    this.closed = new Promise((resolve) => {
      socket.addEventListener('close', () => {
        for (const waiting of this.waiting.values()) {
          const { method } = waiting
          waiting.reject(
            new HostError('browser_cdp_closed', `the browser went away during ${method}`),
          )
        }
        this.waiting.clear()
        resolve()
      })
    })
    socket.addEventListener('message', (event) => {
      this.receive(JSON.parse(String(event.data)) as CdpMessage)
    })
  }

  static async open(connection: BrowserConnection): Promise<CdpConnection> {
    const { headers } = connection
    const url = await debuggerUrl(connection)
    const socket = new WebSocket(url, headers === undefined ? {} : { headers })
    const opened = new CdpConnection(socket)
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        fail('timed out')
      }, CONNECT_TIMEOUT_MS)
      const fail = (why: string): void => {
        clearTimeout(timer)
        socket.close()
        reject(new HostError('browser_cdp_connect', `the CDP connection to ${url} ${why}`))
      }
      socket.addEventListener('error', () => {
        fail('was refused')
      })
      socket.addEventListener('open', () => {
        clearTimeout(timer)
        resolve()
      })
    })
    return opened
  }

  send(
    method: string,
    params: Readonly<Record<string, unknown>> = {},
    sessionId?: string,
  ): Promise<unknown> {
    if (this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new HostError('browser_cdp_closed', `the browser is gone: ${method}`))
    }
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { method, resolve, reject })
      this.socket.send(JSON.stringify({ id, method, params, sessionId }))
    })
  }

  listen(listener: (message: CdpMessage) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  close(): void {
    this.socket.close()
  }

  private receive(message: CdpMessage): void {
    if (message.id === undefined) {
      for (const listener of this.listeners) listener(message)
      return
    }
    const waiting = this.waiting.get(message.id)
    this.waiting.delete(message.id)
    if (message.error === undefined) waiting?.resolve(message.result)
    else {
      const why = message.error.message ?? 'no reason given'
      waiting?.reject(new HostError('browser_cdp_command', `${waiting.method}: ${why}`))
    }
  }
}

async function tabsOf(connection: CdpConnection): Promise<BrowserTab[]> {
  const { targetInfos } = (await connection.send('Target.getTargets')) as {
    targetInfos: readonly (BrowserTab & { readonly type: string })[]
  }
  return targetInfos
    .filter((target) => target.type === 'page')
    .map(({ targetId, title, url }) => ({ targetId, title, url }))
}

/** The open tabs of a browser, to choose the one to watch. */
export async function listBrowserTabs(connection: BrowserConnection): Promise<BrowserTab[]> {
  const opened = await CdpConnection.open(connection)
  try {
    return await tabsOf(opened)
  } finally {
    opened.close()
  }
}

/** Attaches to `targetId`, or to the first tab the browser lists. */
export async function openCdpSession(
  connection: BrowserConnection,
  targetId?: string,
): Promise<CdpSession> {
  const opened = await CdpConnection.open(connection)
  try {
    const target = targetId ?? (await tabsOf(opened)).at(0)?.targetId
    if (target === undefined) throw new HostError('browser_no_tab', 'the browser has no open tab')
    const attached = await opened.send('Target.attachToTarget', { targetId: target, flatten: true })
    const { sessionId } = attached as { sessionId: string }
    const detached = new Promise<void>((resolve) => {
      opened.listen(({ method, params }) => {
        const gone = (params as { sessionId?: string } | undefined)?.sessionId === sessionId
        if (method === 'Target.detachedFromTarget' && gone) resolve()
      })
    })
    return {
      send: (method, params) => opened.send(method, params, sessionId),
      on: (event, listener) =>
        opened.listen((message) => {
          if (message.sessionId === sessionId && message.method === event) listener(message.params)
        }),
      closed: Promise.race([opened.closed, detached]),
      close: () => {
        opened.close()
      },
    }
  } catch (error) {
    opened.close()
    throw error
  }
}
