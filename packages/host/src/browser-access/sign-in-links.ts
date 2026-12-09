import { digestOf, positiveInteger, randomSecret } from './secrets.js'
import type { BrowserSession, BrowserSessionStore } from './session-store.js'

const MINUTE_MS = 60_000
const TICKET = /^[A-Za-z0-9_-]{43}$/

/** A sign-in ticket just issued: the value for the link, and when it stops being accepted. */
export interface IssuedSignInTicket {
  readonly ticket: string
  /** Epoch milliseconds. */
  readonly expiresAt: number
}

/** What spending a ticket gave: a session for the browser, or why there is none. */
export type SignInTicketResult =
  | {
      readonly ok: true
      readonly session: BrowserSession
      readonly credential: string
    }
  | { readonly ok: false; readonly reason: 'unknown' | 'expired' }

/**
 * One-use sign-in links: an owner mints a ticket from a surface that already holds the app's master
 * token (a CLI), and the first browser to open the link gets a paired session of its own. The link
 * never carries the master token, works once, and only for a few minutes, so one left in a shell's
 * history or a browser's address bar signs no one in later.
 */
export interface SignInLinks {
  /** A new ticket. */
  issue(): IssuedSignInTicket
  /** Spend `ticket` for a browser `label` describes: a session once, then `unknown`. */
  redeem(ticket: string, label: string): Promise<SignInTicketResult>
}

export interface SignInLinksOptions {
  readonly sessions: BrowserSessionStore
  /** How long a ticket is accepted, in milliseconds. Default: five minutes. */
  readonly ttlMs?: number
  /** How long the session a ticket gives lasts, in milliseconds. Default: 30 days, as a paired browser's. */
  readonly sessionTtlMs?: number
  /** The most tickets held at once; issuing past it drops the oldest. Default: 20. */
  readonly maxOutstanding?: number
  /** Epoch milliseconds. */
  readonly now?: () => number
}

/**
 * Sign-in tickets in memory: 32 random bytes each, kept only as their SHA-256 so the table never
 * holds a usable ticket. A restart forgets them; the owner mints another.
 */
export function createSignInLinks(options: SignInLinksOptions): SignInLinks {
  const ttlMs = positiveInteger('ttlMs', options.ttlMs, 5 * MINUTE_MS)
  const sessionTtlMs = positiveInteger(
    'sessionTtlMs',
    options.sessionTtlMs,
    30 * 24 * 60 * MINUTE_MS,
  )
  const maxOutstanding = positiveInteger('maxOutstanding', options.maxOutstanding, 20)
  const now = options.now ?? Date.now
  // digest -> until when; a Map keeps issue order for the oldest-first drop.
  const held = new Map<string, number>()
  const keyOf = (ticket: string): string => digestOf(ticket).toString('base64url')
  return {
    issue() {
      for (const [key, expiresAt] of held) if (expiresAt <= now()) held.delete(key)
      for (const key of held.keys()) {
        if (held.size < maxOutstanding) break
        held.delete(key)
      }
      const ticket = randomSecret()
      const expiresAt = now() + ttlMs
      held.set(keyOf(ticket), expiresAt)
      return { ticket, expiresAt }
    },
    async redeem(ticket, label) {
      if (!TICKET.test(ticket)) return { ok: false, reason: 'unknown' }
      const key = keyOf(ticket)
      const expiresAt = held.get(key)
      if (expiresAt === undefined) return { ok: false, reason: 'unknown' }
      // Spent before the session is issued, so two browsers racing on one link get one session.
      held.delete(key)
      if (expiresAt <= now()) return { ok: false, reason: 'expired' }
      const { session, credential } = await options.sessions.issue({
        kind: 'paired',
        label,
        ttlMs: sessionTtlMs,
      })
      return { ok: true, session, credential }
    },
  }
}
