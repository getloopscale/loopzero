import { CAPTURE_WORKLET_FILE, CAPTURE_WORKLET_JS } from './capture-worklet.js'
import type { RealtimeTalkSessionOptions } from './realtime-session.js'
import {
  createUtteranceSegmenter,
  type UtteranceSegmenter,
  type UtteranceSegmenterOptions,
} from './segmenter.js'
import {
  createTalkSession,
  type TalkEvent,
  type TalkSession,
  type TalkSessionOptions,
} from './session.js'
import { requirePositive, TalkError } from './talk-error.js'
import type { WakeAssets } from './wake-assets.js'
import { WAKE_WORKER_FILE, WAKE_WORKER_JS, WAKE_WORKER_POLICY } from './wake-worker.js'

/** The tuning of the server-side voice-activity detector, shared by every conversation. */
export type TalkSegmenterTuning = Omit<
  UtteranceSegmenterOptions,
  'sampleRate' | 'onSpeechStart' | 'onUtterance'
>

export interface TalkRoutesOptions {
  /** Where the routes live, such as `/webchat/talk`. No trailing slash. */
  readonly basePath: string
  /** The session of one conversation, built when its first audio arrives. */
  readonly sessionFor: (
    chatId: string,
  ) => Omit<TalkSessionOptions, 'onEvent'> | Omit<RealtimeTalkSessionOptions, 'onEvent'>
  readonly segmenter?: TalkSegmenterTuning
  /** What `GET <basePath>` answers, as JSON: what a client needs to know before it captures. */
  readonly describe?: () => Readonly<Record<string, unknown>>
  /** The most bytes one audio post may hold; more is 413. Default 262144 (8 s at 16 kHz). */
  readonly maxChunkBytes?: number
  /** A conversation with no audio and no listener for this long is dropped. Default 120000 ms. */
  readonly idleMs?: number
  /** Told of a failure that happened outside a request: a session or a listener that threw. */
  readonly onError?: (error: unknown) => void
  /**
   * On-device wake detection ({@link loadWakeAssets}): the worker, engine and model are served under
   * `<basePath>/wake/`, and `GET <basePath>` adds their description as `wake`, which
   * `loopzero-host/talk-wake` starts the detector from.
   */
  readonly wake?: WakeAssets
}

export interface TalkRoutes {
  /** Answers a request under `basePath`, or `undefined` for any other path. Authorize before calling. */
  handle(request: Request): Promise<Response | undefined>
  /** Ends every conversation (its reply in flight is abandoned); open event streams end when their clients leave. */
  close(): void
}

const CHAT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const NO_STORE = { 'cache-control': 'no-store' }
const MAX_BUFFERED_EVENTS = 32
const MIN_RATE = 8_000
const MAX_RATE = 48_000
const HEARTBEAT_MS = 15_000
const METHOD_NOT_ALLOWED = 'Method not allowed.'
const WAKE_PREFIX = 'wake/'

/** An event as the wire carries it: speech audio as base64. */
export type TalkWireEvent =
  | Exclude<TalkEvent, { type: 'speech' }>
  | {
      readonly type: 'speech'
      readonly audio: string
      readonly mediaType: string
      readonly continues?: true
    }

function toWire(event: TalkEvent): TalkWireEvent {
  if (event.type !== 'speech') return event
  return { ...event, audio: Buffer.from(event.audio).toString('base64') }
}

interface Conversation {
  readonly session: TalkSession
  segmenter: UtteranceSegmenter | undefined
  rate: number | undefined
  readonly listeners: Set<(event: TalkWireEvent) => void>
  readonly backlog: TalkWireEvent[]
  lastActive: number
}

const plain = (status: number, body: string, headers: Record<string, string> = {}): Response =>
  new Response(body, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', ...NO_STORE, ...headers },
  })

/** The conversation's events as server-sent events, the backlog first, until the client leaves. */
function eventStream(conversation: Conversation, gone: AbortSignal): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  let stop = (): void => undefined
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: TalkWireEvent): void => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
      }
      controller.enqueue(encoder.encode(': talk events\n\n'))
      for (const event of conversation.backlog.splice(0)) send(event)
      conversation.listeners.add(send)
      const heartbeat = setInterval(() => {
        controller.enqueue(encoder.encode(': keep-alive\n\n'))
      }, HEARTBEAT_MS)
      heartbeat.unref()
      stop = () => {
        clearInterval(heartbeat)
        conversation.listeners.delete(send)
        conversation.lastActive = Date.now()
      }
      gone.addEventListener('abort', () => {
        stop()
        try {
          controller.close()
        } catch (error) {
          // Already closed by the reader cancelling: nothing is left to close.
          if (!(error instanceof TypeError)) throw error
        }
      })
    },
    cancel() {
      stop()
    },
  })
}

