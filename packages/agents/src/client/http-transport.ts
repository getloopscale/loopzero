import type {
  WireTransport as ChatTransport,
  WireChunk as UIMessageChunk,
} from 'loopzero-presenter/wire'

import { AGENT_ACTION_HEADERS, agentRequestHeaders } from '../wire/agent-request-headers.js'
import { responseToChunkStream } from '../wire/consume-ui-message-stream.js'

import type { AgentTransport, ApprovalDecision } from './transport.js'

/** Extra request headers — a static record OR a resolver called per request (for dynamic auth). */
export type HeadersResolver = Record<string, string> | (() => Record<string, string> | undefined)

export interface HttpTransportOptions {
  /** Agent endpoint path or URL, e.g. `/api/agents/support`. */
  api: string
  /**
   * Extra request headers (e.g. auth). Static record OR a resolver evaluated on EVERY request — pass a
   * resolver when the value is dynamic (a rotating JWT), so a stale header is never sent. Merged UNDER
   * per-request headers.
   */
  headers?: HeadersResolver
  /** Override fetch (primarily for tests / non-browser hosts) — static; resolved once at construction. */
  fetch?: typeof fetch
  /**
   * Where the server-minted run id lives between requests — the key `reconnectToStream` needs
   * (getloopscale/loopzero#387).
   *
   * Defaults to an in-memory cell, which is what this transport always did and what keeps a
   * reconnect working within one page lifetime. That default is also why a RELOAD could not
   * reconnect: the new page builds a fresh transport with an empty cell, so `reconnectToStream`
   * returns `null` before it reaches the network — while the server still holds the run in its
   * cache and would replay it.
   *
   * The medium is the CONSUMER's decision, not this package's. `sessionStorage` matches a run's
   * lifetime better than `localStorage`, and either would be a client library writing to browser
   * storage nobody asked it to write to, with privacy and SSR consequences. So the seam is injected
   * and the package stores nothing it was not handed a place for:
   *
   * ```ts
   * new HttpTransport({
   *   api: '/api/agents/support',
   *   runIdStore: {
   *     get: () => sessionStorage.getItem('loopzero.runId') ?? undefined,
   *     set: (id) => {
   *       if (id === undefined) sessionStorage.removeItem('loopzero.runId')
   *       else sessionStorage.setItem('loopzero.runId', id)
   *     },
   *   },
   * })
   * ```
   *
   * Deliberately NOT included: reconnecting automatically on load. This makes a cached run
   * REACHABLE; reaching for it is a product decision nobody has asked for.
   */
  runIdStore?: RunIdStore
}

/**
 * Where the reconnect key is kept.
 *
 * Two methods rather than a storage object, so a consumer can back it with `sessionStorage`, a
 * cookie, a router param, or a test double — the transport never learns which.
 */
export interface RunIdStore {
  get: () => string | undefined
  set: (runId: string | undefined) => void
}

/** The default: one cell in memory, which is exactly what the private field used to be. */
function inMemoryRunIdStore(): RunIdStore {
  let runId: string | undefined
  return {
    get: () => runId,
    set: (next) => {
      runId = next
    },
  }
}

/** Normalize `ai`'s `Record | Headers | undefined` header option into a plain record. */
function toRecord(headers: Record<string, string> | Headers | undefined): Record<string, string> {
  if (headers === undefined) return {}
  if (headers instanceof Headers) return Object.fromEntries(headers.entries())
  return headers
}

/**
 * M41 (ADR-0050 D3) — `ChatTransport` over the web agent path.
 *
 * - `sendMessages`: `POST <api>` with the UIMessageStream `accept` + the `X-LoopZero-Action` CSRF header
 *   (HTTP method + headers are identical to the pre-M41 `useAgent` fetch; the body shape is a superset —
 *   `{ ...input, messages: [UIMessage] }` — which the server's dual-path parser accepts, so no
 *   regression), captures the server-minted `x-loopzero-run-id`, and returns `ReadableStream<UIMessageChunk>`
 *   via `ai`'s own SSE parser (`responseToChunkStream`).
 * - `reconnectToStream`: `GET <api>/runs/<runId>/stream` (M37 durable transport); 404 → `null` (the run
 *   completed / was evicted). A caller may pass a `Last-Event-ID` header to resume only the tail; by
 *   default the server replays the run from the start and the client upserts by message id (idempotent).
 * - `approve`: `POST <api>/approve/<id>` (out-of-band HITL settle).
 *
 * Implemented directly (not by subclassing `DefaultChatTransport`) because reconnect keys on our
 * server-minted `runId` captured from a response header, which the base class does not expose — see
 * ADR-0050 D3.
 */
export class HttpTransport implements AgentTransport {
  #traceId: string | undefined
  readonly #api: string
  readonly #headers: HeadersResolver
  readonly #fetch: typeof fetch
  /** Where the server-minted id of the last run (from `x-loopzero-run-id`) is kept. */
  readonly #runIds: RunIdStore

