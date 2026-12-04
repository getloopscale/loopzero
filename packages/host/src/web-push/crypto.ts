import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
} from 'node:crypto'

import { WebPushError } from './errors.js'

/** A VAPID key pair, both halves base64url: the uncompressed P-256 point and the 32-byte scalar. */
export interface VapidKeys {
  readonly publicKey: string
  readonly privateKey: string
}

/** The keys a browser's `PushSubscription` carries, base64url as `toJSON()` gives them. */
export interface WebPushSubscriptionKeys {
  readonly p256dh: string
  readonly auth: string
}

/** RFC 8291 fixes the record size a sender should use; one record holds the whole message. */
const RECORD_SIZE = 4096
const SALT_BYTES = 16
const POINT_BYTES = 65
const AUTH_BYTES = 16
const TAG_BYTES = 16
/** salt (16) + record size (4) + key id length (1) + the sender's public key (65). */
const HEADER_BYTES = SALT_BYTES + 4 + 1 + POINT_BYTES
/**
 * The largest plaintext one 4096-byte push message carries: the header, the GCM tag and the
 * padding delimiter come out of the 4096 bytes every push service must accept (RFC 8030 7.2).
 */
export const MAX_WEB_PUSH_PLAINTEXT_BYTES = RECORD_SIZE - HEADER_BYTES - TAG_BYTES - 1

const BASE64URL = /^[A-Za-z0-9_-]+$/

/** `value` without its trailing `=` padding, which `toJSON()` of some browsers keeps. */
function withoutPadding(value: string): string {
  let end = value.length
  while (end > 0 && value[end - 1] === '=') end -= 1
  return value.slice(0, end)
}

/** A `mailto:` address or an `https:` URL: the two forms RFC 8292 section 2.1 allows as a subject. */
function isVapidSubject(subject: string): boolean {
  if (/\s/.test(subject)) return false
  if (subject.startsWith('mailto:')) {
    const [local = '', domain = '', ...rest] = subject.slice('mailto:'.length).split('@')
    return local !== '' && domain !== '' && rest.length === 0
  }
  try {
    return new URL(subject).protocol === 'https:'
  } catch {
    return false
  }
}

/** Decode a base64url value of exactly `bytes` bytes, or throw `code` naming `what`. */
function decodeExact(value: unknown, bytes: number, what: string, code: string): Buffer {
  if (typeof value !== 'string' || !BASE64URL.test(withoutPadding(value)))
    throw new WebPushError(code, `${what} must be base64url`)
  const decoded = Buffer.from(value, 'base64url')
  if (decoded.length !== bytes)
    throw new WebPushError(code, `${what} must decode to ${bytes} bytes`)
  return decoded
}

/** The point as a key object, which `node:crypto` refuses to build for a point off the curve. */
function publicKeyOf(point: Buffer, what: string, code: string) {
  if (point[0] !== 4) throw new WebPushError(code, `${what} must be an uncompressed P-256 point`)
  try {
    return createPublicKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33, POINT_BYTES).toString('base64url'),
      },
      format: 'jwk',
    })
  } catch (error) {
    throw new WebPushError(code, `${what} is not a point on P-256`, { cause: error })
  }
}

/** Check a browser's subscription keys: a P-256 point and a 16-byte auth secret. */
export function readSubscriptionKeys(keys: WebPushSubscriptionKeys): {
  p256dh: Buffer
  auth: Buffer
} {
  const p256dh = decodeExact(keys.p256dh, POINT_BYTES, 'keys.p256dh', 'invalid_subscription')
  publicKeyOf(p256dh, 'keys.p256dh', 'invalid_subscription')
  return { p256dh, auth: decodeExact(keys.auth, AUTH_BYTES, 'keys.auth', 'invalid_subscription') }
}

const label = (text: string): Buffer => Buffer.from(`${text}\0`, 'utf8')
const hkdf = (ikm: Buffer, salt: Buffer, info: Buffer, length: number): Buffer =>
  Buffer.from(hkdfSync('sha256', ikm, salt, info, length))

