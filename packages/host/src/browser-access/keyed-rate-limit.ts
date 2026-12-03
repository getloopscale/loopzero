import { positiveInteger } from './secrets.js'

/** What `KeyedRateLimiter.take` decided for one event. */
export type RateDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false
      /** Milliseconds until the key's window ends and an event is allowed again; at least 1. */
      readonly retryAfterMs: number
    }

/**
 * A fixed-window counter per key (such as a client address): `limit` events per `windowMs` for each
 * key, in memory. The number of keys it remembers is bounded, so a flood of new keys cannot grow
 * it without end: past `maxTrackedKeys` it first forgets the keys whose window has ended, then the
 * key it started counting longest ago. Forgetting a key only lets that key start a fresh window.
 */
export interface KeyedRateLimiter {
  /** Count one event of `key`, or refuse it when the key used up its window. */
  take(key: string): RateDecision
  /** How many keys the limiter remembers now; never more than `maxTrackedKeys`. */
  readonly trackedKeys: number
}

export interface KeyedRateLimiterOptions {
  /** Events allowed per key in one window. */
  readonly limit: number
  readonly windowMs: number
  /** The most keys remembered at once. */
  readonly maxTrackedKeys: number
  /** Epoch milliseconds. Default `Date.now`. */
  readonly now?: () => number
}

interface KeyWindow {
  readonly start: number
  count: number
}

/**
 * A {@link KeyedRateLimiter}. Throws `BrowserAccessError` (`invalid_option`) when `limit`,
 * `windowMs` or `maxTrackedKeys` is not a positive integer.
 */
export function createKeyedRateLimiter(options: KeyedRateLimiterOptions): KeyedRateLimiter {
  const limit = positiveInteger('limit', options.limit, options.limit)
  const windowMs = positiveInteger('windowMs', options.windowMs, options.windowMs)
  const maxTrackedKeys = positiveInteger(
    'maxTrackedKeys',
    options.maxTrackedKeys,
    options.maxTrackedKeys,
  )
  const now = options.now ?? Date.now
  // Insertion order is the order the windows started, which is what eviction reads.
  const windows = new Map<string, KeyWindow>()

  const makeRoom = (at: number): void => {
    for (const [key, held] of windows) {
      if (at - held.start >= windowMs) windows.delete(key)
    }
    while (windows.size >= maxTrackedKeys) {
      const oldest = windows.keys().next()
      if (oldest.done === true) return
      windows.delete(oldest.value)
    }
  }

  return {
    take(key) {
      const at = now()
      const held = windows.get(key)
      if (held !== undefined && at - held.start < windowMs) {
        if (held.count >= limit) {
          return { allowed: false, retryAfterMs: Math.max(1, held.start + windowMs - at) }
        }
        held.count += 1
        return { allowed: true }
      }
      // A new window: the old one, if any, is dropped and the key goes to the back of the order.
      windows.delete(key)
      if (windows.size >= maxTrackedKeys) makeRoom(at)
      windows.set(key, { start: at, count: 1 })
      return { allowed: true }
    },
    get trackedKeys() {
      return windows.size
    },
  }
}
