/**
 * The loopback gateway of a browser observer: it serves noVNC and the screen's WebSocket from the
 * container, only under a path that carries a live token.
 *
 * @internal
 */

import { createServer, request as httpRequest } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { connect } from 'node:net'
import type { AddressInfo, Socket } from 'node:net'
import type { Duplex } from 'node:stream'

import type { createObserverTickets } from './observer-tickets.js'

const OBSERVER_PATH = /^\/observer\/([A-Za-z0-9_-]{43})\/([A-Za-z0-9_./-]*)$/

/** The request's path without its query: the gateway routes on nothing else. */
function pathOf(request: IncomingMessage): string {
  return (request.url ?? '/').split('?')[0] ?? '/'
}

function refuse(response: ServerResponse, status: number, message: string): void {
  response.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(`${message}\n`)
}

const REFUSAL = {
  unknown: [404, 'Not Found', 'unknown observer token'],
  expired: [410, 'Gone', 'observer token expired'],
  spent: [410, 'Gone', 'observer token already used'],
} as const

/** The loopback server a watcher's browser talks to. */
export interface Gateway {
  readonly origin: string
  close(): Promise<void>
}

/** The loopback gateway in front of websockify on `upstreamPort`, gated by `tickets`. */
export async function startGateway(
  upstreamPort: number,
  tickets: ReturnType<typeof createObserverTickets>,
): Promise<Gateway> {
  const open = new Set<Socket | Duplex>()
  const track = (socket: Socket | Duplex): void => {
    open.add(socket)
    socket.once('close', () => {
      open.delete(socket)
    })
  }
  const serveFile = (request: IncomingMessage, response: ServerResponse): void => {
    const match = OBSERVER_PATH.exec(pathOf(request))
    if (match === null || match[2].split('/').includes('..')) {
      refuse(response, 404, 'not found')
      return
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      refuse(response, 405, 'method not allowed')
      return
    }
    const state = tickets.check(match[1])
    if (state !== 'ok' && state !== 'spent') {
      const [status, , message] = REFUSAL[state]
      refuse(response, status, message)
      return
    }
    if (match[2] === 'websockify') {
      refuse(response, 426, 'the screen is a WebSocket')
      return
    }
    const upstream = httpRequest(
      { host: '127.0.0.1', port: upstreamPort, path: `/${match[2]}`, method: request.method },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, {
          ...(answer.headers['content-type'] === undefined
            ? {}
            : { 'content-type': answer.headers['content-type'] }),
          ...(answer.headers['content-length'] === undefined
            ? {}
            : { 'content-length': answer.headers['content-length'] }),
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
          'x-content-type-options': 'nosniff',
        })
        answer.pipe(response)
      },
    )
    upstream.once('error', (error) => {
      if (!response.headersSent)
        refuse(response, 502, `the observer container did not answer: ${error.message}`)
      else response.destroy(error)
    })
    upstream.end()
  }
  const server = createServer(serveFile)
  server.on('connection', track)
  server.on('upgrade', (request: IncomingMessage, client: Duplex, head: Buffer) => {
    track(client)
    const match = OBSERVER_PATH.exec(pathOf(request))
    const answer = (status: number, reason: string, message: string): void => {
      client.end(
        `HTTP/1.1 ${String(status)} ${reason}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${String(Buffer.byteLength(message))}\r\n\r\n${message}`,
      )
    }
    if (match?.[2] !== 'websockify') {
      answer(404, 'Not Found', 'not found')
      return
    }
    const state = tickets.spend(match[1])
    if (state !== 'ok') {
      const [status, reason, message] = REFUSAL[state]
      answer(status, reason, message)
      return
    }
    const upstream = connect(upstreamPort, '127.0.0.1')
    track(upstream)
    const both = (): void => {
      client.destroy()
      upstream.destroy()
    }
    upstream.once('error', both)
    client.once('error', both)
    upstream.once('connect', () => {
      const headers: string[] = []
      for (let index = 0; index + 1 < request.rawHeaders.length; index += 2) {
        const name = request.rawHeaders[index] ?? ''
        if (name.toLowerCase() === 'host') continue
        headers.push(`${name}: ${request.rawHeaders[index + 1] ?? ''}`)
      }
      upstream.write(
        `GET /websockify HTTP/1.1\r\nHost: 127.0.0.1:${String(upstreamPort)}\r\n${headers.join('\r\n')}\r\n\r\n`,
      )
      if (head.length > 0) upstream.write(head)
      client.pipe(upstream).pipe(client)
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo
  return {
    origin: `http://127.0.0.1:${String(port)}`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of open) socket.destroy()
        server.close(() => {
          resolve()
        })
      }),
  }
}
