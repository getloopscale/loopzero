/**
 * Sending through a push service (RFC 8030): the request a push service receives, what each answer
 * does to the subscription (404 and 410 remove it, 429 and 5xx retry with backoff), and the admin
 * RPC methods a console page subscribes and tests through.
 */
import { createPublicKey, verify } from 'node:crypto'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { createAdminRpc } from '../../src/admin-rpc/index.js'
import {
  createWebPush,
  decryptWebPushPayload,
  generateVapidKeys,
  type WebPush,
  webPushMethods,
} from '../../src/web-push/index.js'

const TOKEN = 'web-push-admin-token-0123456789'
const CATEGORIES = ['approvals', 'pairing'] as const

/** A browser: its subscription keys, and the private key that only it holds. */
function browser(endpoint: string) {
  const pair = generateVapidKeys()
  const auth = Buffer.alloc(16, endpoint.length % 255)
  return {
    endpoint,
    keys: { p256dh: pair.publicKey, auth: auth.toString('base64url') },
    read: (body: Buffer) =>
      JSON.parse(
        decryptWebPushPayload(body, {
          privateKey: Buffer.from(pair.privateKey, 'base64url'),
          auth,
        }).toString('utf8'),
      ) as Record<string, unknown>,
  }
}

interface Received {
  readonly url: string
  readonly headers: Headers
  readonly body: Buffer
}

/** A push service that answers each request with the next status of `script` (then 201). */
function pushService(
  script: (number | { status: number; retryAfter?: string } | 'network')[] = [],
) {
  const received: Received[] = []
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init)
    received.push({
      url: request.url,
      headers: request.headers,
      body: Buffer.from(await request.arrayBuffer()),
    })
    const next = script.shift() ?? 201
    if (next === 'network') throw new TypeError('fetch failed')
    const { status, retryAfter } =
      typeof next === 'number' ? { status: next, retryAfter: undefined } : next
    return new Response(null, {
      status,
      headers: retryAfter === undefined ? {} : { 'retry-after': retryAfter },
    })
  }
  return { received, fetch }
}

function setup(service = pushService(), extra: { now?: () => number } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'web-push-send-'))
  const waits: number[] = []
  const push = createWebPush({
    keyFile: join(root, 'vapid.json'),
    subscriptionsFile: join(root, 'subscriptions.json'),
    subject: 'mailto:owner@example.com',
    categories: CATEGORIES,
    fetch: service.fetch,
    sleep: (ms) => {
      waits.push(ms)
      return Promise.resolve()
    },
    ...extra,
  })
  return { push, service, waits, root }
}

const message = {
  title: 'Approval requested',
  body: 'Open the panel.',
  tag: 'approval-1',
  url: '/webchat#approvals',
}

