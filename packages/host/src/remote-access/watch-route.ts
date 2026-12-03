import { randomBytes } from 'node:crypto'

import type { ConversationEntry, ConversationFeed } from './conversation-feed.js'
import { RemoteAccessHostError } from './errors.js'

export interface RemoteWatchRouteOptions {
  /** The page's path, e.g. `/control/watch`; the stream is `<path>/events`, the list `<path>/entries`. */
  readonly path: string
  /** Whether the request may watch: the owner, or a member whose role grants `watch`. A refusal is 401. */
  readonly authorize: (request: Request) => boolean
  /** How often an idle stream sends a comment so proxies keep it open. Default 15 s. */
  readonly heartbeatMs?: number
}

const NO_STORE = { 'cache-control': 'no-store' }
const DEFAULT_HEARTBEAT_MS = 15_000

function afterOf(request: Request): number {
  const header = request.headers.get('last-event-id')
  const query = new URL(request.url).searchParams.get('after')
  const value = Number(header ?? query ?? 0)
  return Number.isSafeInteger(value) && value > 0 ? value : 0
}

function frame(entry: ConversationEntry): string {
  return `id: ${String(entry.seq)}\nevent: entry\ndata: ${JSON.stringify(entry)}\n\n`
}

/** The stream of entries after `after`, then each new one, until the watcher leaves. */
function eventStream(
  feed: ConversationFeed,
  after: number,
  heartbeatMs: number,
  signal: AbortSignal,
): Response {
  const encoder = new TextEncoder()
  let stop: () => void = () => undefined
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true
      const send = (text: string): void => {
        if (open) controller.enqueue(encoder.encode(text))
      }
      // `retry` tells EventSource how soon to come back; `Last-Event-ID` then resumes after the last seen.
      send('retry: 2000\n\n')
      let last = after
      for (const entry of feed.entries(after)) {
        send(frame(entry))
        last = entry.seq
      }
      const unsubscribe = feed.subscribe((entry) => {
        if (entry.seq > last) send(frame(entry))
      })
      const heartbeat = setInterval(() => {
        send(': keep-alive\n\n')
      }, heartbeatMs)
      heartbeat.unref()
      stop = () => {
        if (!open) return
        open = false
        unsubscribe()
        clearInterval(heartbeat)
        try {
          controller.close()
        } catch {
          // The consumer already cancelled the stream: it is closed either way.
        }
      }
      signal.addEventListener('abort', stop, { once: true })
    },
    cancel() {
      stop()
    },
  })
  return new Response(body, {
    status: 200,
    headers: {
      ...NO_STORE,
      'content-type': 'text/event-stream; charset=utf-8',
      'x-accel-buffering': 'no',
    },
  })
}

/**
 * A read-only view of the shared conversation for remote members who may watch it (`viewer` and
 * `operator` in the default policy) and for the owner:
 *
 * - `GET <path>`: a page that shows the conversation as it happens;
 * - `GET <path>/events`: the entries as server-sent events (`Last-Event-ID` or `?after=` resumes);
 * - `GET <path>/entries`: the entries kept, as JSON.
 *
 * It only reads. Every other method answers 405, so the route gives a watcher nothing to write with.
 */
export function remoteWatchRoute(
  feed: ConversationFeed,
  options: RemoteWatchRouteOptions,
): (request: Request) => Promise<Response | undefined> {
  const { path } = options
  if (!path.startsWith('/') || path.endsWith('/'))
    throw new RemoteAccessHostError(
      'invalid_option',
      `the watch path must start with / and not end with it, got ${path}`,
    )
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS
  /** The part of the path after `path`: `''` for the page itself, `undefined` for another path. */
  const subOf = (pathname: string): string | undefined => {
    if (pathname === path) return ''
    return pathname.startsWith(`${path}/`) ? pathname.slice(path.length + 1) : undefined
  }
  return (request) => Promise.resolve(answer(request))

  function answer(request: Request): Response | undefined {
    const sub = subOf(new URL(request.url).pathname)
    if (sub === undefined) return undefined
    if (!['', 'events', 'entries'].includes(sub))
      return Response.json({ error: 'not_found' }, { status: 404, headers: NO_STORE })
    if (request.method !== 'GET' && request.method !== 'HEAD')
      return Response.json(
        { error: 'method', message: 'The watch view only reads.' },
        { status: 405, headers: { ...NO_STORE, allow: 'GET, HEAD' } },
      )
    if (!options.authorize(request))
      return Response.json(
        { error: 'unauthorized' },
        { status: 401, headers: { ...NO_STORE, 'www-authenticate': 'Bearer' } },
      )
    if (sub === 'entries')
      return Response.json({ entries: feed.entries(afterOf(request)) }, { headers: NO_STORE })
    if (sub === 'events') return eventStream(feed, afterOf(request), heartbeatMs, request.signal)
    const nonce = randomBytes(16).toString('base64')
    return new Response(watchPageHtml(`${path}/events`, nonce), {
      headers: {
        ...NO_STORE,
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        'referrer-policy': 'no-referrer',
      },
    })
  }
}

