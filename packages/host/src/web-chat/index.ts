import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Readable } from 'node:stream'

import {
  type BrowserAccess,
  type BrowserAccessOptions,
  createBrowserAccess,
} from '../browser-access/routes.js'

import { PAGE_CSS, PAGE_JS, pageBody, pageHtml } from './page.js'

/** What a reply may be: the whole answer, or its pieces as they come. */
export type WebChatReply = string | AsyncIterable<string>

export interface WebChatOptions {
  /** The bearer token a chat post must carry. At least 16 characters. */
  readonly token: string
  /**
   * Answers one message of one chat. `chatId` names the conversation of a browser tab; `signal`
   * aborts when the browser goes away.
   */
  readonly reply: (
    message: string,
    chatId: string,
    signal: AbortSignal,
  ) => WebChatReply | Promise<WebChatReply>
  /** The page's title. Default: `Assistant`. */
  readonly title?: string
  /** The most bytes a chat post's body may hold; more is 413. Default: 65536. */
  readonly maxBodyBytes?: number
  /** Told of every error `reply` throws. The browser is never shown the error itself. */
  readonly onError?: (error: unknown) => void
  /**
   * Let browsers in without the token (`loopzero-host/browser-access`): a session store, and
   * pairing by code and a Telegram Mini App sign-in when given. A chat post is then accepted with
   * the token or with a live session cookie. With `telegram`, `GET /telegram` serves this page as a
   * Mini App, Telegram's script allowed on that route only.
   */
  readonly access?: Pick<
    BrowserAccessOptions,
    'sessions' | 'pairing' | 'telegram' | 'secureCookie' | 'cookieName' | 'now'
  >
}

export interface WebChatListener {
  readonly port: number
  /** Stops listening and drops the connections still open. */
  close(): Promise<void>
}

export interface WebChat {
  /** Answers one request: the page (`/`, `/app.js`, `/app.css`), a chat post (`POST /chat`) or an access route. */
  handle(request: Request): Promise<Response>
  /** The browser access built from `options.access`, when given: its sessions, pairing and paths. */
  readonly access: BrowserAccess | undefined
  /** Serves `handle` over HTTP. `host` defaults to `127.0.0.1`; port 0 picks a free one. */
  listen(port: number, host?: string): Promise<WebChatListener>
}

const MIN_TOKEN_LENGTH = 16
const DEFAULT_MAX_BODY_BYTES = 65_536
const CHAT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const NO_STORE = { 'cache-control': 'no-store' }
/** What a Mini App's theme colours replace: the page's own custom properties. */
const MINI_APP_THEME = {
  '--background': 'bg_color',
  '--card': 'secondary_bg_color',
  '--text': 'text_color',
  '--muted': 'hint_color',
  '--border': 'section_separator_color',
  '--accent': 'button_color',
  '--accent-text': 'button_text_color',
} as const
/** The page loads its own script and style and nothing else, and no other page may frame it. */
const PAGE_HEADERS = {
  ...NO_STORE,
  'content-security-policy':
    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
}
const FAILED_BEFORE = 'The assistant could not answer.'
const FAILED_AFTER = '\n\n[The answer was cut short by an error.]'

const text = (status: number, body: string, headers: Record<string, string> = {}): Response =>
  new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', ...NO_STORE, ...headers },
  })

const digest = (value: string): Buffer => createHash('sha256').update(value).digest()

/** The body as text, or `undefined` once it passes `limit` bytes. */
async function readBody(request: Request, limit: number): Promise<string | undefined> {
  if (Number(request.headers.get('content-length') ?? 0) > limit) return undefined
  if (request.body === null) return ''
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = request.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      return undefined
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

interface ChatPost {
  readonly message: string
  readonly chatId: string
}

function parsePost(body: string): ChatPost | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  const { message, chatId } = parsed as Record<string, unknown>
  if (typeof message !== 'string' || message.trim() === '') return undefined
  if (typeof chatId !== 'string' || !CHAT_ID.test(chatId)) return undefined
  return { message, chatId }
}

/** The answer as a stream: what was already read first, then the rest, with a marked line if it fails. */
function streamOf(
  first: string,
  rest: AsyncIterator<string>,
  onError: (error: unknown) => void,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(first))
    },
    async pull(controller) {
      try {
        const next = await rest.next()
        if (next.done === true) controller.close()
        else controller.enqueue(encoder.encode(next.value))
      } catch (error) {
        onError(error)
        controller.enqueue(encoder.encode(FAILED_AFTER))
        controller.close()
      }
    },
    async cancel() {
      await rest.return?.()
    },
  })
}

/**
 * A chat page a process serves by itself: no bundle to build and no package beyond this one.
 *
 * The page is plain HTML, CSS and JavaScript. It posts each message to `POST /chat` with the token
 * as a bearer and shows the answer as it streams. The token never appears in the page: a person
 * types it, or opens a link that carries it after the `#`. With `access`, a browser without the
 * token shows a pairing code instead and, once an owner approves it (`access.pairing.approve`),
 * chats with a session cookie of its own.
 *
 * @example
 * ```ts
 * const chat = createWebChat({
 *   token: process.env.WEBCHAT_TOKEN,
 *   reply: async (message, chatId) => {
 *     const run = await (await agentFor(chatId)).send(message)
 *     return (await run.wait()).result ?? ''
 *   },
 * })
 * const { port, close } = await chat.listen(8787)
 * ```
 */
