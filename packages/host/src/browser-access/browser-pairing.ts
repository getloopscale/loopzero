import { randomInt } from 'node:crypto'

import { BrowserAccessError } from './errors.js'
import { digestOf, matchesDigest, positiveInteger, randomSecret, rateWindow } from './secrets.js'
import type { BrowserSession, BrowserSessionStore } from './session-store.js'
import { cleanLabel } from './session-store.js'

/** No 0/O, 1/I/L: a person reads the code off one screen and types it on another. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 8
const MINUTE_MS = 60_000

/** One browser's request to be paired: the code it shows and the secret it claims the session with. */
export interface PairingRequest {
  /** Held by the browser only (an httpOnly cookie); it claims the session once the code is approved. */
  readonly requestId: string
  /** What the browser shows and the owner types: `ABCD-EFGH`. */
  readonly code: string
  /** Epoch milliseconds. */
  readonly expiresAt: number
}

/** A request waiting in the list an owner reads. It never holds the code or the request id. */
export interface PendingBrowser {
  readonly label: string
  readonly expiresAt: number
  readonly approved: boolean
}

export type ApprovalResult =
  | { readonly ok: true; readonly label: string }
  | {
      readonly ok: false
      readonly reason: 'unknown_code' | 'expired' | 'already_used' | 'rate_limited'
      /** For `rate_limited`: milliseconds until approvals are accepted again. */
      readonly retryAfterMs?: number
    }

export type ClaimResult =
  | { readonly status: 'pending'; readonly expiresAt: number }
  | { readonly status: 'approved'; readonly session: BrowserSession; readonly credential: string }
  | { readonly status: 'expired' }
  | { readonly status: 'unknown' }

export interface BrowserPairingOptions {
  /** Where an approved browser's session is issued and kept. */
  readonly sessions: BrowserSessionStore
  readonly now?: () => number
  /** How long a code can be approved and its session claimed. Default: 5 minutes. */
  readonly codeTtlMs?: number
  /** How long a paired browser's session lasts. Default: 30 days. */
  readonly sessionTtlMs?: number
  /** The most requests waiting at once; more is `too_many_pending`. Default: 10. */
  readonly maxPending?: number
  /** The most new requests per minute, from every browser together. Default: 10. */
  readonly requestsPerMinute?: number
  /** The most failed approvals per minute; past it every approval is refused for the rest of the minute. Default: 5. */
  readonly failedApprovalsPerMinute?: number
}

export interface BrowserPairing {
  /** A new request for a browser `label` describes. Throws `BrowserAccessError` `rate_limited` or `too_many_pending`. */
  request(label: string): PairingRequest
  /**
   * Approve the request whose code is `code` (case, spaces and hyphens ignored). Every waiting code
   * is compared in constant time; a code works once and only until it expires.
   */
  approve(code: string): ApprovalResult
  /** What the browser holding `requestId` gets: still pending, its session (once), or nothing. */
  claim(requestId: string): Promise<ClaimResult>
  /** Drop the request; its code can no longer be approved. `false` when there was none. */
  cancel(requestId: string): boolean
  /** The requests waiting, for an owner to read before approving. */
  pending(): readonly PendingBrowser[]
}

interface Entry {
  readonly codeDigest: Buffer
  readonly label: string
  readonly expiresAt: number
  approved: boolean
}

/** `ABCDEFGH`, upper case, from whatever the owner typed: case, spaces and hyphens do not count. */
export function normalizePairingCode(code: string): string {
  return code.replace(/[\s-]/g, '').toUpperCase()
}

function newCode(): string {
  let code = ''
  for (let i = 0; i < CODE_LENGTH; i += 1) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return `${code.slice(0, 4)}-${code.slice(4)}`
}

/**
 * Browser pairing by code, in memory: a browser with no credential asks for a code, an owner
 * approves that code from a surface they already hold (a chat command, a CLI behind the master
 * token), and the browser claims a session of its own. Codes are 8 characters from a 31-letter
 * alphabet (about 2^39 values), single use, short lived and compared in constant time; new requests
 * and failed approvals are rate limited. A restart forgets every request, never a session.
 */