/** RFC 8291 section 3.4 then RFC 8188 section 2.2 and 2.3: the content key and the nonce. */
function contentKeys(input: {
  ecdhSecret: Buffer
  auth: Buffer
  uaPublic: Buffer
  asPublic: Buffer
  salt: Buffer
}): { key: Buffer; nonce: Buffer } {
  const keyInfo = Buffer.concat([label('WebPush: info'), input.uaPublic, input.asPublic])
  const ikm = hkdf(input.ecdhSecret, input.auth, keyInfo, 32)
  return {
    key: hkdf(ikm, input.salt, label('Content-Encoding: aes128gcm'), 16),
    nonce: hkdf(ikm, input.salt, label('Content-Encoding: nonce'), 12),
  }
}

/** For a test vector only: a fixed sender key and salt. Production leaves both random per message. */
export interface WebPushEncryptOptions {
  readonly senderPrivateKey?: Buffer
  readonly salt?: Buffer
}

/**
 * Encrypt a push message for one browser subscription (RFC 8291 with the `aes128gcm` content coding
 * of RFC 8188): a fresh ECDH key pair and salt per message, one record, padding delimiter 0x02.
 * Throws `WebPushError` `invalid_subscription` for unusable keys and `payload_too_large` when the
 * plaintext exceeds `MAX_WEB_PUSH_PLAINTEXT_BYTES`.
 */
export function encryptWebPushPayload(
  plaintext: Buffer,
  keys: WebPushSubscriptionKeys,
  options: WebPushEncryptOptions = {},
): Buffer {
  if (plaintext.length > MAX_WEB_PUSH_PLAINTEXT_BYTES)
    throw new WebPushError(
      'payload_too_large',
      `the push message is ${plaintext.length} bytes; one push record holds ${MAX_WEB_PUSH_PLAINTEXT_BYTES}`,
    )
  const { p256dh, auth } = readSubscriptionKeys(keys)
  const sender = createECDH('prime256v1')
  if (options.senderPrivateKey === undefined) sender.generateKeys()
  else sender.setPrivateKey(options.senderPrivateKey)
  const asPublic = sender.getPublicKey()
  const salt = options.salt ?? randomBytes(SALT_BYTES)
  const { key, nonce } = contentKeys({
    ecdhSecret: sender.computeSecret(p256dh),
    auth,
    uaPublic: p256dh,
    asPublic,
    salt,
  })
  const cipher = createCipheriv('aes-128-gcm', key, nonce)
  const sealed = Buffer.concat([
    cipher.update(plaintext),
    cipher.update(Buffer.from([2])),
    cipher.final(),
    cipher.getAuthTag(),
  ])
  const header = Buffer.alloc(HEADER_BYTES)
  salt.copy(header, 0)
  header.writeUInt32BE(RECORD_SIZE, SALT_BYTES)
  header.writeUInt8(POINT_BYTES, SALT_BYTES + 4)
  asPublic.copy(header, SALT_BYTES + 5)
  return Buffer.concat([header, sealed])
}

/**
 * The receiving side of `encryptWebPushPayload`, as a browser runs it: for a test push service or
 * any receiver that holds the subscription's private key. One record only. Throws `WebPushError`
 * `decrypt_failed` for a body that does not open with these keys.
 */
export function decryptWebPushPayload(
  body: Buffer,
  receiver: { readonly privateKey: Buffer; readonly auth: Buffer },
): Buffer {
  const fail = (why: string, cause?: unknown): never => {
    throw new WebPushError(
      'decrypt_failed',
      `the push message cannot be decrypted: ${why}`,
      cause === undefined ? undefined : { cause },
    )
  }
  if (body.length < HEADER_BYTES + TAG_BYTES + 1) fail('it is shorter than one header and tag')
  const salt = body.subarray(0, SALT_BYTES)
  const recordSize = body.readUInt32BE(SALT_BYTES)
  const idLength = body.readUInt8(SALT_BYTES + 4)
  if (idLength !== POINT_BYTES) fail('its key id is not a P-256 point')
  const asPublic = body.subarray(SALT_BYTES + 5, HEADER_BYTES)
  const sealed = body.subarray(HEADER_BYTES)
  if (sealed.length > recordSize) fail('it holds more than one record')
  const ua = createECDH('prime256v1')
  ua.setPrivateKey(receiver.privateKey)
  let ecdhSecret: Buffer
  try {
    ecdhSecret = ua.computeSecret(asPublic)
  } catch (error) {
    return fail('its sender key is not on P-256', error)
  }
  const { key, nonce } = contentKeys({
    ecdhSecret,
    auth: receiver.auth,
    uaPublic: ua.getPublicKey(),
    asPublic,
    salt,
  })
  let padded: Buffer
  try {
    const decipher = createDecipheriv('aes-128-gcm', key, nonce)
    decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES))
    padded = Buffer.concat([
      decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)),
      decipher.final(),
    ])
  } catch (error) {
    return fail('its authentication tag does not verify', error)
  }
  let end = padded.length - 1
  while (end >= 0 && padded[end] === 0) end -= 1
  if (end < 0 || padded[end] !== 2) fail('its last record has no 0x02 delimiter')
  return padded.subarray(0, end)
}