describe('createWebPush().send', () => {
  it('posts an aes128gcm body the browser decrypts, with TTL, Urgency, Topic and a VAPID header', async () => {
    const { push, service } = setup()
    const phone = browser('https://push.example.net/send/phone')
    await push.subscriptions.save(phone)
    const results = await push.send(message, {
      category: 'approvals',
      ttlSeconds: 120,
      urgency: 'high',
    })
    expect(results).toEqual([
      expect.objectContaining({ outcome: 'delivered', status: 201, attempts: 1 }),
    ])
    const [request] = service.received
    expect(request?.url).toBe(phone.endpoint)
    expect(request?.headers.get('content-encoding')).toBe('aes128gcm')
    expect(request?.headers.get('ttl')).toBe('120')
    expect(request?.headers.get('urgency')).toBe('high')
    expect(request?.headers.get('topic')).toMatch(/^[A-Za-z0-9_-]{1,32}$/)
    expect(phone.read(request!.body)).toEqual(message)
    const authorization = request?.headers.get('authorization') ?? ''
    const [, jwt = '', k = ''] = /^vapid t=([^,]+), k=(.+)$/.exec(authorization) ?? []
    expect(k).toBe(push.publicKey())
    const [head = '', claims = '', signature = ''] = jwt.split('.')
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toMatchObject({
      aud: 'https://push.example.net',
      sub: 'mailto:owner@example.com',
    })
    const raw = Buffer.from(k, 'base64url')
    const key = createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: raw.subarray(1, 33).toString('base64url'),
        y: raw.subarray(33).toString('base64url'),
      },
      format: 'jwk',
    })
    expect(
      verify(
        'sha256',
        Buffer.from(`${head}.${claims}`),
        { key, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(true)
  })

  it('removes a subscription the push service answers 410 or 404 for', async () => {
    const { push } = setup(pushService([410, 404]))
    await push.subscriptions.save(browser('https://push.example.net/gone'))
    await push.subscriptions.save(browser('https://push.example.net/unknown'))
    const results = await push.send(message, { category: 'approvals', ttlSeconds: 60 })
    expect(results.map((result) => [result.outcome, result.status, result.attempts])).toEqual([
      ['expired', 410, 1],
      ['expired', 404, 1],
    ])
    expect(push.subscriptions.list()).toEqual([])
  })

  it('retries a 429 after the Retry-After it names, then delivers', async () => {
    const { push, waits } = setup(pushService([{ status: 429, retryAfter: '3' }]))
    await push.subscriptions.save(browser('https://push.example.net/busy'))
    const [result] = await push.send(message, { category: 'approvals', ttlSeconds: 60 })
    expect(result).toMatchObject({ outcome: 'delivered', attempts: 2 })
    expect(waits).toEqual([3000])
  })

  it('retries 5xx and network failures with doubling waits, and keeps the subscription when all fail', async () => {
    const { push, waits } = setup(pushService([503, 'network', 500]))
    await push.subscriptions.save(browser('https://push.example.net/down'))
    const [result] = await push.send(message, { category: 'approvals', ttlSeconds: 600 })
    expect(result).toMatchObject({ outcome: 'failed', status: 500, attempts: 3 })
    expect(waits).toEqual([1000, 2000])
    expect(push.subscriptions.list()).toHaveLength(1)
  })

  it('does not retry a refusal such as 400 or 403, and keeps the subscription', async () => {
    const { push, service } = setup(pushService([403]))
    await push.subscriptions.save(browser('https://push.example.net/refused'))
    const [result] = await push.send(message, { category: 'approvals', ttlSeconds: 60 })
    expect(result).toMatchObject({ outcome: 'failed', status: 403, attempts: 1 })
    expect(service.received).toHaveLength(1)
    expect(push.subscriptions.list()).toHaveLength(1)
  })

  it('stops retrying once the wait would outlive the message TTL', async () => {
    // Each wait is under the 30 s cap; the second would bring the total past the 30 s TTL.
    const { push, waits } = setup(
      pushService([
        { status: 429, retryAfter: '20' },
        { status: 429, retryAfter: '20' },
      ]),
    )
    await push.subscriptions.save(browser('https://push.example.net/slow'))
    const [result] = await push.send(message, { category: 'approvals', ttlSeconds: 30 })
    expect(result).toMatchObject({ outcome: 'failed', status: 429, attempts: 2 })
    expect(waits).toEqual([20_000])
  })

  it('gives up on a Retry-After longer than the longest wait it accepts', async () => {
    const { push, waits } = setup(pushService([{ status: 503, retryAfter: '120' }]))
    await push.subscriptions.save(browser('https://push.example.net/later'))
    const [result] = await push.send(message, { category: 'approvals', ttlSeconds: 3600 })
    expect(result).toMatchObject({ outcome: 'failed', status: 503, attempts: 1 })
    expect(waits).toEqual([])
  })

  it('sends a category only to the browsers that chose it', async () => {
    const { push, service } = setup()
    const approvalsOnly = browser('https://push.example.net/a')
    const pairingOnly = browser('https://push.example.net/p')
    await push.subscriptions.save({ ...approvalsOnly, categories: ['approvals'] })
    await push.subscriptions.save({ ...pairingOnly, categories: ['pairing'] })
    await push.send(message, { category: 'pairing', ttlSeconds: 60 })
    expect(service.received.map((request) => request.url)).toEqual([pairingOnly.endpoint])
  })

  it('refuses a message larger than one push record before sending anything', async () => {
    const { push, service } = setup()
    await push.subscriptions.save(browser('https://push.example.net/x'))
    await expect(
      push.send({ ...message, body: 'x'.repeat(4000) }, { category: 'approvals', ttlSeconds: 60 }),
    ).rejects.toMatchObject({ code: 'payload_too_large' })
    expect(service.received).toEqual([])
  })

  it('refuses an unknown category', async () => {
    const { push } = setup()
    await expect(
      push.send(message, { category: 'marketing', ttlSeconds: 60 }),
    ).rejects.toMatchObject({ code: 'invalid_option' })
  })
})

