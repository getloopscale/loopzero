import { describe, expect, it } from 'vitest'

import {
  AdminRpcError,
  adminRpcParams,
  adminRpcString,
  createAdminRpc,
} from '../../src/admin-rpc/index.js'

const TOKEN = 'admin-rpc-test-token-0123456789'
const failures: { error: unknown; method: string }[] = []
const rpc = createAdminRpc({
  token: TOKEN,
  maxBodyBytes: 256,
  onError: (error, method) => failures.push({ error, method }),
  methods: {
    health: () => ({ status: 'ok' }),
    'cron.get': (params) => {
      const id = adminRpcString(adminRpcParams(params, ['id', 'jobId']), 'id')
      if (id !== 'daily')
        throw new AdminRpcError('NOT_FOUND', `no scheduled job "${id}"`, { details: { id } })
      return { id }
    },
    'device.pair.approve': () => {
      throw new AdminRpcError('NOT_PAIRED', 'no pending request')
    },
    'status.broken': () => {
      throw new Error('internal detail /home/secret')
    },
  },
})

const call = async (
  body: unknown,
  init: { token?: string | null; method?: string; raw?: string } = {},
) => {
  const { token = TOKEN, method = 'POST', raw } = init
  const response = await rpc(
    new Request('http://gateway.test/api/v1/admin/rpc', {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      },
      ...(method === 'GET' ? {} : { body: raw ?? JSON.stringify(body) }),
    }),
  )
  return { status: response!.status, body: (await response!.json()) as Record<string, unknown> }
}

describe('createAdminRpc', () => {
  it('answers a method with the request id and the payload', async () => {
    expect(await call({ id: 'req-1', method: 'health', params: {} })).toEqual({
      status: 200,
      body: { id: 'req-1', ok: true, payload: { status: 'ok' } },
    })
    const generated = await call({ method: 'health' })
    expect(generated.body.id).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('lists its methods with commands.list', async () => {
    expect((await call({ method: 'commands.list' })).body.payload).toEqual({
      methods: ['commands.list', 'health', 'cron.get', 'device.pair.approve', 'status.broken'],
    })
  })

  it('refuses without the bearer token, another verb, a large body and a malformed request', async () => {
    expect(await call({ method: 'health' }, { token: null })).toMatchObject({
      status: 401,
      body: { ok: false, error: { type: 'unauthorized' } },
    })
    expect(
      (await call({ method: 'health' }, { token: 'a-wrong-token-of-same-size-xx' })).status,
    ).toBe(401)
    expect((await call(undefined, { method: 'GET' })).status).toBe(405)
    expect((await call({ method: 'health', params: { pad: 'x'.repeat(400) } })).status).toBe(413)
    expect(await call(undefined, { raw: '{not json' })).toMatchObject({
      status: 400,
      body: { error: { type: 'invalid_request', message: 'request body must be valid JSON' } },
    })
    expect((await call(undefined, { raw: '' })).body).toMatchObject({
      error: { message: 'request body must be JSON' },
    })
    expect((await call([1])).body).toMatchObject({
      error: { message: 'request body must be an object' },
    })
    expect((await call({ params: {} })).body).toMatchObject({
      error: { message: 'method must be a non-empty string' },
    })
  })

  it('refuses a method it does not offer with INVALID_REQUEST', async () => {
    expect(await call({ id: 'x', method: 'config.set' })).toEqual({
      status: 400,
      body: {
        id: 'x',
        ok: false,
        error: {
          code: 'INVALID_REQUEST',
          message: 'admin HTTP RPC method is not supported: config.set',
        },
      },
    })
    expect((await call({ method: 'constructor' })).status).toBe(400)
  })

  it('maps a typed method error to its status and keeps any other error out of the answer', async () => {
    expect(await call({ method: 'cron.get', params: { id: 'weekly' } })).toMatchObject({
      status: 404,
      body: { ok: false, error: { code: 'NOT_FOUND', details: { id: 'weekly' } } },
    })
    expect(
      (await call({ method: 'cron.get', params: { id: 'daily', extra: 1 } })).body,
    ).toMatchObject({
      error: {
        code: 'INVALID_REQUEST',
        message: expect.stringMatching(/params\.extra is not accepted/),
      },
    })
    expect((await call({ method: 'device.pair.approve' })).status).toBe(409)
    const broken = await call({ method: 'status.broken' })
    expect(broken).toMatchObject({
      status: 503,
      body: { ok: false, error: { code: 'UNAVAILABLE' } },
    })
    expect(JSON.stringify(broken.body)).not.toContain('/home/secret')
    expect(failures.at(-1)?.method).toBe('status.broken')
  })

  it('answers only its own path and refuses a short token at construction', async () => {
    expect(await rpc(new Request('http://gateway.test/other', { method: 'POST' }))).toBeUndefined()
    expect(() => createAdminRpc({ token: 'short', methods: {} })).toThrow(/at least 16/)
    expect(() => createAdminRpc({ token: TOKEN, methods: { 'commands.list': () => 1 } })).toThrow(
      /answered by the endpoint/,
    )
  })
})
