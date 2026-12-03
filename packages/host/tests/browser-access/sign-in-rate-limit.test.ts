/** The per-address rate limit of the Telegram Mini App sign-in route, and the bounded limiter under it. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  BrowserAccessError,
  createBrowserAccess,
  createKeyedRateLimiter,
  createTelegramMiniAppSignIn,
  DEFAULT_SIGN_IN_RATE_LIMIT,
  openBrowserSessionStore,
} from '../../src/browser-access/index.js'
import type { TelegramMiniAppSignIn } from '../../src/browser-access/index.js'

const BOT_TOKEN = '123456789:AAE-test-bot-token-value-0123456789'
const SIGN_IN = 'https://panel.test/app/access/telegram'

/** An access whose sign-in counts what it was asked to check, at a clock the test moves. */
function setup(limit?: { limit?: number; windowMs?: number; maxTrackedKeys?: number }) {
  const sessions = openBrowserSessionStore({
    file: join(mkdtempSync(join(tmpdir(), 'access-')), 's.json'),
  })
  const real = createTelegramMiniAppSignIn({ botToken: BOT_TOKEN, sessions, isOwner: () => true })
  let checked = 0
  const telegram: TelegramMiniAppSignIn = {
    signIn: (initData, launchTicket) => {
      checked += 1
      return real.signIn(initData, launchTicket)
    },
  }
  let clock = 1_000_000
  const access = createBrowserAccess({
    basePath: '/app',
    sessions,
    telegram,
    now: () => clock,
    clientAddressOf: (request) => request.headers.get('x-test-peer') ?? undefined,
    ...(limit === undefined ? {} : { signInRateLimit: limit }),
  })
  const signIn = async (peer?: string): Promise<Response> => {
    const response = await access.handle(
      new Request(SIGN_IN, {
        method: 'POST',
        headers: peer === undefined ? {} : { 'x-test-peer': peer },
        body: JSON.stringify({ initData: 'auth_date=1&hash=00' }),
      }),
    )
    if (response === undefined) throw new Error('the sign-in route did not answer')
    return response
  }
  return {
    signIn,
    checked: () => checked,
    advance: (ms: number) => {
      clock += ms
    },
  }
}

describe('the Telegram sign-in route rate limit', () => {
  it('answers 429 with Retry-After past the limit of one address, before checking the sign-in', async () => {
    const { signIn, checked } = setup({ limit: 3, windowMs: 60_000 })

    const allowed = [
      await signIn('203.0.113.7'),
      await signIn('203.0.113.7'),
      await signIn('203.0.113.7'),
    ]
    const limited = await signIn('203.0.113.7')

    expect(allowed.map((response) => response.status)).toEqual([401, 401, 401])
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('60')
    expect(await limited.json()).toEqual({
      error: 'rate_limited',
      message: 'Too many sign-in attempts; wait and open the panel again.',
      retryAfterSeconds: 60,
    })
    expect(checked()).toBe(3)
  })

  it('lifts the limit when the window ends, and counts each address apart', async () => {
    const { signIn, advance } = setup({ limit: 2, windowMs: 60_000 })
    await signIn('198.51.100.1')
    await signIn('198.51.100.1')

    advance(45_000)
    const stillLimited = await signIn('198.51.100.1')
    const otherAddress = await signIn('198.51.100.2')
    advance(15_000)
    const lifted = await signIn('198.51.100.1')

    expect(stillLimited.status).toBe(429)
    expect(stillLimited.headers.get('retry-after')).toBe('15')
    expect(otherAddress.status).toBe(401)
    expect(lifted.status).toBe(401)
  })

  it('counts requests with no known address under one shared key', async () => {
    const { signIn } = setup({ limit: 1, windowMs: 60_000 })

    expect((await signIn()).status).toBe(401)
    expect((await signIn()).status).toBe(429)
    expect((await signIn('192.0.2.9')).status).toBe(401)
  })

  it('allows ten attempts a minute per address by default, as OpenClaw does', async () => {
    const { signIn } = setup()
    const statuses: number[] = []
    for (let attempt = 0; attempt < 11; attempt += 1)
      statuses.push((await signIn('192.0.2.1')).status)

    expect(DEFAULT_SIGN_IN_RATE_LIMIT).toEqual({
      limit: 10,
      windowMs: 60_000,
      maxTrackedKeys: 4096,
    })
    expect(statuses.slice(0, 10).every((status) => status === 401)).toBe(true)
    expect(statuses[10]).toBe(429)
  })
})

describe('createKeyedRateLimiter', () => {
  it('never remembers more keys than maxTrackedKeys, forgetting ended windows first', () => {
    let clock = 0
    const limiter = createKeyedRateLimiter({
      limit: 1,
      windowMs: 1000,
      maxTrackedKeys: 3,
      now: () => clock,
    })

    limiter.take('a')
    clock = 500
    limiter.take('b')
    limiter.take('c')
    clock = 1200
    // `a`'s window ended: it is the one forgotten, so `b` stays limited.
    limiter.take('d')

    expect(limiter.trackedKeys).toBe(3)
    expect(limiter.take('b')).toEqual({ allowed: false, retryAfterMs: 300 })
  })

  it('forgets the key it started counting longest ago when every window is still open', () => {
    const limiter = createKeyedRateLimiter({
      limit: 1,
      windowMs: 60_000,
      maxTrackedKeys: 2,
      now: () => 0,
    })

    limiter.take('first')
    limiter.take('second')
    limiter.take('third')

    expect(limiter.trackedKeys).toBe(2)
    expect(limiter.take('first')).toEqual({ allowed: true })
    expect(limiter.take('third')).toMatchObject({ allowed: false })
  })

  it('stays bounded under a flood of new keys', () => {
    const limiter = createKeyedRateLimiter({
      limit: 5,
      windowMs: 60_000,
      maxTrackedKeys: 100,
      now: () => 0,
    })
    for (let index = 0; index < 10_000; index += 1)
      limiter.take(`10.0.${String(index >> 8)}.${String(index & 255)}`)

    expect(limiter.trackedKeys).toBe(100)
  })

  it('refuses a limit, a window or a bound that is not a positive integer', () => {
    expect(() => createKeyedRateLimiter({ limit: 0, windowMs: 1000, maxTrackedKeys: 1 })).toThrow(
      BrowserAccessError,
    )
    expect(() => createKeyedRateLimiter({ limit: 1, windowMs: 1.5, maxTrackedKeys: 1 })).toThrow(
      /windowMs/,
    )
    expect(() => createKeyedRateLimiter({ limit: 1, windowMs: 1000, maxTrackedKeys: -1 })).toThrow(
      /maxTrackedKeys/,
    )
  })
})
