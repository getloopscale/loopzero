import {
  encodeSse,
  formatSseFrame,
  RUN_ID_HEADER,
  SSE_BASE_HEADERS,
  SSE_DONE_FRAME,
} from './durable-ui-message-stream-response.js'
import { streamRunFromStore } from './resume-from-run-event-store.js'
import type { RunEventCache } from './run-event-cache.js'
import { getRunEventStore, type RunEventStore } from './run-event-store.js'

/**
 * M37 — the reconnect / observe endpoint handler for
 * `GET /api/agents/<name>/runs/<runId>/stream`.
 *
 * Replays the frames the client missed (`seq > Last-Event-ID`, SSE-native), then
 * — if the run is still live — follows the live tail; a SECOND client can
 * observe a run a first started. Run already ended ⇒ replay + `[DONE]`. Unknown
 * `runId` ⇒ 404. The request `AbortSignal` unsubscribes on disconnect.
 *
 * {@link handleAgentRunReconnectShared} also reads a run this instance does not hold from the
 * shared run event store.
 */

const RUN_STREAM_PATH = /^\/api\/agents\/([^/]+)\/runs\/([^/]+)\/stream$/

/**
 * Match `GET /api/agents/<name>/runs/<runId>/stream`; returns the decoded
 * `{ name, runId }` or `null` to fall through (mirrors `isMcpPath` etc.).
 */
export function isAgentRunStreamPath(urlPath: string): { name: string; runId: string } | null {
  const m = RUN_STREAM_PATH.exec(urlPath)
  return m ? { name: decodeURIComponent(m[1]), runId: decodeURIComponent(m[2]) } : null
}

/** Parse `Last-Event-ID` (a frame `seq`) to a number; absent/invalid ⇒ -1 (replay from the start). */
function parseLastEventId(raw: string | null): number {
  if (raw === null) return -1
  const n = Number.parseInt(raw, 10)
  return Number.isInteger(n) && n >= 0 ? n : -1
}

function runNotFound(runId: string): Response {
  return new Response(
    JSON.stringify({ error: { code: 'RUN_NOT_FOUND', message: `Unknown run '${runId}'.` } }),
    {
      status: 404,
      headers: { 'content-type': 'application/json' },
    },
  )
}

/** A run another instance streamed, served from the shared store; 404 when the store lacks it too. */
async function resumeFromStore(
  runId: string,
  request: Request,
  store: RunEventStore,
): Promise<Response> {
  const afterSeq = parseLastEventId(request.headers.get('last-event-id'))
  const first = await store.read(runId, afterSeq)
  if (!first.known) return runNotFound(runId)
  return new Response(streamRunFromStore(store, runId, first, afterSeq, request.signal), {
    headers: { ...SSE_BASE_HEADERS, [RUN_ID_HEADER]: runId },
  })
}

/**
 * {@link handleAgentRunReconnect} for a deployment with more than one instance: a run this
 * instance does not hold is read from the shared run event store (`setRunEventStore`), so a
 * reconnect that lands on another instance still resumes. Without a store it answers exactly as
 * `handleAgentRunReconnect` does.
 */
export async function handleAgentRunReconnectShared(
  runId: string,
  request: Request,
  cache: RunEventCache,
  store: RunEventStore | undefined = getRunEventStore(),
): Promise<Response> {
  if (cache.has(runId) || store === undefined) return handleAgentRunReconnect(runId, request, cache)
  return resumeFromStore(runId, request, store)
}

export function handleAgentRunReconnect(
  runId: string,
  request: Request,
  cache: RunEventCache,
): Response {
  // Unknown run ⇒ 404 (a run never started here, or already evicted).
  if (!cache.has(runId)) return runNotFound(runId)

  const afterSeq = parseLastEventId(request.headers.get('last-event-id'))

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false
      const safeEnqueue = (text: string): void => {
        if (closed) return
        try {
          controller.enqueue(encodeSse(text))
        } catch {
          /* controller already closed by an abort race — ignore */
        }
      }
      const close = (): void => {
        if (closed) return
        safeEnqueue(SSE_DONE_FRAME)
        closed = true
        try {
          controller.close()
        } catch {
          /* already closed */
        }
      }

      // Atomic: snapshot replay frames AND subscribe to the live tail in one tick.
      const res = cache.attach(
        runId,
        afterSeq,
        (frame) => {
          safeEnqueue(formatSseFrame(frame.seq, frame.data))
        },
        () => {
          close()
        },
      )
      // Evicted between has() and attach() (rare TOCTOU) ⇒ just end the stream.
      if (!res.known) {
        close()
        return
      }
      for (const frame of res.replay) {
        safeEnqueue(formatSseFrame(frame.seq, frame.data))
      }
      if (res.ended) {
        close()
        return
      }
      // Client disconnects ⇒ detach the live listener + close.
      request.signal.addEventListener('abort', () => {
        res.unsubscribe()
        close()
      })
    },
  })

  return new Response(stream, { headers: { ...SSE_BASE_HEADERS, [RUN_ID_HEADER]: runId } })
}
