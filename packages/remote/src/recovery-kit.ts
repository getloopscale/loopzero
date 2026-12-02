import { createHash, hkdfSync, randomBytes } from 'node:crypto'

import { RemoteRecoveryKitError } from './errors.js'
import { crockfordBase32, ed25519FromSeed, type Ed25519Key } from './keys.js'

const PREFIX = 'LZK1'
const VERSION = 1
const SECRET_BYTES = 16
const CHECKSUM_BYTES = 2
const PAYLOAD_BYTES = 1 + SECRET_BYTES + CHECKSUM_BYTES
const PAYLOAD_CHARS = Math.ceil((PAYLOAD_BYTES * 8) / 5)
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const ROOT_SALT = 'loopzero/remote-root/v1'
const ROOT_INFO = 'ed25519-seed'

/** A new recovery kit: its text, shown once to the owner, and the secret it encodes. */
export interface RecoveryKit {
  readonly text: string
  readonly secret: Uint8Array
}

function checksum(version: number, secret: Uint8Array): Uint8Array {
  return new Uint8Array(
    createHash('sha256')
      .update(Uint8Array.of(version))
      .update(secret)
      .digest()
      .subarray(0, CHECKSUM_BYTES),
  )
}

/**
 * A recovery kit: 128 random bits, written `LZK1-` then Crockford base32 of (version, secret,
 * two checksum bytes) in groups of five. The secret has full entropy, so it is not stretched; the
 * checksum catches a typing mistake. The instance never stores it: whoever holds it can move the
 * instance to new keys.
 */
export function createRecoveryKit(): RecoveryKit {
  const secret = new Uint8Array(randomBytes(SECRET_BYTES))
  const payload = new Uint8Array([VERSION, ...secret, ...checksum(VERSION, secret)])
  const groups = crockfordBase32(payload).match(/.{1,5}/g)!
  return { text: [PREFIX, ...groups].join('-'), secret }
}

function decodeCrockford(text: string): Uint8Array {
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const char of text) {
    const index = CROCKFORD.indexOf(char)
    if (index === -1)
      throw new RemoteRecoveryKitError(
        `the recovery kit holds a character that is not in it: ${char}`,
        'malformed',
      )
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255)
      bits -= 8
      value &= (1 << bits) - 1
    }
  }
  if (value !== 0)
    throw new RemoteRecoveryKitError('the recovery kit ends with stray bits', 'malformed')
  return new Uint8Array(out)
}

/**
 * The secret of a recovery kit. Accepts lower case, spaces or no separators, and the O, I and L
 * look-alikes; refuses a wrong prefix, a wrong length, an unknown version and a failed checksum.
 */
export function parseRecoveryKit(text: string): Uint8Array {
  const compact = text.toUpperCase().replace(/[\s-]/g, '')
  if (!compact.startsWith(PREFIX))
    throw new RemoteRecoveryKitError(`a recovery kit starts with ${PREFIX}-`, 'malformed')
  // The look-alikes are mapped after the prefix is cut: the prefix itself holds an L.
  const body = compact.slice(PREFIX.length).replace(/O/g, '0').replace(/[IL]/g, '1')
  if (body.length !== PAYLOAD_CHARS)
    throw new RemoteRecoveryKitError(
      `a recovery kit holds ${PAYLOAD_CHARS} characters after ${PREFIX}, got ${body.length}`,
      'malformed',
    )
  const payload = decodeCrockford(body)
  if (payload[0] !== VERSION)
    throw new RemoteRecoveryKitError(
      `unknown recovery kit version ${String(payload[0])}`,
      'version',
    )
  const secret = payload.subarray(1, 1 + SECRET_BYTES)
  const expected = checksum(VERSION, secret)
  const given = payload.subarray(1 + SECRET_BYTES)
  if (expected[0] !== given[0] || expected[1] !== given[1])
    throw new RemoteRecoveryKitError(
      'the recovery kit has a typing mistake: its checksum does not match',
      'checksum',
    )
  return new Uint8Array(secret)
}

/** The owner root key a kit's secret derives: HKDF-SHA-256 to an Ed25519 seed. */
function rootKeyFromSecret(secret: Uint8Array): Ed25519Key {
  return ed25519FromSeed(new Uint8Array(hkdfSync('sha256', secret, ROOT_SALT, ROOT_INFO, 32)))
}

/** The owner root key of a kit's text. */
export function rootKeyFromKit(text: string): Ed25519Key {
  return rootKeyFromSecret(parseRecoveryKit(text))
}
