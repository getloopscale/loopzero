import { describe, expect, it } from 'vitest'

import {
  WEBHOOK_MAX_BODY_BYTES,
  createWebhookRouter,
  webhookAccountOf,
  webhookPlatformOf,
} from '../../src/event-bridge/index.js'
import type { WebhookRoute, WebhookRouterOptions } from '../../src/event-bridge/index.js'

const ORIGIN = 'http://127.0.0.1'

interface Seen {
  readonly channels: string[]
  readonly bodies: string[]
  readonly lines: string[]
}

function router(overrides: Partial<WebhookRouterOptions> = {}): {
  handle: (request: Request) => Promise<Response>
  seen: Seen
} {
  const seen: Seen = { channels: [], bodies: [], lines: [] }
  const echo: WebhookRoute = {
    methods: ['POST'],
    handle: async (request) => {
      seen.bodies.push(await request.text())
      return new Response(null, { status: 202 })
    },
  }
  const handle = createWebhookRouter({
    channels: async (request) => {
      seen.channels.push(new URL(request.url).pathname)
      return new Response(null, { status: 200 })
    },
    write: (line) => seen.lines.push(line),
    triggers: new Map([['deploy', echo]]),
    named: new Map([['voice', echo]]),
    ...overrides,
  })
  return { handle, seen }
}

function post(path: string, body?: BodyInit, headers?: HeadersInit): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: 'POST',
    ...(body === undefined ? {} : { body }),
    ...(headers === undefined ? {} : { headers }),
    ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
  } as RequestInit)
}

describe('webhookPlatformOf and webhookAccountOf', () => {
  it('read the platform and the labelled account of a webhook path, ignoring one trailing slash', () => {
    expect(webhookPlatformOf(new URL(`${ORIGIN}/webhooks/whatsapp`))).toBe('whatsapp')
    expect(webhookAccountOf(new URL(`${ORIGIN}/webhooks/whatsapp`))).toBeUndefined()
    expect(webhookPlatformOf(new URL(`${ORIGIN}/webhooks/line/work_bot/`))).toBe('line')
    expect(webhookAccountOf(new URL(`${ORIGIN}/webhooks/line/work_bot/`))).toBe('work_bot')
    expect(webhookPlatformOf(new URL(`${ORIGIN}/elsewhere`))).toBeUndefined()
  })
})

describe('createWebhookRouter', () => {
  it('hands a gateway platform, with or without an account, to the channels handler', async () => {
    const { handle, seen } = router()
    expect((await handle(post('/webhooks/whatsapp', 'x'))).status).toBe(200)
    expect((await handle(post('/webhooks/line/work_bot', 'x'))).status).toBe(200)
    expect(seen.channels).toEqual(['/webhooks/whatsapp', '/webhooks/line/work_bot'])
  })

  it('routes a trigger and a named route with the body intact, a trailing slash ignored', async () => {
    const { handle, seen } = router()
    expect((await handle(post('/hooks/deploy/', '{"ok":true}'))).status).toBe(202)
    expect((await handle(post('/webhooks/voice', 'call'))).status).toBe(202)
    expect(seen.bodies).toEqual(['{"ok":true}', 'call'])
    expect(seen.channels).toEqual([])
  })

  it('answers 404 for an unknown trigger, a bad trigger name, a named route with an account and any other path', async () => {
    const { handle, seen } = router()
    for (const path of ['/hooks/missing', '/hooks/Bad_Name', '/webhooks/voice/extra', '/other']) {
      expect((await handle(post(path, 'x'))).status, path).toBe(404)
    }
    expect(seen.bodies).toEqual([])
  })

  it('answers 405 for a method a trigger or named route does not take', async () => {
    const { handle } = router()
    expect((await handle(new Request(`${ORIGIN}/hooks/deploy`))).status).toBe(405)
    expect((await handle(new Request(`${ORIGIN}/webhooks/voice`))).status).toBe(405)
  })

  it('answers 413 and closes the connection for a declared or streamed body past the cap', async () => {
    const { handle, seen } = router({ maxBodyBytes: 8 })
    const declared = await handle(post('/hooks/deploy', 'x', { 'content-length': '9' }))
    expect(declared.status).toBe(413)
    expect(declared.headers.get('connection')).toBe('close')
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(5))
        controller.enqueue(new Uint8Array(5))
        controller.close()
      },
    })
    expect((await handle(post('/hooks/deploy', stream))).status).toBe(413)
    expect(seen.bodies).toEqual([])
  })

  it('caps at 1 MiB by default and accepts a body of exactly that size', async () => {
    expect(WEBHOOK_MAX_BODY_BYTES).toBe(1_048_576)
    const { handle, seen } = router()
    expect(
      (await handle(post('/hooks/deploy', new Uint8Array(WEBHOOK_MAX_BODY_BYTES)))).status,
    ).toBe(202)
    expect(seen.bodies[0]).toHaveLength(WEBHOOK_MAX_BODY_BYTES)
    expect(
      (await handle(post('/hooks/deploy', new Uint8Array(WEBHOOK_MAX_BODY_BYTES + 1)))).status,
    ).toBe(413)
  })

  it('answers 400 and writes the reason when the body cannot be read', async () => {
    const { handle, seen } = router()
    const broken = new ReadableStream<Uint8Array>({
      pull() {
        throw new Error('client went away')
      },
    })
    expect((await handle(post('/hooks/deploy', broken))).status).toBe(400)
    expect(seen.lines).toEqual(['trigger deploy: request body could not be read: client went away'])
  })

  it('answers 500 with no body and writes the failure when a route throws', async () => {
    const failing: WebhookRoute = {
      methods: ['POST'],
      handle: () => Promise.reject(new Error('route defect')),
    }
    const { handle, seen } = router({ named: new Map([['voice', failing]]) })
    const response = await handle(post('/webhooks/voice', 'x'))
    expect(response.status).toBe(500)
    expect(await response.text()).toBe('')
    expect(seen.lines).toEqual(['voice: webhook failed: route defect'])
  })
})
