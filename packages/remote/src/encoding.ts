import { RemoteProtocolError } from './errors.js'

const HEX = /^[0-9a-f]*$/
const BASE64URL = /^[A-Za-z0-9_-]*$/

/** Code-unit order, the same on every platform and locale (unlike `localeCompare`). */
function byCodeUnits(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

/** Lowercase hex, the one spelling every key and id has in this protocol. */
export function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex')
}

/** Strict lowercase hex; `length` is the byte count it must decode to. */
export function fromHex(text: string, length?: number, field = 'hex'): Uint8Array {
  if (!HEX.test(text) || text.length % 2 !== 0)
    throw new RemoteProtocolError(`${field} must be lowercase hex`, field)
  const bytes = new Uint8Array(Buffer.from(text, 'hex'))
  if (length !== undefined && bytes.length !== length)
    throw new RemoteProtocolError(`${field} must be ${length} bytes, got ${bytes.length}`, field)
  return bytes
}

/** Base64url without padding. */
export function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url')
}

/** Strict base64url without padding; `length` is the byte count it must decode to. */
export function fromBase64Url(text: string, length?: number, field = 'base64url'): Uint8Array {
  if (!BASE64URL.test(text) || text.length % 4 === 1)
    throw new RemoteProtocolError(`${field} must be base64url without padding`, field)
  const bytes = new Uint8Array(Buffer.from(text, 'base64url'))
  if (length !== undefined && bytes.length !== length)
    throw new RemoteProtocolError(`${field} must be ${length} bytes, got ${bytes.length}`, field)
  return bytes
}

/**
 * JSON with one spelling per value, so a signature or a digest over it is reproducible: object keys
 * sorted by UTF-16 code unit, no whitespace, integers only. Anything JSON cannot spell one way
 * (`undefined`, a function, a fraction, an unsafe integer) is refused rather than dropped.
 */
export function canonicalJson(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value))
      throw new RemoteProtocolError(
        `canonical JSON holds integers only, got ${String(value)}`,
        'canonical_json',
      )
    return String(value)
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      byCodeUnits(a, b),
    )
    const members = entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
    return `{${members.join(',')}}`
  }
  throw new RemoteProtocolError(
    `canonical JSON cannot hold a value of type ${typeof value}`,
    'canonical_json',
  )
}

/** The UTF-8 bytes of `domain`, a NUL, then the canonical JSON of `value`: what gets signed or hashed. */
export function domainBytes(domain: string, value: unknown): Uint8Array {
  return new Uint8Array(Buffer.from(`${domain}\0${canonicalJson(value)}`, 'utf8'))
}
