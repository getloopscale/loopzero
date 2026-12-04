/**
 * Web Push message encryption (RFC 8291, `aes128gcm` from RFC 8188) and the VAPID authorization
 * (RFC 8292), checked against the published example of RFC 8291 section 5 and its intermediate
 * values in Appendix A, and against `node:crypto`'s own ECDSA verification.
 */
import { createPublicKey, verify } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import {
  createVapidAuthorization,
  decryptWebPushPayload,
  encryptWebPushPayload,
  generateVapidKeys,
  WebPushError,
} from '../../src/web-push/index.js'

// RFC 8291 section 5 and Appendix A, whitespace removed.
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  authSecret: 'BTBZMqHH6r4Tts7J_aSIgg',
  uaPublic:
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  asPublic:
    'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml' +
    'mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT' +
    'pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
}

const b64 = (value: string): Buffer => Buffer.from(value, 'base64url')

describe('encryptWebPushPayload (RFC 8291)', () => {
  it('produces the exact body of the RFC 8291 example from its keys and salt', () => {
    const body = encryptWebPushPayload(
      Buffer.from(RFC.plaintext, 'utf8'),
      { p256dh: RFC.uaPublic, auth: RFC.authSecret },
      { senderPrivateKey: b64(RFC.asPrivate), salt: b64(RFC.salt) },
    )
    expect(body.toString('base64url')).toBe(RFC.body)
    // The 86-octet header: salt, record size 4096, key id length 65, the sender's public key.
    expect(body.subarray(16, 20).readUInt32BE(0)).toBe(4096)
    expect(body[20]).toBe(65)
    expect(body.subarray(21, 86).toString('base64url')).toBe(RFC.asPublic)
  })

  it('decrypts the RFC 8291 example body with the user agent private key', () => {
    const plaintext = decryptWebPushPayload(b64(RFC.body), {
      privateKey: b64(RFC.uaPrivate),
      auth: b64(RFC.authSecret),
    })
    expect(plaintext.toString('utf8')).toBe(RFC.plaintext)
  })

  it('uses a fresh sender key and salt per message, and still decrypts', () => {
    const keys = { p256dh: RFC.uaPublic, auth: RFC.authSecret }
    const first = encryptWebPushPayload(Buffer.from('one'), keys)
    const second = encryptWebPushPayload(Buffer.from('one'), keys)
    expect(first.subarray(0, 16).equals(second.subarray(0, 16))).toBe(false)
    expect(first.subarray(21, 86).equals(second.subarray(21, 86))).toBe(false)
    const receiver = { privateKey: b64(RFC.uaPrivate), auth: b64(RFC.authSecret) }
    expect(decryptWebPushPayload(first, receiver).toString()).toBe('one')
    expect(decryptWebPushPayload(second, receiver).toString()).toBe('one')
  })

  it('refuses a body whose tag does not verify, as a typed error', () => {
    const body = b64(RFC.body)
    body[body.length - 1] = (body[body.length - 1] ?? 0) ^ 1
    expect(() =>
      decryptWebPushPayload(body, { privateKey: b64(RFC.uaPrivate), auth: b64(RFC.authSecret) }),
    ).toThrow(WebPushError)
  })

  it('refuses subscription keys that are not a P-256 point and a 16-byte secret', () => {
    const plaintext = Buffer.from('x')
    expect(() =>
      encryptWebPushPayload(plaintext, { p256dh: 'AAAA', auth: RFC.authSecret }),
    ).toThrow(expect.objectContaining({ code: 'invalid_subscription' }))
    expect(() => encryptWebPushPayload(plaintext, { p256dh: RFC.uaPublic, auth: 'AAAA' })).toThrow(
      expect.objectContaining({ code: 'invalid_subscription' }),
    )
    // 65 bytes with the uncompressed prefix, but not on the curve.
    const offCurve = Buffer.alloc(65, 1)
    offCurve[0] = 4
    expect(() =>
      encryptWebPushPayload(plaintext, {
        p256dh: offCurve.toString('base64url'),
        auth: RFC.authSecret,
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_subscription' }))
  })
})

describe('createVapidAuthorization (RFC 8292)', () => {
  const keys = generateVapidKeys()

  function parse(header: string): { jwt: string; k: string } {
    const match = /^vapid t=([^,]+), k=([A-Za-z0-9_-]+)$/.exec(header)
    if (match === null) throw new Error(`not a vapid header: ${header}`)
    return { jwt: match[1] ?? '', k: match[2] ?? '' }
  }

  function verifies(jwt: string, publicKey: string): boolean {
    const [head, claims, signature] = jwt.split('.')
    const raw = b64(publicKey)
    const key = createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: raw.subarray(1, 33).toString('base64url'),
        y: raw.subarray(33, 65).toString('base64url'),
      },
      format: 'jwk',
    })
    return verify(
      'sha256',
      Buffer.from(`${head ?? ''}.${claims ?? ''}`),
      { key, dsaEncoding: 'ieee-p1363' },
      b64(signature ?? ''),
    )
  }

  it('signs an ES256 JWT for the push service origin that verifies with the public key', () => {
    const now = 1_800_000_000_000
    const header = createVapidAuthorization({
      keys,
      audience: 'https://push.example.net',
      subject: 'mailto:owner@example.com',
      expiresAt: now / 1000 + 12 * 3600,
    })
    const { jwt, k } = parse(header)
    expect(k).toBe(keys.publicKey)
    const [head, claims] = jwt.split('.')
    expect(JSON.parse(b64(head ?? '').toString())).toEqual({ typ: 'JWT', alg: 'ES256' })
    expect(JSON.parse(b64(claims ?? '').toString())).toEqual({
      aud: 'https://push.example.net',
      exp: now / 1000 + 12 * 3600,
      sub: 'mailto:owner@example.com',
    })
    expect(verifies(jwt, keys.publicKey)).toBe(true)
    // Another identity's key does not verify it: the signature is bound to this key pair.
    expect(verifies(jwt, generateVapidKeys().publicKey)).toBe(false)
  })

  it('refuses an audience that is not a bare origin and a subject that is not mailto: or https:', () => {
    const exp = Math.floor(Date.now() / 1000) + 3600
    expect(() =>
      createVapidAuthorization({
        keys,
        audience: 'https://push.example.net/path',
        subject: 'mailto:a@b.c',
        expiresAt: exp,
      }),
    ).toThrow(WebPushError)
    expect(() =>
      createVapidAuthorization({
        keys,
        audience: 'https://push.example.net',
        subject: 'owner',
        expiresAt: exp,
      }),
    ).toThrow(WebPushError)
  })
})

describe('generateVapidKeys', () => {
  it('returns an uncompressed P-256 public key and its 32-byte private scalar', () => {
    const keys = generateVapidKeys()
    expect(b64(keys.publicKey)).toHaveLength(65)
    expect(b64(keys.publicKey)[0]).toBe(4)
    expect(b64(keys.privateKey)).toHaveLength(32)
    // The pair belongs together: a message to a receiver holding the private key decrypts.
    const auth = Buffer.alloc(16, 7)
    const body = encryptWebPushPayload(Buffer.from('pair'), {
      p256dh: keys.publicKey,
      auth: auth.toString('base64url'),
    })
    expect(decryptWebPushPayload(body, { privateKey: b64(keys.privateKey), auth }).toString()).toBe(
      'pair',
    )
  })
})
