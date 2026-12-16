/**
 * A client that disconnects mid-stream must release what the route holds for it.
 *
 * An SSE route subscribes to something when the stream starts and unsubscribes when
 * `request.signal` aborts or the body stream is cancelled. On the Node server neither happened: the
 * handler's `Request` had a signal tied to nothing, and the pipe kept waiting on `reader.read()` after
 * the response closed. Every reconnecting client left one more subscriber behind.
 *
 * Driven over a real socket, because a disconnect is a socket event and a stub `res` cannot have one.
 */
import { createServer, get, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { executeRoute } from '../../packages/loopzero/src/server/http/execute.js'
import type { ServerRouteNode } from '../../packages/loopzero/src/server/scan/match.js'

const ROUTE: ServerRouteNode = {
  filePath: '/virtual/events.mjs',
  routePath: '/api/events',
  pattern: /^\/api\/events$/u,
  paramNames: [],
}

/** What the route saw: its request signal, and whether its body stream was cancelled. */
interface RouteObservation {
  signal?: AbortSignal
  cancelled: boolean
}

function streamingRoute(seen: RouteObservation) {
  return async () => ({
    GET: {
      policy: 'public' as const,
      handler: ({ request }: { request: Request }) => {
        seen.signal = request.signal
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            // One event, then the stream stays open the way a subscription does.
            controller.enqueue(new TextEncoder().encode('data: one\n\n'))
          },
          cancel() {
            seen.cancelled = true
          },
        })
        return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
      },
    },
  })
}

let server: Server | undefined

afterEach(async () => {
  await new Promise<void>((resolve) => {
    if (server === undefined) resolve()
    else server.close(() => resolve())
  })
  server = undefined
})

async function serveAndDisconnect(seen: RouteObservation): Promise<void> {
  server = createServer((req, res) => {
    void executeRoute({
      req,
      res,
      method: 'GET',
      params: {},
      route: ROUTE,
      loadModule: streamingRoute(seen),
    })
  })
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  await new Promise<void>((resolve, reject) => {
    const request = get(`http://127.0.0.1:${String(port)}/api/events`, (response) => {
      response.once('data', () => {
        response.destroy()
        resolve()
      })
    })
    request.on('error', reject)
  })
}

describe('a client that disconnects from a streaming route', () => {
  it('aborts the request signal the handler was given', async () => {
    const seen: RouteObservation = { cancelled: false }

    await serveAndDisconnect(seen)

    await vi.waitFor(() => expect(seen.signal?.aborted).toBe(true), { timeout: 2000 })
  })

  it('cancels the response body stream', async () => {
    const seen: RouteObservation = { cancelled: false }

    await serveAndDisconnect(seen)

    await vi.waitFor(() => expect(seen.cancelled).toBe(true), { timeout: 2000 })
  })
})