  constructor(options: HttpTransportOptions) {
    this.#api = options.api
    this.#headers = options.headers ?? {}
    // BIND the default fetch to globalThis — the native `fetch` throws `TypeError: Illegal invocation` when
    // invoked as a method (`this.#fetch(...)` would set `this` to this transport instance, not the window).
    // An injected fetch (tests / non-browser hosts) is a plain function and is used as-is.
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis)
    this.#runIds = options.runIdStore ?? inMemoryRunIdStore()
  }

  /** Resolve the configured headers per request (a resolver evaluates now — dynamic auth is never stale). */
  #resolveHeaders(): Record<string, string> {
    return (typeof this.#headers === 'function' ? this.#headers() : this.#headers) ?? {}
  }

  async sendMessages(
    options: Parameters<ChatTransport['sendMessages']>[0],
  ): Promise<ReadableStream<UIMessageChunk>> {
    const { messages, abortSignal, headers, body, chatId } = options
    // Only spread an object body (never a primitive — that would emit char-indexed keys). `body` is typed
    // `object | undefined` (ai's `ChatRequestOptions`), so no cast is needed — the guard narrows to
    // `object`. (A runtime-`null` body, which the type forbids, spreads to `{}` — harmless.) The server
    // accepts `{ messages }` (ai shape) AND `{ ...input }` (typed input), preferring the turn text.
    const extra = typeof body === 'object' ? body : undefined
    const response = await this.#fetch(this.#api, {
      method: 'POST',
      headers: agentRequestHeaders(AGENT_ACTION_HEADERS, this.#resolveHeaders(), toRecord(headers)),
      // Send the stable `chatId` as the top-level `id` — the server reads it as the sessionId, so ONE
      // conversation (SDK history + session-scoped tools like `todolist`) persists across turns instead of
      // resetting on a fresh random session each request. Placed last so a session is never shadowed by an
      // `id` field inside the typed input. Undefined chatId ⇒ key omitted ⇒ server falls back (unchanged).
      body: JSON.stringify({ ...extra, messages, id: chatId }),
      signal: abortSignal,
    })
    if (!response.ok) {
      const reason = await envelopeMessageOf(response)
      throw new Error(
        `Agent request to ${this.#api} failed: ${response.status} ${response.statusText}`.trimEnd() +
          (reason === undefined ? '' : `. ${reason}`),
      )
    }
    this.#runIds.set(response.headers.get('x-loopzero-run-id') ?? undefined)
    this.#traceId = response.headers.get('x-loopzero-trace-id') ?? undefined
    return responseToChunkStream(response)
  }

  async reconnectToStream(
    options: Parameters<ChatTransport['reconnectToStream']>[0],
  ): Promise<ReadableStream<UIMessageChunk> | null> {
    const runId = this.#runIds.get()
    if (runId === undefined) return null
    const response = await this.#fetch(`${this.#api}/runs/${runId}/stream`, {
      method: 'GET',
      headers: agentRequestHeaders(this.#resolveHeaders(), toRecord(options.headers)),
    })
    if (response.status === 404) return null
    if (!response.ok) {
      throw new Error(
        `Agent reconnect to run ${runId} failed: ${response.status} ${response.statusText}`,
      )
    }
    return responseToChunkStream(response)
  }

  /** The trace of the last run, to rate it later through {@link sendFeedback}. */
  get lastTraceId(): string | undefined {
    return this.#traceId
  }

  /**
   * Rate a run of an agent that exports `feedback`. Resolves to the id of what was stored, which
   * `PUT <api>/feedback/<id>` takes to change it.
   */
  async sendFeedback(rating: RunRating): Promise<{ id: string }> {
    const traceId = rating.traceId ?? this.#traceId
    if (traceId === undefined) throw new Error('No run to rate: no traceId, and no run was started')
    const response = await this.#fetch(`${this.#api}/feedback`, {
      method: 'POST',
      headers: agentRequestHeaders(
        { 'content-type': 'application/json', 'X-LoopZero-Action': '1' },
        this.#resolveHeaders(),
      ),
      body: JSON.stringify({ ...rating, traceId }),
    })
    if (!response.ok) {
      const reason = await envelopeMessageOf(response)
      throw new Error(
        `Feedback on run ${traceId} failed: ${response.status}` +
          (reason === undefined ? '' : `. ${reason}`),
      )
    }
    return (await response.json()) as { id: string }
  }

  async approve(approvalId: string, decision: ApprovalDecision): Promise<void> {
    const response = await this.#fetch(`${this.#api}/approve/${approvalId}`, {
      method: 'POST',
      headers: agentRequestHeaders(
        { 'content-type': 'application/json', 'X-LoopZero-Action': '1' },
        this.#resolveHeaders(),
      ),
      body: JSON.stringify(decision),
    })
    if (!response.ok) {
      throw new Error(`Approve ${approvalId} failed: ${response.status} ${response.statusText}`)
    }
  }
}

/** What a person says about one run. */
export interface RunRating {
  /** From 0, the worst, to 1, the best. */
  value: number
  comment?: string
  /** What is rated, when the page asks about more than one thing. Default `rating`. */
  name?: string
  /** The run, by its trace. Default: the last one this transport started. */
  traceId?: string
}

/**
 * The `error.message` of a JSON error envelope (`{ error: { code, message } }`), or `undefined` for
 * any other body. A page shows the thrown message, so the server's reason has to travel in it
 * (getloopscale/loopzero#64); an HTML error page from a proxy does not.
 */
async function envelopeMessageOf(response: Response): Promise<string | undefined> {
  if (!(response.headers.get('content-type') ?? '').includes('application/json')) return undefined
  try {
    const body = (await response.json()) as { error?: { message?: unknown } } | null
    const message = body?.error?.message
    return typeof message === 'string' && message.trim() !== '' ? message.trim() : undefined
  } catch {
    return undefined
  }
}