/** The watch page: no input, no form, only the conversation as the stream delivers it. */
export function watchPageHtml(eventsPath: string, nonce: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Watching the conversation</title>
<style nonce="${nonce}">
:root {
  color-scheme: light dark;
  --background: #f4f3ef;
  --card: #fbfaf7;
  --text: #16191a;
  --muted: #5d6466;
  --border: #dcdad3;
  --accent: #c4e34f;
  --accent-text: #111415;
}
@media (prefers-color-scheme: dark) {
  :root { --background: #111415; --card: #181c1d; --text: #e7e6e0; --muted: #9aa1a3; --border: #2a3032; }
}
body { margin: 0; font: 15px/1.5 system-ui, sans-serif; background: var(--background); color: var(--text); }
header { padding: 12px 16px; border-bottom: 1px solid var(--border); display: flex; gap: 12px; align-items: baseline; }
header h1 { font-size: 16px; margin: 0; }
#state { color: var(--muted); font-size: 13px; }
#feed { list-style: none; margin: 0; padding: 16px; display: flex; flex-direction: column; gap: 12px; max-width: 860px; }
.turn { border: 1px solid var(--border); border-radius: 10px; background: var(--card); padding: 10px 12px; }
.message { background: var(--accent); color: var(--accent-text); border-radius: 8px; padding: 6px 10px; margin: 0 0 8px; white-space: pre-wrap; }
.answer { white-space: pre-wrap; margin: 0; }
.tool { color: var(--muted); font-size: 13px; margin: 4px 0; }
.status { color: var(--muted); font-size: 12px; margin-top: 6px; }
</style>
</head>
<body>
<header><h1>Watching the conversation</h1><span id="state">connecting</span></header>
<ol id="feed" aria-live="polite"></ol>
<script nonce="${nonce}">
(() => {
  const feed = document.getElementById('feed')
  const state = document.getElementById('state')
  const turns = new Map()
  const add = (parent, tag, className, text) => {
    const node = document.createElement(tag)
    node.className = className
    node.textContent = text
    parent.appendChild(node)
    return node
  }
  const turnFor = (entry) => {
    const key = entry.session ?? ''
    let turn = turns.get(key)
    if (turn === undefined || entry.kind === 'turn_started') {
      const item = add(feed, 'li', 'turn', '')
      item.dataset.session = key
      turn = { item, message: add(item, 'p', 'message', ''), answer: add(item, 'p', 'answer', ''), status: undefined }
      turns.set(key, turn)
    }
    return turn
  }
  const show = (entry) => {
    const turn = turnFor(entry)
    if (entry.kind === 'turn_started') turn.message.textContent = entry.message
    else if (entry.kind === 'turn_ended') {
      turn.status = turn.status ?? add(turn.item, 'div', 'status', '')
      turn.status.textContent = entry.ok ? 'done' : 'ended: ' + (entry.code ?? 'failed')
      turn.item.dataset.ended = entry.ok ? 'done' : 'failed'
    } else {
      const event = entry.event ?? {}
      if (event.type === 'text_delta' && typeof event.content === 'string') turn.answer.textContent += event.content
      else if (event.type === 'tool_call') add(turn.item, 'div', 'tool', 'tool ' + event.toolName)
      else if (event.type === 'tool_result') add(turn.item, 'div', 'tool', 'tool ' + event.toolName + (event.isError ? ' failed' : ' done'))
      else if (event.type === 'approval_required') add(turn.item, 'div', 'tool', 'waiting for approval: ' + event.toolName)
    }
    window.scrollTo(0, document.body.scrollHeight)
  }
  const source = new EventSource(${JSON.stringify(eventsPath)})
  source.addEventListener('open', () => { state.textContent = 'live' })
  source.addEventListener('error', () => { state.textContent = 'reconnecting' })
  source.addEventListener('entry', (message) => show(JSON.parse(message.data)))
})()
</script>
</body>
</html>
`
}
