/**
 * The two files Web Push keeps: the VAPID identity (the private key only in a 0600 file, never in
 * a returned value) and the browser subscriptions (validated, deduplicated by endpoint, 0600).
 */
import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  generateVapidKeys,
  openVapidIdentity,
  openWebPushSubscriptions,
  WebPushError,
} from '../../src/web-push/index.js'

const dir = (): string => mkdtempSync(join(tmpdir(), 'web-push-files-'))
const mode = (file: string): number => statSync(file).mode & 0o777
const posix = process.platform !== 'win32'

// A real browser key pair shape: an uncompressed P-256 point and a 16-byte secret.
const BROWSER_KEYS = {
  p256dh: generateVapidKeys().publicKey,
  auth: Buffer.alloc(16, 3).toString('base64url'),
}

describe('openVapidIdentity', () => {
  it('creates the key pair in a 0600 file on first open and reads the same pair after', () => {
    const file = join(dir(), 'state', 'web-push-vapid.json')
    const first = openVapidIdentity({ file, subject: 'mailto:owner@example.com' })
    if (posix) expect(mode(file)).toBe(0o600)
    const second = openVapidIdentity({ file, subject: 'mailto:owner@example.com' })
    expect(second.publicKey).toBe(first.publicKey)
    expect(Buffer.from(first.publicKey, 'base64url')).toHaveLength(65)
  })

  it('never exposes the private key through the identity it returns', () => {
    const file = join(dir(), 'vapid.json')
    const identity = openVapidIdentity({ file, subject: 'https://example.com' })
    const { privateKey } = JSON.parse(readFileSync(file, 'utf8')) as { privateKey: string }
    expect(JSON.stringify(identity)).not.toContain(privateKey)
    expect(Object.values(identity).map(String).join(' ')).not.toContain(privateKey)
    expect(identity.authorization('https://push.example.net', Date.now())).not.toContain(privateKey)
  })

  it.skipIf(!posix)('tightens a key file other users could read back to 0600', () => {
    const file = join(dir(), 'vapid.json')
    openVapidIdentity({ file, subject: 'https://example.com' })
    chmodSync(file, 0o644)
    openVapidIdentity({ file, subject: 'https://example.com' })
    expect(mode(file)).toBe(0o600)
  })

  it('refuses a key file whose public key does not belong to its private key', () => {
    const file = join(dir(), 'vapid.json')
    const a = generateVapidKeys()
    const b = generateVapidKeys()
    writeFileSync(
      file,
      JSON.stringify({ version: 1, publicKey: a.publicKey, privateKey: b.privateKey }),
      { mode: 0o600 },
    )
    expect(() => openVapidIdentity({ file, subject: 'https://example.com' })).toThrow(
      expect.objectContaining({ code: 'key_file' }),
    )
  })

  it('refuses a key file that is not JSON, naming the file but not its content', () => {
    const file = join(dir(), 'vapid.json')
    writeFileSync(file, 'not json secret-looking-content', { mode: 0o600 })
    let caught: unknown
    try {
      openVapidIdentity({ file, subject: 'https://example.com' })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(WebPushError)
    expect((caught as Error).message).toContain(file)
    expect((caught as Error).message).not.toContain('secret-looking-content')
  })

  it('refuses a subject that is neither mailto: nor https:', () => {
    expect(() =>
      openVapidIdentity({ file: join(dir(), 'v.json'), subject: 'http://example.com' }),
    ).toThrow(expect.objectContaining({ code: 'invalid_option' }))
  })
})

describe('openWebPushSubscriptions', () => {
  const endpoint = 'https://push.example.net/send/abc'

  it('saves a subscription in a 0600 file and lists it after a reopen', async () => {
    const file = join(dir(), 'subs.json')
    const store = openWebPushSubscriptions({ file, categories: ['approvals', 'pairing'] })
    const saved = await store.save({ endpoint, keys: BROWSER_KEYS, label: 'Laptop' })
    expect(saved).toMatchObject({ endpoint, label: 'Laptop', categories: ['approvals', 'pairing'] })
    if (posix) expect(mode(file)).toBe(0o600)
    const again = openWebPushSubscriptions({ file, categories: ['approvals', 'pairing'] })
    expect(again.list()).toEqual([saved])
  })

  it('keeps one record per endpoint, replacing its keys when the browser subscribes again', async () => {
    const store = openWebPushSubscriptions({
      file: join(dir(), 's.json'),
      categories: ['approvals'],
    })
    const first = await store.save({ endpoint, keys: BROWSER_KEYS })
    const renewed = { p256dh: generateVapidKeys().publicKey, auth: BROWSER_KEYS.auth }
    const second = await store.save({ endpoint, keys: renewed })
    expect(store.list()).toHaveLength(1)
    expect(second.id).toBe(first.id)
    expect(store.find(endpoint)?.keys.p256dh).toBe(renewed.p256dh)
  })

  it('refuses an endpoint that is not HTTPS, carries credentials or is too long', async () => {
    const store = openWebPushSubscriptions({
      file: join(dir(), 's.json'),
      categories: ['approvals'],
    })
    for (const bad of [
      'http://push.example.net/x',
      'https://user:pw@push.example.net/x',
      `https://push.example.net/${'a'.repeat(2048)}`,
      'not a url',
    ])
      await expect(store.save({ endpoint: bad, keys: BROWSER_KEYS })).rejects.toMatchObject({
        code: 'invalid_subscription',
      })
    expect(store.list()).toEqual([])
  })

  it('refuses keys that are not a P-256 point and a 16-byte auth secret', async () => {
    const store = openWebPushSubscriptions({
      file: join(dir(), 's.json'),
      categories: ['approvals'],
    })
    await expect(
      store.save({ endpoint, keys: { p256dh: 'AAAA', auth: BROWSER_KEYS.auth } }),
    ).rejects.toMatchObject({ code: 'invalid_subscription' })
    await expect(
      store.save({ endpoint, keys: { p256dh: BROWSER_KEYS.p256dh, auth: 'short' } }),
    ).rejects.toMatchObject({ code: 'invalid_subscription' })
  })

  it('refuses a category it does not know', async () => {
    const store = openWebPushSubscriptions({
      file: join(dir(), 's.json'),
      categories: ['approvals'],
    })
    await expect(
      store.save({ endpoint, keys: BROWSER_KEYS, categories: ['marketing'] }),
    ).rejects.toMatchObject({ code: 'invalid_subscription' })
  })

  it('removes a subscription by endpoint, and only the current one when asked to', async () => {
    const store = openWebPushSubscriptions({
      file: join(dir(), 's.json'),
      categories: ['approvals'],
    })
    const stale = await store.save({ endpoint, keys: BROWSER_KEYS })
    await store.save({ endpoint, keys: { ...BROWSER_KEYS, p256dh: generateVapidKeys().publicKey } })
    // The browser subscribed again in between: the stale record's expiry does not drop the new one.
    expect(await store.removeIfCurrent(stale)).toBe(false)
    expect(store.list()).toHaveLength(1)
    expect(await store.remove(endpoint)).toBe(true)
    expect(await store.remove(endpoint)).toBe(false)
  })

  it('refuses more subscriptions than its bound', async () => {
    const store = openWebPushSubscriptions({
      file: join(dir(), 's.json'),
      categories: ['approvals'],
      maxSubscriptions: 1,
    })
    await store.save({ endpoint, keys: BROWSER_KEYS })
    await expect(
      store.save({ endpoint: `${endpoint}2`, keys: BROWSER_KEYS }),
    ).rejects.toMatchObject({ code: 'too_many_subscriptions' })
  })
})
