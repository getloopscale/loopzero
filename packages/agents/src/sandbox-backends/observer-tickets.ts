/**
 * The tokens a browser observer URL carries. Each one opens one observer connection: the noVNC page's
 * static files load while the token is alive, and the WebSocket that carries the screen spends it. A
 * token that is never used stops being accepted after its lifetime.
 *
 * @public
 */

import { createHash } from 'node:crypto'

import { LoopZeroAgentError } from 'loopzero-sdk/errors'

const ONE_MINUTE_MS = 60_000
const DEFAULT_MAX_OUTSTANDING = 100

/** What a token check answered. */
export type ObserverTicketCheck = 'ok' | 'unknown' | 'expired' | 'spent'

/** A token just issued, and when it stops being accepted (epoch milliseconds). */
export interface IssuedObserverTicket {
  readonly token: string
  readonly expiresAt: number
}

/** The tokens of one observer. */
export interface ObserverTickets {
  /** A new token, accepted until its lifetime ends or its connection is opened. */
  issue(): IssuedObserverTicket
  /** Whether `token` may still load the observer page: `ok` until it expires, `spent` once its connection opened. Spends nothing. */
  check(token: string): ObserverTicketCheck
  /** Spends `token` for the one connection it opens: `ok` once, `spent` after, `expired` past its lifetime. */
  spend(token: string): ObserverTicketCheck
}

/** How long a token lives and how many are held at once. */
export interface ObserverTicketsOptions {
  /** How long an unused token is accepted, in milliseconds. Default: one minute. */
  readonly ttlMs?: number
  /** The most tokens held at once; issuing past it drops the oldest. Default: 100. */
  readonly maxOutstanding?: number
  /** Epoch milliseconds. Default `Date.now`. */
  readonly now?: () => number
}

/** A browser observer refused its options, or its container or gateway did not start. */
export class BrowserObserverError extends LoopZeroAgentError {
  override readonly name = 'BrowserObserverError'
  override readonly code = 'browser_observer_failed' as const
  constructor(message: string, options: { readonly cause?: unknown } = {}) {
    super(message, {
      code: 'browser_observer_failed',
      isRetryable: false,
      ...('cause' in options ? { cause: options.cause } : {}),
    })
  }
}

function positiveInteger(name: string, value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new BrowserObserverError(`${name} must be a positive integer, got ${String(value)}`)
  return value
}

/**
 * Observer tokens in memory: 32 random bytes each, kept only as their SHA-256, so the table never
 * holds a token that would open anything. A restart forgets them all.
 */
export function createObserverTickets(options: ObserverTicketsOptions = {}): ObserverTickets {
  const ttlMs = positiveInteger('ttlMs', options.ttlMs, ONE_MINUTE_MS)
  const maxOutstanding = positiveInteger(
    'maxOutstanding',
    options.maxOutstanding,
    DEFAULT_MAX_OUTSTANDING,
  )
  const now = options.now ?? Date.now
  // digest -> expiry and whether its connection opened; a Map keeps issue order for the oldest-first drop.
  const held = new Map<string, { readonly expiresAt: number; spent: boolean }>()
  const keyOf = (token: string): string => createHash('sha256').update(token).digest('base64url')
  const keyFor = (token: string): string | undefined =>
    typeof token === 'string' && token !== '' ? keyOf(token) : undefined
  return {
    issue() {
      for (const [key, entry] of held) if (entry.expiresAt <= now()) held.delete(key)
      while (held.size >= maxOutstanding) {
        const oldest = held.keys().next().value
        if (oldest === undefined) break
        held.delete(oldest)
      }
      const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url')
      const expiresAt = now() + ttlMs
      held.set(keyOf(token), { expiresAt, spent: false })
      return { token, expiresAt }
    },
    check(token) {
      const key = keyFor(token)
      const entry = key === undefined ? undefined : held.get(key)
      if (entry === undefined) return 'unknown'
      if (entry.expiresAt <= now()) return 'expired'
      return entry.spent ? 'spent' : 'ok'
    },
    spend(token) {
      const key = keyFor(token)
      const entry = key === undefined ? undefined : held.get(key)
      if (key === undefined || entry === undefined) return 'unknown'
      if (entry.expiresAt <= now()) {
        held.delete(key)
        return 'expired'
      }
      if (entry.spent) return 'spent'
      entry.spent = true
      return 'ok'
    },
  }
}