export function createBrowserPairing(options: BrowserPairingOptions): BrowserPairing {
  const now = options.now ?? Date.now
  const codeTtlMs = positiveInteger('codeTtlMs', options.codeTtlMs, 5 * MINUTE_MS)
  const sessionTtlMs = positiveInteger(
    'sessionTtlMs',
    options.sessionTtlMs,
    30 * 24 * 60 * MINUTE_MS,
  )
  const maxPending = positiveInteger('maxPending', options.maxPending, 10)
  const requests = rateWindow(
    positiveInteger('requestsPerMinute', options.requestsPerMinute, 10),
    MINUTE_MS,
    now,
  )
  const failures = rateWindow(
    positiveInteger('failedApprovalsPerMinute', options.failedApprovalsPerMinute, 5),
    MINUTE_MS,
    now,
  )
  // Keyed by the digest of the request id, so the map never holds the browser's secret.
  const entries = new Map<string, Entry>()
  const keyOf = (requestId: string): string => digestOf(requestId).toString('base64url')
  // An expired entry is kept one more lifetime, so approving it says "expired" rather than "unknown".
  const sweep = (): void => {
    for (const [key, entry] of entries)
      if (entry.expiresAt + codeTtlMs <= now()) entries.delete(key)
  }
  const waiting = (): Entry[] => [...entries.values()].filter((entry) => entry.expiresAt > now())

  return {
    request(label) {
      sweep()
      const blocked = requests.blockedFor()
      if (blocked > 0) {
        throw new BrowserAccessError('rate_limited', 'too many pairing requests; try again later', {
          retryAfterMs: blocked,
        })
      }
      if (waiting().length >= maxPending) {
        throw new BrowserAccessError(
          'too_many_pending',
          `${maxPending} pairing requests are already waiting`,
        )
      }
      requests.record()
      const requestId = randomSecret()
      const code = newCode()
      const expiresAt = now() + codeTtlMs
      entries.set(keyOf(requestId), {
        codeDigest: digestOf(normalizePairingCode(code)),
        label: cleanLabel(label),
        expiresAt,
        approved: false,
      })
      return { requestId, code, expiresAt }
    },
    approve(code) {
      sweep()
      const blocked = failures.blockedFor()
      if (blocked > 0) return { ok: false, reason: 'rate_limited', retryAfterMs: blocked }
      const typed = normalizePairingCode(code)
      // Every entry is compared, with no early exit, so the time says nothing about which matched.
      let found: Entry | undefined
      for (const entry of entries.values()) {
        if (matchesDigest(typed, entry.codeDigest) && found === undefined) found = entry
      }
      const refuse = (reason: 'unknown_code' | 'expired' | 'already_used'): ApprovalResult => {
        failures.record()
        return { ok: false, reason }
      }
      if (found === undefined) return refuse('unknown_code')
      if (found.expiresAt <= now()) return refuse('expired')
      if (found.approved) return refuse('already_used')
      found.approved = true
      return { ok: true, label: found.label }
    },
    async claim(requestId) {
      const key = keyOf(requestId)
      const entry = entries.get(key)
      if (entry === undefined) return { status: 'unknown' }
      if (entry.expiresAt <= now()) {
        entries.delete(key)
        return { status: 'expired' }
      }
      if (!entry.approved) return { status: 'pending', expiresAt: entry.expiresAt }
      // Deleted before the session is issued: a second claim of the same request finds nothing.
      entries.delete(key)
      const { session, credential } = await options.sessions.issue({
        kind: 'paired',
        label: entry.label,
        ttlMs: sessionTtlMs,
      })
      return { status: 'approved', session, credential }
    },
    cancel: (requestId) => entries.delete(keyOf(requestId)),
    pending: () =>
      waiting().map(({ label, expiresAt, approved }) => ({ label, expiresAt, approved })),
  }
}