/** A fresh VAPID key pair (RFC 8292): P-256, both halves base64url. */
export function generateVapidKeys(): VapidKeys {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = privateKey.export({ format: 'jwk' })
  const point = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x ?? '', 'base64url'),
    Buffer.from(jwk.y ?? '', 'base64url'),
  ])
  return { publicKey: point.toString('base64url'), privateKey: jwk.d ?? '' }
}

/**
 * Check a VAPID pair: the public key a P-256 point, the private key 32 bytes, and the point the one
 * the scalar gives. Returns the signing key. Throws `WebPushError` with `code`.
 */
export function vapidSigningKey(keys: VapidKeys, code = 'key_file') {
  const point = decodeExact(keys.publicKey, POINT_BYTES, 'the VAPID public key', code)
  const scalar = decodeExact(keys.privateKey, 32, 'the VAPID private key', code)
  publicKeyOf(point, 'the VAPID public key', code)
  const derived = createECDH('prime256v1')
  try {
    derived.setPrivateKey(scalar)
  } catch (error) {
    throw new WebPushError(code, 'the VAPID private key is not a P-256 scalar', { cause: error })
  }
  if (!derived.getPublicKey().equals(point))
    throw new WebPushError(code, 'the VAPID public key does not belong to the private key')
  return createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: point.subarray(1, 33).toString('base64url'),
      y: point.subarray(33).toString('base64url'),
      d: keys.privateKey,
    },
    format: 'jwk',
  })
}

/** A VAPID subject must be a `mailto:` or an `https:` URL (RFC 8292 section 2.1). */
export function assertVapidSubject(subject: string, code = 'invalid_option'): void {
  if (!isVapidSubject(subject))
    throw new WebPushError(code, 'the VAPID subject must be a mailto: address or an https: URL')
}

const b64json = (value: unknown): string =>
  Buffer.from(JSON.stringify(value), 'utf8').toString('base64url')

/**
 * The `Authorization` header of one push request (RFC 8292): `vapid t=<ES256 JWT>, k=<public key>`.
 * `audience` is the push service's origin; `expiresAt` is in epoch seconds, at most 24 hours ahead.
 */
export function createVapidAuthorization(input: {
  readonly keys: VapidKeys
  readonly audience: string
  readonly subject: string
  readonly expiresAt: number
}): string {
  let origin: string
  try {
    origin = new URL(input.audience).origin
  } catch (error) {
    throw new WebPushError('invalid_option', 'the VAPID audience must be a URL origin', {
      cause: error,
    })
  }
  if (origin !== input.audience)
    throw new WebPushError(
      'invalid_option',
      'the VAPID audience must be a bare origin, without a path',
    )
  assertVapidSubject(input.subject)
  if (!Number.isSafeInteger(input.expiresAt))
    throw new WebPushError('invalid_option', 'expiresAt must be whole epoch seconds')
  const unsigned = `${b64json({ typ: 'JWT', alg: 'ES256' })}.${b64json({ aud: origin, exp: input.expiresAt, sub: input.subject })}`
  const signature = sign('sha256', Buffer.from(unsigned), {
    key: vapidSigningKey(input.keys, 'invalid_option'),
    dsaEncoding: 'ieee-p1363',
  })
  return `vapid t=${unsigned}.${signature.toString('base64url')}, k=${input.keys.publicKey}`
}
