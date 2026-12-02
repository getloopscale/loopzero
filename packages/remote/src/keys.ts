import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  verify,
} from 'node:crypto'

import { RemoteProtocolError } from './errors.js'

/** PKCS#8 prefix of an Ed25519 private key; the 32-byte seed follows it. */
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')
/** SPKI prefix of an Ed25519 public key; the 32 raw bytes follow it. */
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** An Ed25519 key held in memory: its raw public key and a signer. The seed never leaves it. */
export interface Ed25519Key {
  readonly publicKey: Uint8Array
  sign(message: Uint8Array): Uint8Array
}

/** 32 random bytes, the seed of a new Ed25519 key (iroh endpoint keys are the same shape). */
export function generateSeed(): Uint8Array {
  return new Uint8Array(randomBytes(32))
}

/** The Ed25519 key whose seed is `seed` (32 bytes). */
export function ed25519FromSeed(seed: Uint8Array): Ed25519Key {
  if (seed.length !== 32)
    throw new RemoteProtocolError(`an Ed25519 seed is 32 bytes, got ${seed.length}`, 'seed')
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  })
  const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' })
  const publicKey = new Uint8Array(spki.subarray(SPKI_ED25519_PREFIX.length))
  return {
    publicKey,
    sign: (message) => new Uint8Array(sign(null, message, privateKey)),
  }
}

/** True when `signature` is `publicKey`'s Ed25519 signature of `message`; a malformed input is false. */
export function verifyEd25519(
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): boolean {
  if (publicKey.length !== 32 || signature.length !== 64) return false
  const key = createPublicKey({
    key: Buffer.concat([SPKI_ED25519_PREFIX, publicKey]),
    format: 'der',
    type: 'spki',
  })
  return verify(null, message, key, signature)
}

/** SHA-256 over the raw 32 key bytes, lowercase hex. */
export function fingerprint(publicKey: Uint8Array): string {
  return createHash('sha256').update(publicKey).digest('hex')
}

/** Crockford base32 of `bytes`, most significant bit first, without padding. */
export function crockfordBase32(bytes: Uint8Array): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
    value &= (1 << bits) - 1
  }
  if (bits > 0) out += CROCKFORD[(value << (5 - bits)) & 31]
  return out
}

/** The first 100 bits of a hex fingerprint as four groups of five Crockford characters, for people to compare. */
export function displayFingerprint(fingerprintHex: string): string {
  const text = crockfordBase32(Buffer.from(fingerprintHex, 'hex')).slice(0, 20)
  return text.match(/.{5}/g)!.join('-')
}
