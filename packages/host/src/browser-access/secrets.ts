import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

import { BrowserAccessError } from './errors.js'

/** A random secret: `bytes` bytes from the system CSPRNG, base64url without padding. */
export const randomSecret = (bytes = 32): string => randomBytes(bytes).toString('base64url')

/** The SHA-256 of `value`. Comparing two digests takes the same time whatever the values' lengths. */
export const digestOf = (value: string): Buffer =>
  createHash('sha256').update(value, 'utf8').digest()

/**
 * Order two strings by UTF-16 code unit, as `Array#sort` does by default: the order Telegram's
 * data-check-string uses, which a locale-aware comparison would not reproduce.
 */
export function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1
  return a > b ? 1 : 0
}

/** Whether `value` hashes to `digest`, compared in constant time. */
export const matchesDigest = (value: string, digest: Buffer): boolean =>
  timingSafeEqual(digestOf(value), digest)

/**
 * A fixed-window counter: `limit` events per `windowMs`. Small and in memory on purpose, since a
 * pairing request and a failed approval are rare events of one process; a restart clears it.
 */
export interface RateWindow {
  /** Milliseconds until the window lifts, or 0 while another event is allowed. */
  blockedFor(): number
  /** Count one event in the current window. */
  record(): void
}

export function rateWindow(limit: number, windowMs: number, now: () => number): RateWindow {
  let start = now()
  let count = 0
  const roll = (): void => {
    if (now() - start >= windowMs) {
      start = now()
      count = 0
    }
  }
  return {
    blockedFor() {
      roll()
      return count >= limit ? Math.max(1, start + windowMs - now()) : 0
    },
    record() {
      roll()
      count += 1
    },
  }
}

/** A positive integer option, or an `invalid_option` error naming it. */
export function positiveInteger(name: string, value: number | undefined, fallback: number): number {
  const chosen = value ?? fallback
  if (!Number.isSafeInteger(chosen) || chosen <= 0) {
    throw new BrowserAccessError('invalid_option', `${name} must be a positive integer`)
  }
  return chosen
}
