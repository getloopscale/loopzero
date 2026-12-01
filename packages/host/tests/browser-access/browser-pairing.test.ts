import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  BrowserAccessError,
  type BrowserPairingOptions,
  createBrowserPairing,
  normalizePairingCode,
  openBrowserSessionStore,
} from '../../src/browser-access/index.js'

const MINUTE = 60_000

function setup(options: Partial<Omit<BrowserPairingOptions, 'sessions' | 'now'>> = {}) {
  const clock = { now: 5_000_000 }
  const sessions = openBrowserSessionStore({
    file: join(mkdtempSync(join(tmpdir(), 'pairing-')), 'browser-sessions.json'),
    now: () => clock.now,
  })
  const pairing = createBrowserPairing({ sessions, now: () => clock.now, ...options })
  return { clock, sessions, pairing }
}

/** A code of the right shape that no request was given. */
const otherCode = (code: string): string =>
  code.startsWith('A') ? `B${code.slice(1)}` : `A${code.slice(1)}`

describe('createBrowserPairing', () => {
  it('issues an 8-character code as ABCD-EFGH from an alphabet without look-alikes', () => {
    const { pairing } = setup({ requestsPerMinute: 100, maxPending: 100 })
    for (let i = 0; i < 50; i += 1) {
      expect(pairing.request('b').code).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/)
    }
  })

  it('pairs a browser end to end: approve the code, then the claim returns a session that verifies', async () => {
    const { pairing, sessions } = setup()
    const { requestId, code } = pairing.request('Firefox on Linux')

    expect(await pairing.claim(requestId)).toMatchObject({ status: 'pending' })
    expect(pairing.approve(code.toLowerCase().replace('-', ' '))).toEqual({
      ok: true,
      label: 'Firefox on Linux',
    })
    const claimed = await pairing.claim(requestId)

    expect(claimed.status).toBe('approved')
    if (claimed.status !== 'approved') return
    expect(sessions.verify(claimed.credential)?.kind).toBe('paired')
  })

  it('refuses a wrong code', () => {
    const { pairing } = setup()
    const { code } = pairing.request('b')
    expect(pairing.approve(otherCode(code))).toEqual({ ok: false, reason: 'unknown_code' })
    expect(pairing.approve('')).toEqual({ ok: false, reason: 'unknown_code' })
  })

  it('refuses an expired code and gives its browser no session', async () => {
    const { pairing, clock } = setup({ codeTtlMs: MINUTE })
    const { requestId, code } = pairing.request('b')
    clock.now += MINUTE

    expect(pairing.approve(code)).toEqual({ ok: false, reason: 'expired' })
    expect(await pairing.claim(requestId)).toEqual({ status: 'expired' })
  })

  it('accepts a code once: a second approval is refused', () => {
    const { pairing } = setup()
    const { code } = pairing.request('b')
    expect(pairing.approve(code).ok).toBe(true)
    expect(pairing.approve(code)).toEqual({ ok: false, reason: 'already_used' })
  })

  it('hands out the session once: a second claim of the same request gets nothing', async () => {
    const { pairing } = setup()
    const { requestId, code } = pairing.request('b')
    pairing.approve(code)
    expect((await pairing.claim(requestId)).status).toBe('approved')
    expect(await pairing.claim(requestId)).toEqual({ status: 'unknown' })
    expect(pairing.approve(code)).toEqual({ ok: false, reason: 'unknown_code' })
  })

  it('refuses a claim with a request id it never issued', async () => {
    const { pairing } = setup()
    pairing.request('b')
    expect(await pairing.claim('made-up-request-id-of-some-length')).toEqual({ status: 'unknown' })
  })

  it('refuses a cancelled request: its code can no longer be approved', () => {
    const { pairing } = setup()
    const { requestId, code } = pairing.request('b')
    expect(pairing.cancel(requestId)).toBe(true)
    expect(pairing.approve(code)).toEqual({ ok: false, reason: 'unknown_code' })
  })

  it('rate limits new requests per minute and lifts the limit a minute later', () => {
    const { pairing, clock } = setup({ requestsPerMinute: 3, maxPending: 100 })
    for (let i = 0; i < 3; i += 1) pairing.request('b')

    let refused: unknown
    try {
      pairing.request('b')
    } catch (error) {
      refused = error
    }
    expect(refused).toBeInstanceOf(BrowserAccessError)
    expect((refused as BrowserAccessError).code).toBe('rate_limited')
    expect((refused as BrowserAccessError).retryAfterMs).toBeGreaterThan(0)
    clock.now += MINUTE
    expect(pairing.request('b').code).toBeTypeOf('string')
  })

  it('refuses a new request while the most requests are already waiting', () => {
    const { pairing } = setup({ maxPending: 2, requestsPerMinute: 100 })
    pairing.request('a')
    pairing.request('b')
    expect(() => pairing.request('c')).toThrow(
      expect.objectContaining({ code: 'too_many_pending' }),
    )
  })

  it('after too many wrong codes refuses every approval, the right code too, until the minute ends', () => {
    const { pairing, clock } = setup({ failedApprovalsPerMinute: 3, codeTtlMs: 10 * MINUTE })
    const { code } = pairing.request('b')
    for (let i = 0; i < 3; i += 1) pairing.approve(otherCode(code))

    expect(pairing.approve(code)).toMatchObject({ ok: false, reason: 'rate_limited' })
    clock.now += MINUTE
    expect(pairing.approve(code).ok).toBe(true)
  })

  it('lists the waiting requests without their codes', () => {
    const { pairing } = setup()
    const { code } = pairing.request('Safari on iOS')
    const listed = pairing.pending()
    expect(listed).toEqual([
      { label: 'Safari on iOS', expiresAt: expect.any(Number), approved: false },
    ])
    expect(JSON.stringify(listed)).not.toContain(normalizePairingCode(code))
  })

  it('refuses an option that is not a positive integer', () => {
    expect(() => setup({ codeTtlMs: 0 })).toThrow(/codeTtlMs must be a positive integer/)
  })
})
