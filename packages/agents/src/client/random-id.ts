/**
 * A random RFC 4122 version 4 UUID, in a secure context or not.
 *
 * Browsers define `crypto.randomUUID` only in a secure context (HTTPS or localhost); a page served
 * over plain HTTP from a LAN address has `crypto.getRandomValues` and no `randomUUID`
 * (getloopscale/loopzero#50). The fallback builds the same version 4 layout from 16 random bytes.
 */
export function randomId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