/**
 * The HTTP side of talk mode for a browser or any client that can post audio. The client streams
 * its microphone as mono 16-bit little-endian PCM in short posts, and reads what the session says
 * from a server-sent event stream:
 *
 * - `GET  <base>`: JSON from `describe`.
 * - `GET  <base>/capture-worklet.js`: the audio worklet `loopzero-host/talk-capture` loads.
 * - `POST <base>/audio?chat=<id>&rate=<hz>`: raw PCM; 204. Voice activity is detected here.
 * - `GET  <base>/events?chat=<id>`: `text/event-stream` of {@link TalkWireEvent} as JSON.
 * - `POST <base>/end?chat=<id>`: ends the utterance in progress and the conversation; 204.
 * - `GET  <base>/wake/<file>`: with `wake`, the on-device wake detector's worker, engine and model.
 *
 * Posts rather than a WebSocket: the handler stays a `Request → Response` function any host can
 * mount behind its own auth, and a streamed request body needs HTTP/2, which a loopback listener
 * does not speak.
 */
// eslint-disable-next-line max-lines-per-function -- one closure over the open conversations
export function createTalkRoutes(options: TalkRoutesOptions): TalkRoutes {
  if (!options.basePath.startsWith('/') || options.basePath.endsWith('/')) {
    throw new TalkError(
      'invalid_option',
      `basePath must start with / and not end with one: ${options.basePath}`,
    )
  }
  const maxChunkBytes = requirePositive('maxChunkBytes', options.maxChunkBytes ?? 262_144)
  const idleMs = requirePositive('idleMs', options.idleMs ?? 120_000)
  const report = (error: unknown): void => options.onError?.(error)
  const conversations = new Map<string, Conversation>()

  const sweep = setInterval(
    () => {
      const cutoff = Date.now() - idleMs
      for (const [chatId, conversation] of conversations) {
        if (conversation.listeners.size === 0 && conversation.lastActive < cutoff) {
          conversation.session.close()
          conversations.delete(chatId)
        }
      }
    },
    Math.min(idleMs, 30_000),
  )
  sweep.unref()

  const conversationOf = (chatId: string): Conversation => {
    const existing = conversations.get(chatId)
    if (existing !== undefined) return existing
    const listeners = new Set<(event: TalkWireEvent) => void>()
    const backlog: TalkWireEvent[] = []
    const session = createTalkSession({
      ...options.sessionFor(chatId),
      onEvent(event) {
        const wire = toWire(event)
        if (listeners.size === 0) {
          backlog.push(wire)
          if (backlog.length > MAX_BUFFERED_EVENTS) backlog.shift()
          return
        }
        for (const listener of listeners) listener(wire)
      },
    })
    const created: Conversation = {
      session,
      segmenter: undefined,
      rate: undefined,
      listeners,
      backlog,
      lastActive: Date.now(),
    }
    conversations.set(chatId, created)
    return created
  }

  const segmenterOf = (conversation: Conversation, rate: number): UtteranceSegmenter => {
    if (conversation.segmenter !== undefined && conversation.rate === rate)
      return conversation.segmenter
    conversation.segmenter?.flush()
    conversation.rate = rate
    conversation.segmenter = createUtteranceSegmenter({
      ...options.segmenter,
      sampleRate: rate,
      onSpeechStart: () => {
        conversation.session.speechStarted()
      },
      onUtterance: (utterance) => {
        conversation.session.hear(utterance).catch(report)
      },
    })
    return conversation.segmenter
  }

  async function audio(request: Request, chatId: string, url: URL): Promise<Response> {
    if (request.method !== 'POST') return plain(405, METHOD_NOT_ALLOWED, { allow: 'POST' })
    const rate = Number(url.searchParams.get('rate'))
    if (!Number.isInteger(rate) || rate < MIN_RATE || rate > MAX_RATE) {
      return plain(400, `Expected a rate between ${MIN_RATE} and ${MAX_RATE} Hz.`)
    }
    const declared = Number(request.headers.get('content-length') ?? 0)
    if (declared > maxChunkBytes) return plain(413, 'The audio chunk is too large.')
    const body = new Uint8Array(await request.arrayBuffer())
    if (body.byteLength > maxChunkBytes) return plain(413, 'The audio chunk is too large.')
    if (body.byteLength % 2 !== 0) return plain(400, 'Expected 16-bit samples: an even byte count.')
    const conversation = conversationOf(chatId)
    conversation.lastActive = Date.now()
    const samples = new Int16Array(body.byteLength / 2)
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength)
    for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true)
    segmenterOf(conversation, rate).push(samples)
    return new Response(null, { status: 204, headers: NO_STORE })
  }

  function events(request: Request, chatId: string): Response {
    if (request.method !== 'GET') return plain(405, METHOD_NOT_ALLOWED, { allow: 'GET' })
    return new Response(eventStream(conversationOf(chatId), request.signal), {
      status: 200,
      headers: {
        'content-type': 'text/event-stream; charset=utf-8',
        ...NO_STORE,
        'x-accel-buffering': 'no',
      },
    })
  }

  /** The wake worker, under its own policy, or one of the pinned files by exact name. */
  function wakeFile(request: Request, name: string): Response {
    const assets = options.wake
    const file = assets?.files.get(name)
    if (assets === undefined || (name !== WAKE_WORKER_FILE && file === undefined)) {
      return plain(404, 'Not found.')
    }
    if (request.method !== 'GET') return plain(405, METHOD_NOT_ALLOWED, { allow: 'GET' })
    if (file === undefined) {
      return new Response(WAKE_WORKER_JS, {
        headers: {
          'content-type': 'text/javascript; charset=utf-8',
          'content-security-policy': WAKE_WORKER_POLICY,
          ...NO_STORE,
        },
      })
    }
    return new Response(file.bytes as Uint8Array<ArrayBuffer>, {
      headers: {
        'content-type': file.contentType,
        // The bytes are pinned: a new engine or model is a new release with new pins.
        'cache-control': 'public, max-age=31536000, immutable',
      },
    })
  }

  function end(request: Request, chatId: string): Response {
    if (request.method !== 'POST') return plain(405, METHOD_NOT_ALLOWED, { allow: 'POST' })
    const conversation = conversations.get(chatId)
    if (conversation !== undefined) {
      conversation.segmenter?.flush()
      conversation.lastActive = Date.now()
    }
    return new Response(null, { status: 204, headers: NO_STORE })
  }

  return {
    // eslint-disable-next-line complexity -- a route table, one branch per route
    async handle(request) {
      const url = new URL(request.url)
      const { pathname } = url
      if (pathname === `${options.basePath}/${CAPTURE_WORKLET_FILE}`) {
        if (request.method !== 'GET') return plain(405, METHOD_NOT_ALLOWED, { allow: 'GET' })
        return new Response(CAPTURE_WORKLET_JS, {
          headers: { 'content-type': 'text/javascript; charset=utf-8', ...NO_STORE },
        })
      }
      if (pathname === options.basePath) {
        if (request.method !== 'GET') return plain(405, METHOD_NOT_ALLOWED, { allow: 'GET' })
        const described = options.describe?.() ?? {}
        const body =
          options.wake === undefined ? described : { ...described, wake: options.wake.description }
        return Response.json(body, { headers: NO_STORE })
      }
      if (!pathname.startsWith(`${options.basePath}/`)) return undefined
      const action = pathname.slice(options.basePath.length + 1)
      if (action.startsWith(WAKE_PREFIX)) return wakeFile(request, action.slice(WAKE_PREFIX.length))
      if (action !== 'audio' && action !== 'events' && action !== 'end')
        return plain(404, 'Not found.')
      const chatId = url.searchParams.get('chat') ?? ''
      if (!CHAT_ID.test(chatId)) return plain(400, 'Expected a chat id in the "chat" parameter.')
      if (action === 'audio') return audio(request, chatId, url)
      if (action === 'events') return events(request, chatId)
      return end(request, chatId)
    },
    close() {
      clearInterval(sweep)
      for (const conversation of conversations.values()) conversation.session.close()
      conversations.clear()
    },
  }
}