describe('webPushMethods', () => {
  function rpcFor(push: WebPush) {
    const rpc = createAdminRpc({
      token: TOKEN,
      methods: webPushMethods(push, { test: { title: 'Test', body: 'It works.' } }),
    })
    // The type parameter names the payload each call expects: a typed view of the JSON answer.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
    return async <T>(
      method: string,
      params?: unknown,
    ): Promise<{ status: number; body: { ok: boolean; payload: T; error?: { code: string } } }> => {
      const response = await rpc(
        new Request('http://127.0.0.1/api/v1/admin/rpc', {
          method: 'POST',
          headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
          body: JSON.stringify({ method, params }),
        }),
      )
      return { status: response!.status, body: (await response!.json()) as never }
    }
  }

  it('subscribes, reads, sets the categories of, tests and unsubscribes one browser', async () => {
    const { push, service, root } = setup()
    const call = rpcFor(push)
    const laptop = browser('https://push.example.net/laptop')
    const key = await call<{ vapidPublicKey: string }>('push.web.vapidPublicKey')
    expect(key.body.payload.vapidPublicKey).toBe(push.publicKey())
    expect(
      (
        await call('push.web.subscribe', {
          endpoint: laptop.endpoint,
          keys: laptop.keys,
          label: 'Laptop',
        })
      ).status,
    ).toBe(200)
    const status = await call<{
      subscribed: boolean
      count: number
      categories: string[]
      subscription: { categories: string[] }
    }>('push.web.status', { endpoint: laptop.endpoint })
    expect(status.body.payload).toMatchObject({
      subscribed: true,
      count: 1,
      categories: [...CATEGORIES],
      subscription: { categories: [...CATEGORIES] },
    })
    expect(
      (
        await call('push.web.preferences.set', {
          endpoint: laptop.endpoint,
          categories: ['pairing'],
        })
      ).status,
    ).toBe(200)
    expect(push.subscriptions.find(laptop.endpoint)?.categories).toEqual(['pairing'])
    const test = await call<{ results: { outcome: string }[] }>('push.web.test', {
      endpoint: laptop.endpoint,
    })
    expect(test.body.payload.results).toEqual([expect.objectContaining({ outcome: 'delivered' })])
    expect(laptop.read(service.received[0]!.body)).toMatchObject({
      title: 'Test',
      body: 'It works.',
    })
    expect(
      (await call<{ removed: boolean }>('push.web.unsubscribe', { endpoint: laptop.endpoint })).body
        .payload.removed,
    ).toBe(true)
    expect(push.subscriptions.list()).toEqual([])
    // No answer of any method carries the private key.
    const { privateKey } = JSON.parse(readFileSync(join(root, 'vapid.json'), 'utf8')) as {
      privateKey: string
    }
    for (const method of ['push.web.vapidPublicKey', 'push.web.status'])
      expect(JSON.stringify((await call(method)).body)).not.toContain(privateKey)
  })

  it('answers INVALID_REQUEST for a bad subscription and NOT_FOUND for testing a browser that is not subscribed', async () => {
    const { push } = setup()
    const call = rpcFor(push)
    expect(
      (
        await call('push.web.subscribe', {
          endpoint: 'http://push.example.net/x',
          keys: browser('x').keys,
        })
      ).body.error?.code,
    ).toBe('INVALID_REQUEST')
    expect(
      (await call('push.web.subscribe', { endpoint: 'https://push.example.net/x' })).body.error
        ?.code,
    ).toBe('INVALID_REQUEST')
    expect(
      (await call('push.web.test', { endpoint: 'https://push.example.net/none' })).body.error?.code,
    ).toBe('NOT_FOUND')
  })
})
