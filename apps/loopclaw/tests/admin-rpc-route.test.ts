import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createDevicePairing } from 'loopzero-agents/control'
import { createJobStore, createScheduler, type Scheduler } from 'loopzero-agents/tools'
import { afterEach, describe, expect, it } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { ADMIN_RPC_PATH, adminRpcFirst, readAdminRpcSetting } from '../src/control-plane/admin-rpc-route.js'

const TOKEN = 'admin-rpc-route-token-0123456789abcdef'
const LAPTOP = 'laptop-credential-0123456789-abcdefghijkl'
const PHONE = 'phone-credential-9876543210-mnopqrstuvwx'
const schedulers: Scheduler[] = []

afterEach(async () => {
  for (const scheduler of schedulers.splice(0)) await scheduler.stop()
})

/** The answer's shape as these cases read it; `payload` is absent on a refusal. */
interface RpcAnswer {
  readonly ok: boolean
  readonly payload: {
    readonly methods: string[]
    readonly channels: unknown[]
    readonly agents: unknown[]
    readonly jobs: { readonly id: string }[]
    readonly job: unknown
    readonly pending: { readonly requestId: string; readonly name: string }[]
  } & Record<string, unknown>
  readonly error?: { readonly code: string }
}

/** The endpoint over the real job store, scheduler and device store of `loopzero-agents`. */
async function endpoint(fired: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'admin-rpc-route-'))
  const scheduler = createScheduler({
    store: createJobStore(join(dir, 'schedules.json')),
    run: async (prompt) => {
      fired.push(prompt)
      return { ok: true, text: 'ran' }
    },
    deliver: async () => ({ ok: true }),
    write: () => undefined,
  })
  schedulers.push(scheduler)
  await scheduler.add({ id: 'daily', cron: '0 9 * * *', prompt: 'summarise', target: { platform: 'telegram', channelId: '42' }, createdAt: 1 })
  const devices = createDevicePairing({ dir, report: () => undefined })
  const next = async (request: Request) => (new URL(request.url).pathname === '/api/chat' ? new Response('api') : undefined)
  const handler = adminRpcFirst(
    TOKEN,
    {
      env: { LOOPCLAW_HOME: dir },
      model: 'openrouter/test-model',
      platforms: ['telegram', 'discord'],
      channels: () => ({ started: new Map([['telegram', {}]]), failed: ['discord'] }),
      scheduler: () => scheduler,
      devices,
      startedAt: 1_000,
      now: () => 6_000,
    },
    () => undefined,
    next,
  )
  const call = async (method: string, params?: unknown) => {
    const response = await handler(
      new Request(`http://claw.test${ADMIN_RPC_PATH}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'r', method, ...(params === undefined ? {} : { params }) }),
      }),
    )
    return { status: response!.status, body: (await response!.json()) as RpcAnswer }
  }
  return { handler, call, devices, scheduler }
}

describe('readAdminRpcSetting', () => {
  it('is off by default, on with "on", and refuses another value or a missing control token', () => {
    expect(readAdminRpcSetting({})).toBe(false)
    expect(readAdminRpcSetting({ LOOPCLAW_ADMIN_RPC: 'off' })).toBe(false)
    expect(readAdminRpcSetting({ LOOPCLAW_ADMIN_RPC: 'on', LOOPCLAW_CONTROL_TOKEN: TOKEN })).toBe(true)
    expect(() => readAdminRpcSetting({ LOOPCLAW_ADMIN_RPC: 'yes', LOOPCLAW_CONTROL_TOKEN: TOKEN })).toThrow(LoopClawConfigError)
    expect(() => readAdminRpcSetting({ LOOPCLAW_ADMIN_RPC: 'on' })).toThrow(/needs LOOPCLAW_CONTROL_TOKEN/)
  })
})

describe('the LoopClaw admin RPC methods', () => {
  it('lists the methods LoopClaw offers under OpenClaw names', async () => {
    const { call } = await endpoint()
    expect((await call('commands.list')).body.payload.methods).toEqual([
      'commands.list',
      'health',
      'status',
      'channels.status',
      'agents.list',
      'cron.status',
      'cron.list',
      'cron.get',
      'cron.run',
      'cron.remove',
      'cron.add',
      'cron.update',
      'cron.pause',
      'cron.resume',
      'cron.runs',
      'device.pair.list',
      'device.pair.approve',
      'device.pair.reject',
      'device.pair.remove',
    ])
  })

  it('reports health, status and each channel state', async () => {
    const { call } = await endpoint()
    expect((await call('health')).body.payload).toEqual({ status: 'ok' })
    expect((await call('status')).body.payload).toMatchObject({ model: 'openrouter/test-model', uptimeMs: 5_000, scheduledJobs: 1 })
    expect((await call('channels.status')).body.payload.channels).toEqual([
      { platform: 'telegram', state: 'started' },
      { platform: 'discord', state: 'failed' },
    ])
    expect((await call('channels.status', { channel: 'slack' })).status).toBe(404)
    expect((await call('agents.list')).body.payload.agents[0]).toEqual({ id: 'main', default: true })
  })

  it('gets, runs and removes a scheduled job by id or the legacy jobId', async () => {
    const fired: string[] = []
    const { call, scheduler } = await endpoint(fired)
    expect((await call('cron.list')).body.payload.jobs.map((job: { id: string }) => job.id)).toEqual(['daily'])
    expect((await call('cron.get', { jobId: 'daily' })).body.payload.job).toMatchObject({ id: 'daily', cron: '0 9 * * *' })
    expect((await call('cron.run', { id: 'daily', mode: 'force' })).body.payload).toEqual({ id: 'daily', outcome: 'delivered' })
    expect(fired).toHaveLength(1)
    expect(fired[0]).toContain('summarise')
    expect((await call('cron.get', { id: 'weekly' })).status).toBe(404)
    expect((await call('cron.remove', { id: 'daily' })).body.payload).toEqual({ id: 'daily', removed: true })
    expect(scheduler.list()).toEqual([])
    expect((await call('cron.remove', { id: 'daily' })).status).toBe(404)
    expect((await call('cron.get', {})).body.error?.code).toBe('INVALID_REQUEST')
  })

  it('lists, approves, rejects and removes device pairing requests', async () => {
    const { call, devices } = await endpoint()
    const first = devices.request(devices.issueCode(), 'laptop', LAPTOP)
    const second = devices.request(devices.issueCode(), 'phone', PHONE)
    if (!first.ok || !second.ok) throw new Error('the device store refused a pairing request')
    const listed = (await call('device.pair.list')).body.payload.pending as { requestId: string; name: string }[]
    expect(listed.map((entry) => entry.name).sort()).toEqual(['laptop', 'phone'])
    const laptop = listed.find((entry) => entry.name === 'laptop')!.requestId
    const phone = listed.find((entry) => entry.name === 'phone')!.requestId
    expect((await call('device.pair.approve', { requestId: laptop })).body.payload).toEqual({ requestId: laptop, approved: true, name: 'laptop' })
    expect((await call('device.pair.reject', { requestId: phone })).body.payload).toEqual({ requestId: phone, rejected: true })
    expect((await call('device.pair.reject', { requestId: phone })).status).toBe(404)
    const deviceId = devices.deviceIdFor(`Bearer ${LAPTOP}`)!
    expect((await call('device.pair.remove', { deviceId })).body.payload).toEqual({ deviceId, removed: true })
    expect(devices.accepts(`Bearer ${LAPTOP}`)).toBe(false)
  })

  it('refuses a method LoopClaw does not offer, a wrong token, and leaves other paths to the next handler', async () => {
    const { call, handler } = await endpoint()
    expect(await call('config.set', { raw: '{}' })).toMatchObject({ status: 400, body: { ok: false, error: { code: 'INVALID_REQUEST' } } })
    const wrong = await handler(
      new Request(`http://claw.test${ADMIN_RPC_PATH}`, { method: 'POST', headers: { authorization: 'Bearer nope' }, body: '{}' }),
    )
    expect(wrong?.status).toBe(401)
    expect(await (await handler(new Request('http://claw.test/api/chat')))!.text()).toBe('api')
  })
})
