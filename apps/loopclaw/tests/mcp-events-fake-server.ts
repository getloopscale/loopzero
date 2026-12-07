import { randomBytes } from 'node:crypto'
import { createServer, request } from 'node:http'
import type { Server } from 'node:http'

import { createMcpEventSecret, signMcpEventWebhook } from 'loopzero-sdk/mcp-events'

/**
 * A local MCP server with the Events extension and webhook delivery, written to the shapes recorded
 * from `mcp-webhook-events` 0.2.0 (`loopzero-sdk`'s `tests/mcp/fixtures/events-webhook-recorded.json`):
 * `events/list`, `events/subscribe { name, arguments, delivery: { mode: "webhook", url, secret } }`
 * answered after a signed verification challenge, and events signed with Standard Webhooks.
 */
export interface FakeMcpEventsServer {
  readonly url: string
  readonly methods: string[]
  /** The `arguments` of each `events/subscribe`, in order. */
  readonly subscribedArguments: unknown[]
  /**
   * Delivers one `deploy` event with `data` to the subscribed callback, signed with the
   * subscription's secret (or `secret`); resolves the HTTP status.
   */
  emit(data: Record<string, unknown>, secret?: string): Promise<number>
  close(): Promise<void>
}

const EVENT = 'deploy'
const SUBSCRIPTION_ID = 'sub_deploy'

interface Callback {
  readonly port: number
  readonly path: string
  readonly secret: string
}

/** The callback the subscriber gave, refused unless it is on this machine. */
function callbackOf(delivery: { url?: unknown; secret?: unknown } | undefined): Callback | undefined {
  if (typeof delivery?.url !== 'string' || typeof delivery.secret !== 'string') return undefined
  const given = new URL(delivery.url)
  // A test double only ever delivers to this machine; refuse any other host rather than fetch it.
  if (given.hostname !== '127.0.0.1' && given.hostname !== 'localhost') return undefined
  const port = Number(given.port)
  if (!Number.isInteger(port) || port <= 0 || !/^\/[\w\-./]*$/.test(given.pathname)) return undefined
  return { port, path: given.pathname, secret: delivery.secret }
}

/** One signed POST to the callback; resolves the status and the body. */
function post(callback: Callback, body: string, id: string, secret = callback.secret): Promise<{ status: number; body: string }> {
  const timestamp = Math.floor(Date.now() / 1000)
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: '127.0.0.1',
        port: callback.port,
        path: callback.path,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'webhook-id': id,
          'webhook-timestamp': String(timestamp),
          'webhook-signature': signMcpEventWebhook(secret, id, timestamp, body),
          'x-mcp-subscription-id': SUBSCRIPTION_ID,
        },
      },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }))
      },
    )
    req.on('error', reject)
    req.end(body)
  })
}

/** The extension's verification: a signed single-use challenge the receiver must echo. */
async function verified(callback: Callback): Promise<boolean> {
  const challenge = randomBytes(8).toString('hex')
  const answer = await post(callback, JSON.stringify({ type: 'verification', challenge }), `msg_verification_${challenge}`).catch(() => undefined)
  if (answer?.status !== 200) return false
  try {
    return (JSON.parse(answer.body) as { challenge?: unknown }).challenge === challenge
  } catch {
    return false
  }
}

type Rpc = { id?: number; method?: string; params?: { name?: unknown; arguments?: unknown; delivery?: { url?: unknown; secret?: unknown } } }

export async function fakeMcpEventsServer(): Promise<FakeMcpEventsServer> {
  let callback: Callback | undefined
  let sent = 0
  const methods: string[] = []
  const subscribedArguments: unknown[] = []

  const answer = async (message: Rpc): Promise<{ result?: unknown; error?: unknown }> => {
    if (message.method === 'initialize') {
      return { result: { protocolVersion: '2025-06-18', capabilities: { extensions: { 'io.modelcontextprotocol/events': {} } }, serverInfo: { name: 'fake', version: '1' } } }
    }
    if (message.method === 'events/list') {
      return { result: { events: [{ name: EVENT, description: 'A deploy finished', delivery: ['webhook'], inputSchema: { type: 'object' } }] } }
    }
    if (message.method !== 'events/subscribe') return { result: {} }
    const given = callbackOf(message.params?.delivery)
    if (message.params?.name !== EVENT) return { error: { code: -32602, message: 'Unknown event name' } }
    if (given === undefined || !(await verified(given))) {
      return { error: { code: -32015, message: 'Callback endpoint error', data: { reason: 'challenge_failed' } } }
    }
    callback = given
    subscribedArguments.push(message.params.arguments)
    return { result: { id: SUBSCRIPTION_ID, refreshBefore: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(), cursor: null, truncated: false } }
  }

  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      if (req.method !== 'POST') return void res.writeHead(405).end()
      const message = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Rpc
      methods.push(message.method ?? '')
      if (message.id === undefined) return void res.writeHead(202).end()
      void answer(message).then((reply) => {
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...reply }))
      })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  return {
    url: `http://127.0.0.1:${String(port)}/mcp`,
    methods,
    subscribedArguments,
    emit: async (data, secret) => {
      if (callback === undefined) throw new Error('fake MCP events server: nothing subscribed')
      sent += 1
      const eventId = `evt_${String(sent)}`
      const body = JSON.stringify({ eventId, name: EVENT, timestamp: new Date().toISOString(), data, cursor: null })
      return (await post(callback, body, eventId, secret ?? callback.secret)).status
    },
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
    },
  }
}

/** A `whsec_` secret the subscriber never saw, for a delivery that must be refused. */
export const wrongEventSecret = (): string => createMcpEventSecret()