export function createWebChat(options: WebChatOptions): WebChat {
  if (typeof options.token !== 'string' || options.token.length < MIN_TOKEN_LENGTH) {
    throw new TypeError(`createWebChat: token must hold at least ${MIN_TOKEN_LENGTH} characters`)
  }
  const expected = digest(options.token)
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const html = pageHtml(options.title ?? 'Assistant')
  const report = (error: unknown): void => options.onError?.(error)
  const title = options.title ?? 'Assistant'
  const access =
    options.access === undefined
      ? undefined
      : createBrowserAccess({
          ...options.access,
          ...(options.access.telegram === undefined
            ? {}
            : {
                miniAppPage: {
                  title,
                  appScript: 'app.js',
                  stylesheets: ['app.css'],
                  bodyHtml: pageBody(title),
                  theme: MINI_APP_THEME,
                },
              }),
        })

  const authorized = (request: Request): boolean => {
    const header = request.headers.get('authorization') ?? ''
    if (header.startsWith('Bearer '))
      return timingSafeEqual(digest(header.slice('Bearer '.length)), expected)
    return access?.sessionOf(request) !== undefined
  }

  async function chat(request: Request): Promise<Response> {
    if (request.method !== 'POST') return text(405, 'Method not allowed.', { allow: 'POST' })
    if (!authorized(request))
      return text(401, 'A valid token is required.', { 'www-authenticate': 'Bearer' })
    const body = await readBody(request, maxBodyBytes)
    if (body === undefined) return text(413, 'The message is too long.')
    const post = parsePost(body)
    if (post === undefined) return text(400, 'Expected a JSON body with "message" and "chatId".')
    try {
      const reply = await options.reply(post.message, post.chatId, request.signal)
      if (typeof reply === 'string') return text(200, reply)
      const iterator = reply[Symbol.asyncIterator]()
      const first = await iterator.next()
      return new Response(streamOf(first.done === true ? '' : first.value, iterator, report), {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8', ...NO_STORE },
      })
    } catch (error) {
      report(error)
      return text(500, FAILED_BEFORE)
    }
  }

  async function handle(request: Request): Promise<Response> {
    const own = await access?.handle(request)
    if (own !== undefined) return own
    const { pathname } = new URL(request.url)
    if (pathname === '/chat') return chat(request)
    if (request.method !== 'GET' && request.method !== 'HEAD') return text(404, 'Not found.')
    if (pathname === '/')
      return new Response(html, {
        headers: { 'content-type': 'text/html; charset=utf-8', ...PAGE_HEADERS },
      })
    if (pathname === '/app.js')
      return new Response(PAGE_JS, {
        headers: { 'content-type': 'text/javascript; charset=utf-8', ...PAGE_HEADERS },
      })
    if (pathname === '/app.css')
      return new Response(PAGE_CSS, {
        headers: { 'content-type': 'text/css; charset=utf-8', ...PAGE_HEADERS },
      })
    // The page has no icon; an empty answer keeps the browser from logging a failed request.
    if (pathname === '/favicon.ico') return new Response(null, { status: 204 })
    return text(404, 'Not found.')
  }

  async function serve(incoming: IncomingMessage, outgoing: ServerResponse): Promise<void> {
    const gone = new AbortController()
    outgoing.on('close', () => {
      if (!outgoing.writableFinished) gone.abort()
    })
    const hasBody = incoming.method !== 'GET' && incoming.method !== 'HEAD'
    const request = new Request(
      `http://${incoming.headers.host ?? 'localhost'}${incoming.url ?? '/'}`,
      {
        method: incoming.method ?? 'GET',
        headers: Object.entries(incoming.headers).flatMap(([name, value]) =>
          value === undefined
            ? []
            : [[name, Array.isArray(value) ? value.join(', ') : value] as [string, string]],
        ),
        signal: gone.signal,
        ...(hasBody
          ? { body: Readable.toWeb(incoming) as ReadableStream<Uint8Array>, duplex: 'half' }
          : {}),
      },
    )
    const response = await handle(request)
    outgoing.writeHead(response.status, Object.fromEntries(response.headers))
    if (response.body !== null && incoming.method !== 'HEAD') {
      const reader = response.body.getReader()
      gone.signal.addEventListener('abort', () => void reader.cancel().catch(() => undefined))
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        outgoing.write(value)
      }
    }
    outgoing.end()
  }

  function listen(port: number, host = '127.0.0.1'): Promise<WebChatListener> {
    const server = createServer((incoming, outgoing) => {
      serve(incoming, outgoing).catch((error: unknown) => {
        report(error)
        if (!outgoing.headersSent)
          outgoing.writeHead(500, { 'content-type': 'text/plain; charset=utf-8', ...NO_STORE })
        outgoing.end(outgoing.writableEnded ? undefined : FAILED_BEFORE)
      })
    })
    return new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => {
        server.off('error', reject)
        resolve({
          port: (server.address() as AddressInfo).port,
          close: () =>
            new Promise<void>((_resolve, _reject) => {
              server.close((error) => {
                if (error === undefined) _resolve()
                else _reject(error)
              })
              server.closeAllConnections()
            }),
        })
      })
    })
  }

  return { handle, listen, access }
}
